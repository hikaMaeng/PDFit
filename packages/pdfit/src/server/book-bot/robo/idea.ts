import { chatPreferences } from '../../../common/protocol/ai-model/index.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import type { RoboInput } from '../../../common/protocol/book-bot/robo.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../../services/aiModelRequest.js';
import { rankIdeas, companionPrompt, REVIEW, reviewResult, readingFocus } from './voice.js';
import { nextTurn, quizDraft, quizPrompt, QUIZ_REVIEW, reviewedQuiz } from './quiz.js';
import { bookBotKoreanLogitBias } from '../koreanLogitBias.js';
import type { OcrService } from '../../ocr/ocrService.js';
import type { PageEditCoordinator } from '../../pdf-page-edit/coordinator.js';
import type { BookBotModelConfig, BookBotStore } from '../types.js';

export interface RoboOptions {
  store: BookBotStore;
  resolveModel: () => Promise<BookBotModelConfig | null>;
  request?: typeof fetch;
  ocr?: OcrService;
  pageEdits?: PageEditCoordinator;
}

export function sparsePage(text: string) {
  return text.trim().length < 140 || /^(?:목차|차례|색인|찾아보기|참고\s*문헌|참고\s*자료|(?:table of )?contents|index|references|bibliography|目录|目次|参考文献)(?:\s|$)/imu.test(text.trim())
    || (text.match(/(?:\.{3,}|…+)\s*\d+/g)?.length ?? 0) >= 3;
}

