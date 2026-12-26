import { chatPreferences } from '../../../common/protocol/ai-model/index.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import type { RoboInput } from '../../../common/protocol/book-bot/robo.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../../services/aiModelRequest.js';
import type { RoboGuide } from '../../../common/protocol/book-bot/roboFeedback.js';
import { rankIdeas, companionPrompt, cluePassage, reviewPrompt, reviewResult, readingFocus, type Candidate } from './voice.js';
import { nextTurn, quizDraft, quizPrompt, quizReview, reviewedQuiz } from './quiz.js';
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
/** The lines for one kind of turn, as the writer sees them. Every line is sent: the card itself is capped. Book lines come first, and the reader's own lines first inside each group. */
function guidesFor(guides: RoboGuide[], kind: 'line' | 'quiz') {
  const rank = (guide: RoboGuide) => (guide.scope === 'book' ? 0 : 2) + (guide.by === 'reader' ? 0 : 1);
  return guides.filter(guide => guide.when === kind || guide.when === 'all').map((guide, i) => ({ guide, i }))
    .sort((a, b) => rank(a.guide) - rank(b.guide) || a.i - b.i).map(({ guide }) => ({ id: 'c' + guide.id, do: guide.do, ...(guide.by === 'reader' && { must: true }) }));
}
/** Guides travel as "c12". Meta keeps the stored ids. */
const usedGuides = (used: string[] = []) => used.length ? { used: used.map(id => id.slice(1)) } : {};

export async function generateRoboIdea(options: RoboOptions, book: BookBotBook, { page, language }: RoboInput, signal?: AbortSignal) {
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
  // On a rejected set the latest stored id stays the same. Resample independently.
  const anchor = 1 + Math.floor(Math.random() * count);
  const read = (n: number) => ocr.readReferencePage(book.folder, book.filename, n - 1).catch(() => null);
  // The reader card is optional. Without it Robo speaks as it did before the card existed.
  const personal = (async (): Promise<[RoboGuide[], RoboQuizTrial[]]> =>
    Promise.all([store.feedback.guides(book), store.feedback.quizTrials(book, TRIALS)]))().catch(error => {
    console.warn('[book-bot] Robo personalization unavailable:', error instanceof Error ? error.name : 'unknown');
    return [[], []] as [RoboGuide[], RoboQuizTrial[]];
  });
  const [current, [guides, trials]] = await Promise.all([read(page), personal]);
  const cards = { line: guidesFor(guides, 'line'), quiz: guidesFor(guides, 'quiz') };
  const plan = quizPlan(trials, recent);
  const outline = (source.outline ?? []).filter(row => row.title.trim());
  const section = outline.filter(row => row.page && row.page <= page).at(-1);
  const text = current?.trim() ?? '';
  // A short paragraph can explain a complete idea even when it is too short for a quiz.
  const fallback = navigationPage(text) || !/\p{L}/u.test(text);
  const sparse = fallback || sparsePage(text);
  const mayQuiz = nextTurn(recent, !sparse || fallback, plan.interval) === 'quiz';
  const [samples, clips, comments] = await Promise.all([
    fallback || mayQuiz ? robo.excerpts(book, page, anchor) : [],
    mayQuiz ? store.clips(book) : [], mayQuiz ? store.comments(book) : [],
  ]);
  const excerpts = sparse ? samples.filter(row => !sparsePage(row.text)) : samples;
  if (fallback && !excerpts.length) {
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
  if (fallback && !excerpts.length) return null;
  const mode = nextTurn(recent, !sparse || excerpts.length > 0, plan.interval);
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
  // A missed quiz is asked again from its own page. If that page or its clue is gone, an ordinary quiz takes the turn.
  let again: { trial: RoboQuizTrial; context: typeof context & { retry: { question: string; choice: string } } } | null = null;
  const missed = mode === 'quiz' ? plan.retry : null;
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
  let note = '';
  for (let attempt = 0; ; attempt++) {
    const retry = turn === 'quiz' ? again : null;
    const sent = cards[turn === 'quiz' ? 'quiz' : 'line'];
    const ids = sent.map(guide => guide.id);
    const guided = sent.length ? { guides: sent } : {};
    const frame = retry?.context ?? context;
    const excerpt = fallback && !retry ? excerpts[attempt % excerpts.length] : undefined;
    const selected = retry ? [] : excerpt ? [excerpt] : excerpts;
    // Keep the writer and reviewer on one passage, including after a failed quiz.
    const lineInput = { page: excerpt?.page ?? page, ...(excerpt ? { current: excerpt.text } : passage), previous };
    const prompt = (turn === 'quiz' ? quizPrompt(language, { ...plan, retry: !!retry, guided: sent.length > 0 })
      : companionPrompt(language, previous, turn === 'question', sent.length > 0)) + note;
    // Only editorial rejections get a second draft. Transport errors go straight to the five-minute backoff.
    // Keep the existing abbreviated history for Korean quiz drafts.
    const quizInput = { ...frame, page: excerpt?.page ?? frame.page, excerpts: selected };
    const writing = turn !== 'quiz' ? lineInput : language === 'ko' ? {
      ...quizInput,
      previous: frame.previous.map(line => line.split(/\s+/).slice(0, 5).join(' ')),
      chapters: [],
      excerpts: frame.sparse ? selected : [],
    } : quizInput;
    const answer = await complete(prompt, { ...writing, ...guided, rejected }, .8);
    signal?.throwIfAborted();
    if (turn === 'quiz') {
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
      // A failed retry stays due. This turn goes on with an ordinary quiz, and a failed quiz with an observation,
      // so a reader is never blocked on a quiz with no unique answer.
      if (retry) again = null;
      else turn = 'idea';
      continue;
    }
    let candidates: Candidate[];
    try {
      candidates = rankIdeas(answer, language, { ...lineInput, sparse: false, book: '', chapters: [], excerpts: [] }, seed, turn, ids);
    } catch {
      if (attempt) {
        console.info('[book-bot] Robo redraft: no usable candidate');
        return null;
      }
      // The checks refuse a second sentence and the wrong ending most often, so the note names them.
      note += '\nDraft again as valid JSON. Use exact clues and fresh details absent from previous bubbles. Each line is exactly ONE sentence' +
        (language === 'ko' ? ' in concise, conversational Korean' : '') + (turn === 'question' ? ' that ends with a question mark.' : ' and not a question.');
      continue;
    }
    const verdict = await complete(reviewPrompt(sent.length > 0), { ...lineInput, ...guided, turn,
      candidates: candidates.map(({ clue, line, used }) => ({ clue, line, ...(sent.length && { used }) })) }, .1);
    signal?.throwIfAborted();
    const { pick, retry: advice } = reviewResult(verdict, candidates);
    if (pick) return robo.save(book, lineInput.page, { text: pick.line, meta: { voice: pick.voice, clue: pick.clue, ...usedGuides(pick.used) } });
    if (attempt) {
      console.info('[book-bot] Robo redraft: no selection');
      return null;
    }
    rejected = candidates.map(item => item.line);
    note += '\nTry a different approach. Do not reuse rejected lines. ' + advice;
  }
}
