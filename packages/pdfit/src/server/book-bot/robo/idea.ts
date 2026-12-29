import { createHash } from 'node:crypto';
import { chatPreferences } from '../../../common/protocol/ai-model/index.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import type { RoboInput } from '../../../common/protocol/book-bot/robo.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../../services/aiModelRequest.js';
import type { RoboGuide } from '../../../common/protocol/book-bot/roboFeedback.js';
import { cluePassage, readingFocus } from './voice.js';
import { roboMessages, roboRelay } from './prefix.js';
import { draftLesson, guidesFor, passages } from './lesson.js';
import { chooseKinds } from './selection.js';
import { quizDraft, quizPrompt, quizReview, reviewedQuiz } from './quiz.js';
import { quizPlan } from './quizPlan.js';
import { bookBotKoreanLogitBias } from '../koreanLogitBias.js';
import type { OcrService } from '../../ocr/ocrService.js';
import type { PageEditCoordinator } from '../../pdf-page-edit/coordinator.js';
import type { BookBotModelConfig, BookBotStore, RoboQuizTrial } from '../types.js';

export interface RoboOptions {
  store: BookBotStore;
  resolveModel: () => Promise<BookBotModelConfig | null>;
  request?: typeof fetch;
  ocr?: OcrService;
  pageEdits?: PageEditCoordinator;
}

function navigationPage(text: string) {
  return /^(?:목차|차례|색인|찾아보기|참고\s*문헌|참고\s*자료|(?:table of )?contents|index|references|bibliography|目录|目次|参考文献)(?:[ \t]*(?:\r?\n|$)|\s+\d+\s*$)/iu.test(text.trim())
    || (text.match(/(?:\.{3,}|…+)\s*\d+/g)?.length ?? 0) >= 3;
}

export function sparsePage(text: string) {
  return text.trim().length < 140 || navigationPage(text);
}

const TRIALS = 60;
/** Guides travel as "c12". Meta keeps the stored ids. */
const usedGuides = (used: string[] = []) => used.length ? { used: used.map(id => id.slice(1)) } : {};

