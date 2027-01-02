import { createHash } from 'node:crypto';
import { chatPreferences } from '../../../common/protocol/ai-model/index.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import { isRoboLesson, type RoboInput } from '../../../common/protocol/book-bot/robo.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../../services/aiModelRequest.js';
import type { RoboGuide } from '../../../common/protocol/book-bot/roboFeedback.js';
import { cluePassage, readingFocus } from './voice.js';
import { draftLesson, orderedGuides, passages } from './lesson.js';
import { bubblePrompt, readingHistory, sectionPath } from './selection.js';
import { quizDraft, type QuizSpec } from './quiz.js';
import { quizPlan } from './quizPlan.js';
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
const PAGE_WINDOW = 6000;

export async function generateRoboIdea(options: RoboOptions, book: BookBotBook, input: RoboInput, signal?: AbortSignal,
  guard?: { failed: Set<string>; manual: boolean; started?: () => void }) {
  const began = performance.now();
  const { page, language } = input;
  const { store, request, ocr } = options;
  const robo = store.robo;
  signal?.throwIfAborted();
  const [model] = await Promise.all([options.resolveModel(), options.pageEdits?.ready(book)]);
  if (!ocr || !model) throw new Error('Reading companion unavailable');
  signal?.throwIfAborted();
  const [source, count, recent] = await Promise.all([
    store.source(book), ocr.pdfPageCount(book.folder, book.filename), robo.recent(book, 32),
  ]);
  if (!source || page > count) throw new Error('Missing page');
  const seed = Number(BigInt(recent[0]?.id ?? '0') % 1000003n);
  const read = (n: number) => ocr.readReferencePage(book.folder, book.filename, n - 1, signal, n !== page)
    .catch(() => { signal?.throwIfAborted(); return null; });
  // The reader card is optional. Without it Robo speaks as it did before the card existed.
  const personal = (async (): Promise<[RoboGuide[], RoboQuizTrial[]]> =>
    Promise.all([store.feedback.guides(book), store.feedback.quizTrials(book, TRIALS)]))().catch(error => {
    console.warn('[book-bot] Robo personalization unavailable:', error instanceof Error ? error.name : 'unknown');
    return [[], []] as [RoboGuide[], RoboQuizTrial[]];
  });
  const [pageText, [guides, trials]] = await Promise.all([read(page), personal]);
  signal?.throwIfAborted();
  const text = pageText?.trim() ?? '';
  if (navigationPage(text) || !/\p{L}/u.test(text)) return null;
  const path = sectionPath(source.outline, page);
  const key = createHash('sha256').update(JSON.stringify([
    book.folder, book.filename, page, language, input.depth ?? 2, input.length ?? 2,
    model.baseUrl, model.model, model.preferences, text, path, recent, guides, trials,
  ])).digest('hex');
  if (guard && !guard.manual && guard.failed.has(key)) return null;
  const { level, form, retry: missed } = quizPlan(trials, recent);
  // Only a cached passage may add a review question. Never start OCR on a second page.
  let retry: (NonNullable<QuizSpec['retry']> & { page: number; passage: string }) | undefined;
  if (missed && missed.first !== null && missed.page <= count) {
    const origin = missed.page === page ? text : (await read(missed.page))?.trim() ?? '';
    const found = sparsePage(origin) ? null : cluePassage(origin, missed.clue ?? '', language);
    if (found) retry = { id: missed.id, question: missed.text, choice: missed.choices[missed.first],
      page: missed.page, passage: found.current };
  }
  signal?.throwIfAborted();
  const previous = recent.filter(row => row.page === page).map(row => row.text);
  const current = text.length > PAGE_WINDOW ? readingFocus(text, language, previous, previous.length, PAGE_WINDOW).current : text;
  const sources = passages(current, language);
  const opening = !previous.length && !retry;
  const sent = orderedGuides(guides).filter(g => !opening || g.when === 'all' || g.when === 'line' || g.when === 'core');
  const data = { page, ...(path.length && { sectionPath: path }), current: sources, ...readingHistory(recent, trials, page),
    ...(sent.length && { guides: sent }), ...(retry && { retry }) };
  const prepared = performance.now();
  let started: number | undefined, headersAt: number | undefined;
  const raw = await streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
    model: model.model, ...chatPreferences(model.preferences), temperature: model.preferences?.temperature ?? .45,
    ...(/^(?:qwen\/)?qwen(?:4|36)-35b(?:-a3b)?$/i.test(model.model) ? { reasoning_effort: 'none' } : {}),
    messages: [
      { role: 'system', content: bubblePrompt(input, { level, form, retry }, !!sent.length, opening) },
      { role: 'user', content: JSON.stringify(data) },
    ],
  }, {
    // Admission to PDFit's queue does not imply an upstream slot. Wait for the model's response.
    onStarted: () => { started = performance.now(); },
    onHttpStatus: status => {
      headersAt = performance.now();
      if (status >= 200 && status < 300) guard?.started?.();
    },
    headers: model.headers, context: { kind: 'robo', language }, request, signal,
    priority: guard?.manual || !previous.length ? AI_MODEL_PRIORITY.interactive : AI_MODEL_PRIORITY.background,
    requestQueue: model.requestQueue, concurrency: model.ocrConcurrency, timeoutMs: model.timeoutMs,
  }).finally(() => {
    const end = performance.now();
    if (end - began < 60_000) return;
    console.info('[book-bot] Slow Robo request', {
      prepareMs: Math.round(prepared - began), queueMs: Math.round((started ?? end) - prepared),
      upstreamToHeadersMs: started === undefined ? null : Math.round((headersAt ?? end) - started),
      bodyMs: headersAt === undefined ? null : Math.round(end - headersAt), cancelled: !!signal?.aborted,
    });
  });
  signal?.throwIfAborted();
  const parse = () => {
    const value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    const kind = value?.kind;
    if (kind !== 'quiz' && !isRoboLesson(kind)) return null;
    const ids = sent.filter(g => g.when === kind || g.when === 'all' || (kind !== 'quiz' && g.when === 'line')).map(g => g.id);
    if (kind !== 'quiz') return draftLesson(value, kind, current, sources, previous, input, ids);
    return quizDraft(value, language, {
      current: retry?.passage ?? current, sparse: false, book: '', chapters: [], excerpts: [],
      previous: recent.map(row => row.text),
    }, seed, { level, form, retry, guides: ids });
  };
  let draft;
  try { draft = parse(); } catch { draft = null; }
  const result = draft ? await robo.save(book, draft.quiz && retry ? retry.page : page, draft) : null;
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