export async function generateRoboIdea(options: RoboOptions, book: BookBotBook, { page, language }: RoboInput, signal?: AbortSignal) {
  const { store, request, ocr } = options;
  const robo = store.robo;
  const model = await options.resolveModel();
  if (!ocr || !model) throw new Error('Reading companion unavailable');
  await options.pageEdits?.ready(book);
  const [source, count, recent] = await Promise.all([
    store.source(book), ocr.pdfPageCount(book.folder, book.filename), robo.latest(book, 32),
  ]);
  if (!source || page > count) throw new Error('Missing page');
  const seed = Number(BigInt(recent[0]?.id ?? '0') % 1000003n);
  // On a rejected set the latest stored id stays the same. Resample independently.
  const anchor = 1 + Math.floor(Math.random() * count);
  const read = (n: number) => ocr.readReferencePage(book.folder, book.filename, n - 1).catch(() => null);
  const [current, samples, clips, comments] = await Promise.all([
    read(page), robo.excerpts(book, page, anchor), store.clips(book), store.comments(book),
  ]);
  const outline = (source.outline ?? []).filter(row => row.title.trim());
  const section = outline.filter(row => row.page && row.page <= page).at(-1);
  const text = current?.trim() ?? '';
  const sparse = sparsePage(text);
  const excerpts = sparse ? samples.filter(row => !sparsePage(row.text)) : samples;
  if (sparse && !excerpts.length) {
    // A newly opened book may have no searchable OCR yet. Avoid scanning a whole chapter.
    for (const n of new Set([page + 1, anchor, page - 1])) {
      if (n < 1 || n > count || n === page) continue;
      const passage = await read(n);
      if (passage && !sparsePage(passage)) {
        excerpts.push({ page: n, text: passage.slice(0, 700) });
        break;
      }
    }
  }
  const samePage = recent.filter(row => row.page === page);
  const previous = [...new Set([...recent.slice(0, 6), ...samePage, ...recent].map(row => row.text))].slice(0, 14);
  // The writer sees one passage on navigation pages, not a collage of unrelated chapters.
  if (sparse) excerpts.sort((a, b) => Math.abs(a.page - anchor) - Math.abs(b.page - anchor));
  const mode = nextTurn(recent, !sparse || excerpts.length > 0);
  const passage = sparse ? { current: excerpts.length ? '' : text.slice(0, 2600) } : readingFocus(text, language, previous, samePage.length);
  const context = {
    book: source.title, page, sparse, ...passage, section: section?.title.slice(0, 100),
    chapters: outline.filter((_, i) => i % Math.ceil(outline.length / 12) === 0).map(row => row.title.slice(0, 60)),
    clips: clips.sort((a, b) => Math.abs(a.page - page) - Math.abs(b.page - page))
      .map(c => ({ page: c.page, text: [c.comment, c.ocr, c.imageDescription].filter(Boolean).join(' ').slice(0, 240) }))
      .filter(c => c.text).slice(0, 4),
    comments: comments.slice(-4).map(c => c.body.slice(0, 200)),
    previous,
  };
  signal?.throwIfAborted();
  const logitBias = await bookBotKoreanLogitBias(model.model, language);
  const complete = (system: string, data: object, temperature: number) => streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
    model: model.model, ...chatPreferences(model.preferences), temperature: model.preferences?.temperature ?? temperature,
    ...(logitBias && { logit_bias: logitBias }),
    // Keep the draft and review responsive on the local reader model.
    ...(/^(?:qwen\/)?qwen(?:4|36)-35b(?:-a3b)?$/i.test(model.model) ? { reasoning_effort: 'none' } : {}),
    messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(data) }],
  }, {
    headers: model.headers, request, signal, priority: AI_MODEL_PRIORITY.background, requestQueue: model.requestQueue,
    concurrency: model.ocrConcurrency, timeoutMs: model.timeoutMs,
  });
  let rejected: string[] = [];
  let turn: typeof mode = mode;
  let prompt = turn === 'quiz' ? quizPrompt(language) : companionPrompt(language, previous, turn === 'question');
  for (let attempt = 0; ; attempt++) {
    const selected = sparse && excerpts.length ? [excerpts[attempt % excerpts.length]] : excerpts;
    const evidence = { ...context, excerpts: selected };
    // Only editorial rejections get a second draft. Transport errors go straight to the five-minute backoff.
    // Keep old wording out of the writer's examples. The reviewer checks full messages.
    const writing = language === 'ko' ? {
      ...evidence,
      previous: previous.map(line => line.split(/\s+/).slice(0, 5).join(' ')),
      chapters: selected.length || !sparse ? [] : evidence.chapters,
      excerpts: sparse ? selected : [],
    } : evidence;
    const answer = await complete(prompt, { ...writing, rejected }, .8);
    signal?.throwIfAborted();
    if (turn === 'quiz') {
      let draft;
      try { draft = quizDraft(answer, language, evidence, seed); } catch { draft = null; }
      if (draft) {
        const { text, quiz } = draft;
        const verdict = await complete(QUIZ_REVIEW, {
          ...evidence, language, question: text, choices: quiz.choices,
        }, .1);
        signal?.throwIfAborted();
        const verified = reviewedQuiz(verdict, quiz, language, evidence);
        if (verified) return robo.save(book, page, text, verified);
      }
      // Don't block a reader on a quiz with no unique answer.
      turn = 'idea';
      prompt = companionPrompt(language, previous);
      continue;
    }
    let candidates: string[];
    try {
      candidates = rankIdeas(answer, language, evidence, seed, turn);
    } catch {
      if (attempt) {
        console.info('[book-bot] Robo redraft: no usable candidate');
        return null;
      }
      prompt += '\nDraft again as valid JSON. Use exact clues and fresh details absent from previous bubbles.';
      continue;
    }
    const verdict = await complete(REVIEW, { ...evidence, turn, candidates }, .1);
    signal?.throwIfAborted();
    const { line, retry } = reviewResult(verdict, candidates);
    if (line) return robo.save(book, page, line);
    if (attempt) {
      console.info('[book-bot] Robo redraft: no selection');
      return null;
    }
    rejected = candidates;
    prompt += '\nTry a different approach. Do not reuse rejected lines. ' + retry;
  }
}
