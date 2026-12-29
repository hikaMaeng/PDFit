import { chatPreferences } from '../../../common/protocol/ai-model/index.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import { ROBO_NOTE_LIMIT } from '../../../common/protocol/book-bot/roboFeedback.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../../services/aiModelRequest.js';
import { bookBotKoreanLogitBias } from '../koreanLogitBias.js';
import type { BookBotModelConfig, RoboReflectionBatch, RoboSignal } from '../types.js';
import type { RoboOptions } from './idea.js';
import { roboRelay } from './prefix.js';
import { parseGuideOps, reflectionCorrection, reflectionInput, reflectionPrompt, validateGuideOps } from './reflectionPrompt.js';

/** Reactions other than `seen` that start a reflection. A reader note starts one alone. */
export const ROBO_REFLECT_AFTER = 4;
const BACKOFF_MS = 5 * 60_000;
const IMPORT_EVERY_MS = 60_000;
const IMPORT_BOOKS = 64;
const SIGNALS = 20;

export interface RoboServerOptions extends RoboOptions {
  /**
   * What the reader asked Bot about a book (newest `limit`) and the ids of the comments Bot wrote there.
   * Bot keeps its tables in another package and they may be missing, so this is optional and a failure
   * only skips that import.
   */
  readerActivity?: (book: BookBotBook, limit: number) => Promise<{ asked: RoboSignal[]; botComments: string[] }>;
}

export class RoboReflectionUnavailable extends Error {
  override name = 'RoboReflectionUnavailable';
}

export type RoboReflection = ReturnType<typeof createRoboReflection>;