export async function generateRoboIdea(options: RoboOptions, book: BookBotBook, input: RoboInput, signal?: AbortSignal,
  guard?: { failed: Set<string>; manual: boolean }) {
  const { page, language } = input;
  const { store, request, ocr } = options;
  const robo = store.robo;
  const model = await options.resolveModel();
  if (!ocr || !model) throw new Error('Reading companion unavailable');
  await options.pageEdits?.ready(book);
  const [source, count, recent] = await Promise.all([
    store.source(book), ocr.pdfPageCount(book.folder, book.filename), robo.recent(book, 32),
  ]);
  if (!source || page > count) throw new Error('Missing page');
  const seed = Number(BigInt(recent[0]?.id ?? '0') % 1000003n);
  const read = (n: number) => ocr.readReferencePage(book.folder, book.filename, n - 1).catch(() => null);
  // The reader card is optional. Without it Robo speaks as it did before the card existed.
  const personal = (async (): Promise<[RoboGuide[], RoboQuizTrial[]]> =>
    Promise.all([store.feedback.guides(book), store.feedback.quizTrials(book, TRIALS)]))().catch(error => {
    console.warn('[book-bot] Robo personalization unavailable:', error instanceof Error ? error.name : 'unknown');
    return [[], []] as [RoboGuide[], RoboQuizTrial[]];
  });
  const [current, [guides, trials]] = await Promise.all([read(page), personal]);
  const plan = quizPlan(trials, recent);
  const outline = (source.outline ?? []).filter(row => row.title.trim());
  const section = outline.filter(row => row.page && row.page <= page).at(-1);
  const text = current?.trim() ?? '';
  if (navigationPage(text) || !/\p{L}/u.test(text)) return null;
  signal?.throwIfAborted();
  const key = createHash('sha256').update(JSON.stringify([
    book.folder, book.filename, page, language, input.depth ?? 2, input.length ?? 2,
    model.baseUrl, model.model, model.preferences, text, recent, guides, trials,
  ])).digest('hex');
  if (guard && !guard.manual && guard.failed.has(key)) return null;
  const generate = async () => {
    const logitBias = await bookBotKoreanLogitBias(model.model, language);
    const relay = roboRelay(model);
    const sources = passages(text, language);
    const complete = (task: string, data: object, temperature: number) => streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
      model: model.model, ...chatPreferences(model.preferences), temperature: model.preferences?.temperature ?? temperature,
      ...(logitBias && { logit_bias: logitBias }),
      // Keep the draft and review responsive on the local reader model.
      ...(/^(?:qwen\/)?qwen(?:4|36)-35b(?:-a3b)?$/i.test(model.model) ? { reasoning_effort: 'none' } : {}),
      messages: roboMessages(task, {
        language, ...data, ...('current' in data && data.current === text && { current: sources }),
      }),
    }, {
      ...relay, request, signal, priority: AI_MODEL_PRIORITY.background, requestQueue: model.requestQueue,
      concurrency: model.ocrConcurrency, timeoutMs: model.timeoutMs,
    });
    const kinds = await chooseKinds(input, text, recent, trials, plan.retry, complete, signal);
    const samePage = recent.filter(row => row.page === page);
    for (const kind of kinds) {
      signal?.throwIfAborted();
      if (kind !== 'quiz') {
        const previous = samePage.filter(row => row.dismissed || row.meta?.lesson).slice(0, 14).map(row => row.text);
        const lesson = await draftLesson(input, text, previous, kind, guides, complete, signal);
        signal?.throwIfAborted();
        if (lesson) return robo.save(book, page, lesson);
        continue;
      }
      const sparse = sparsePage(text);
      const [clips, comments] = await Promise.all([store.clips(book), store.comments(book)]);
      signal?.throwIfAborted();
      const previous = [...new Set([...recent.slice(0, 6), ...samePage, ...recent].map(row => row.text))].slice(0, 14);
      const passage = readingFocus(text, language, previous, samePage.length);
      const context = {
        book: source.title, page, sparse, ...passage, section: section?.title.slice(0, 100),
        chapters: outline.filter((_, i) => i % Math.ceil(outline.length / 12) === 0).map(row => row.title.slice(0, 60)),
        clips: clips.sort((a, b) => Math.abs(a.page - page) - Math.abs(b.page - page))
          .map(c => ({ page: c.page, text: [c.comment, c.ocr, c.imageDescription].filter(Boolean).join(' ').slice(0, 240) }))
          .filter(c => c.text).slice(0, 4),
        comments: comments.filter(c => c.source !== 'robo').slice(-4).map(c => c.body.slice(0, 200)),
        previous,
      };
      // A missed quiz is asked again from its own page. If that page or its clue is gone, an ordinary quiz takes the turn.
      let again: { trial: RoboQuizTrial; context: typeof context & { retry: { question: string; choice: string } } } | null = null;
      const missed = plan.retry;
      if (missed && missed.first !== null && missed.page <= count) {
        const origin = missed.page === page ? text : (await read(missed.page))?.trim() ?? '';
        const found = sparsePage(origin) ? null : cluePassage(origin, missed.clue ?? '', language);
        if (found) again = { trial: missed, context: {
          ...context, page: missed.page, sparse: false, ...found,
          section: outline.filter(row => row.page && row.page <= missed.page).at(-1)?.title.slice(0, 100),
          // The topic rule does not apply to a retry, so neither the writer nor the reviewer gets earlier bubbles.
          previous: [], retry: { question: missed.text, choice: missed.choices[missed.first] },
        } };
      }
      const sent = guidesFor(guides, 'quiz');
      const ids = sent.map(guide => guide.id);
      for (const retry of again ? [again, null] : [null]) {
        const frame = retry?.context ?? context;
        const quizInput = { ...frame, excerpts: [] };
        const prompt = quizPrompt(language, { ...plan, retry: !!retry, guided: sent.length > 0 });
        const writing = language === 'ko' ? {
          ...quizInput, previous: frame.previous.map(line => line.split(/\s+/).slice(0, 5).join(' ')), chapters: [],
        } : quizInput;
        const answer = await complete(prompt, { ...writing, ...(sent.length && { guides: sent }), rejected: [] }, .8);
        signal?.throwIfAborted();
        let draft;
        try {
          draft = quizDraft(answer, language, quizInput, seed, { level: plan.level, form: plan.form, guides: ids,
            ...(retry && { retry: { id: retry.trial.id, ...retry.context.retry } }) });
        } catch { draft = null; }
        if (draft) {
          const { text, quiz, meta } = draft;
          // The reviewer solves blind: no answer index, no explanation and not the choice the reader once made.
          const verdict = await complete(quizReview(plan.form, !!retry), {
            ...quizInput, ...(retry && { retry: { question: retry.context.retry.question } }),
            language, form: plan.form, question: text, choices: quiz.choices,
          }, .1);
          signal?.throwIfAborted();
          const verified = reviewedQuiz(verdict, quiz, language, quizInput);
          if (verified) return robo.save(book, quizInput.page, { text, quiz: verified, meta: { ...meta, ...usedGuides(meta.used) } });
        }
      }
    }
    return null;
  };
  const result = await generate();
  signal?.throwIfAborted();
  if (guard) {
    guard.failed.delete(key);
    if (!result) {
      guard.failed.add(key);
      if (guard.failed.size > 256) guard.failed.delete(guard.failed.values().next().value!);
    }
  }
  return result;
}