/** One per workspace. The store's claim keeps a second server on the same database from running at the same time. */
export function createRoboReflection(options: RoboServerOptions) {
  const controller = new AbortController();
  /** The run of this process. Scope: this workspace. Lifetime: until the run settles. At most one. */
  let running: Promise<'applied' | 'idle' | 'lost'> | null = null;
  /** Earliest time of the next automatic run after a failed one. Process-local; a successful run clears it. */
  let retryAt = 0;
  /**
   * Time of the last signal import. Key: JSON [folder, filename]. Scope: this workspace, for its lifetime.
   * Bound: IMPORT_BOOKS entries, the least recently imported book leaves first. Cleared by stop().
   */
  const imported = new Map<string, number>();

  async function collect(book: BookBotBook, force: boolean) {
    const key = JSON.stringify([book.folder, book.filename]);
    if (!force && Date.now() - (imported.get(key) ?? -Infinity) < IMPORT_EVERY_MS) return;
    imported.delete(key);
    imported.set(key, Date.now());
    if (imported.size > IMPORT_BOOKS) imported.delete(imported.keys().next().value!);
    try {
      const activity = options.readerActivity
        ? await (async () => options.readerActivity!(book, SIGNALS))().catch(() => null) : { asked: [], botComments: [] };
      // Without Bot's list its comments cannot be told from the reader's, so this round takes none.
      const bot = new Set(activity?.botComments);
      const noted = activity ? (await options.store.comments(book))
        .filter(comment => comment.source !== 'robo' && !bot.has(comment.id) && comment.body.trim()).slice(-SIGNALS)
        .map((comment): RoboSignal => ({ key: 'noted:' + comment.id, type: 'noted', text: comment.body.slice(0, ROBO_NOTE_LIMIT), at: comment.createdAt })) : [];
      const signals = [...noted, ...(activity?.asked ?? []).slice(0, SIGNALS)];
      if (signals.length) await options.store.feedback.importSignals(book, signals);
    } catch (error) {
      console.warn('[book-bot] Robo signal import skipped:', error instanceof Error ? error.name : 'unknown');
    }
  }

  async function ask(model: BookBotModelConfig, batch: RoboReflectionBatch, language: string, signal: AbortSignal) {
    const logitBias = await bookBotKoreanLogitBias(model.model, language);
    const messages = [
      { role: 'system', content: reflectionPrompt(language) },
      { role: 'user', content: JSON.stringify(reflectionInput(batch, language)) },
    ];
    // No output limit of any kind: the reply is read to its end.
    const relay = roboRelay(model);
    const complete = () => streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
      model: model.model, ...chatPreferences(model.preferences), temperature: model.preferences?.temperature ?? .2,
      ...(logitBias && { logit_bias: logitBias }), messages,
    }, {
      ...relay, request: options.request, signal, priority: AI_MODEL_PRIORITY.background,
      requestQueue: model.requestQueue, concurrency: model.ocrConcurrency, timeoutMs: model.timeoutMs,
    });
    const first = await complete();
    signal.throwIfAborted();
    const ops = parseGuideOps(first);
    if (ops) return ops;
    messages.push({ role: 'assistant', content: first }, { role: 'user', content: reflectionCorrection(language) });
    const second = parseGuideOps(await complete());
    signal.throwIfAborted();
    if (!second) throw new Error('Unreadable reflection reply');
    return second;
  }

  async function run(language: string, signal: AbortSignal) {
    const model = await options.resolveModel();
    if (!model) throw new RoboReflectionUnavailable();
    signal.throwIfAborted();
    const feedback = options.store.feedback;
    const batch = await feedback.claim(language);
    if (!batch) return 'idle' as const;
    try {
      signal.throwIfAborted();
      const ops = await ask(model, batch, language, signal);
      signal.throwIfAborted();
      const { changes, dropped } = validateGuideOps(ops, batch);
      const applied = await feedback.apply(batch, changes);
      // Counts only: reader text stays out of the log.
      console.info('[book-bot] Robo reflection: events=%d fresh=%d ops=%d accepted=%d dropped=%s applied=%s',
        batch.events.length, batch.events.filter(event => event.fresh).length, ops.length, changes.length,
        JSON.stringify(dropped), applied);
      return applied ? 'applied' as const : 'lost' as const;
    } catch (error) {
      await feedback.release(batch.claim).catch(() => undefined);
      throw error;
    }
  }

  function start(language: string, viewer?: AbortSignal) {
    const signal = viewer ? AbortSignal.any([controller.signal, viewer]) : controller.signal;
    running ??= run(language, signal).then(result => { retryAt = 0; return result; }, error => {
      if (!signal.aborted) retryAt = Date.now() + BACKOFF_MS;
      throw error;
    }).finally(() => { running = null; });
    // Reactions that arrived during the run found it busy. Every applied run uses up events, so this ends.
    void running.then(result => { if (result === 'applied') wake(language, viewer); }, () => undefined);
    return running;
  }

  function wake(language: string, viewer?: AbortSignal, before?: () => Promise<void>) {
    void (async () => {
      if (viewer?.aborted) return;
      await before?.();
      if (running || controller.signal.aborted || Date.now() < retryAt) return;
      const status = await options.store.feedback.status();
      if (status.reflecting || !status.pending || (status.pending < ROBO_REFLECT_AFTER && !status.urgent)) return;
      if (!viewer?.aborted) await start(language, viewer);
    })().catch(error => { if (!viewer?.aborted) console.warn('[book-bot] Robo reflection failed:', error instanceof Error ? error.name : 'unknown'); });
  }

  return {
    active: () => running !== null,
    /** Called after new events were stored. Returns at once; the work happens in the background. */
    notify(book: BookBotBook, language: string, viewer?: AbortSignal) { wake(language, viewer, () => collect(book, false)); },
    /**
     * The reader asked for it: runs below the threshold too and ignores the backoff. Resolves when the run is over,
     * or at once when a run is already active here or elsewhere. Rejects when the model cannot be used.
     */
    async reflectNow(book: BookBotBook, language: string, viewer?: AbortSignal) {
      if (running) return;
      await collect(book, true);
      if (running) return;
      if (!await options.resolveModel()) throw new RoboReflectionUnavailable();
      const status = await options.store.feedback.status();
      if (status.reflecting || !status.pending) return;
      if (!viewer?.aborted) await start(language, viewer);
    },
    /** For the workspace teardown: aborts the model request, which releases the claim. */
    stop() {
      controller.abort();
      imported.clear();
    },
  };
}
