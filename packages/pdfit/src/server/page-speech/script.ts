import { chatPreferences } from '../../common/protocol/ai-model/index.js';
import { parsePageSpeechSentences, type PageSpeechError, type PageSpeechRequest, type PageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { layoutModel, plainSpeech } from '../ocr/layout.js';
import type { OcrService } from '../ocr/ocrService.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';
import { pageSpeechCandidates, pageSpeechMessages, readPageSpeechSelection } from './prompt.js';
import { narrationMessages, readNarration } from './narration.js';
import type { PageSpeechOptions } from './router.js';

export class PageSpeechFailure extends Error {
  constructor(readonly status: number, readonly code: PageSpeechError) { super(code); }
}

type SpeechScriptStore = Pick<OcrService, 'getPageSpeechScript' | 'savePageSpeechScript' | 'renderPageImage'>;
type InFlight = { abort: AbortController; promise: Promise<PageSpeechScript>; listeners: number };

export function createPageSpeechPlanner(ocr: SpeechScriptStore, options: PageSpeechOptions) {
  const preparing = new Map<string, InFlight>();

  return async (page: PageSpeechRequest, source: string, signal: AbortSignal, edited = false): Promise<PageSpeechScript> => {
    signal.throwIfAborted();
    const { folder, filename, pageIndex, revision } = page;
    const cached = await ocr.getPageSpeechScript(folder, filename, pageIndex, revision);
    signal.throwIfAborted();
    if (!cached) throw new PageSpeechFailure(409, 'changed');
    if (page.expectedScriptRevision && (!cached.sentences || cached.scriptRevision !== page.expectedScriptRevision)) {
      throw new PageSpeechFailure(409, 'changed');
    }
    if (page.fromLine && (cached.scriptRevision !== page.fromLine.scriptRevision || !cached.lineIds?.includes(page.fromLine.id))) {
      throw new PageSpeechFailure(409, 'changed');
    }
    if (cached.sentences && cached.scriptRevision) {
      return { ...cached, sentences: cached.sentences, scriptRevision: cached.scriptRevision, cached: true };
    }

    const key = JSON.stringify([folder, filename, pageIndex, revision, cached.scriptRevision]);
    let current = preparing.get(key);
    if (!current || current.abort.signal.aborted) {
      const abort = new AbortController();
      const promise = (async () => {
        const local = await options.resolveOcrModel?.() === layoutModel;
        const narration = local ? null : await options.resolveNarration?.();
        abort.signal.throwIfAborted();
        const candidates = local || narration ? [] : pageSpeechCandidates(source);
        let selected = local ? plainSpeech(source) : [];
        if (narration || candidates.length) {
          const model = narration ?? await options.resolveModel();
          if (!model) throw new PageSpeechFailure(503, 'llm_missing');
          const messages = narration
            ? narrationMessages(await ocr.renderPageImage(folder, filename, pageIndex, 1024), source, edited)
            : pageSpeechMessages(candidates);
          abort.signal.throwIfAborted();
          const answer = await streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
            model: model.model, messages, temperature: 0, reasoning_effort: narration ? 'none' : 'low',
            ...(narration && { chat_template_kwargs: { enable_thinking: model.preferences?.reasoning ?? false } }),
            ...chatPreferences(model.preferences),
          }, {
            context: { kind: 'selection' }, signal: abort.signal, request: options.request, headers: model.headers, timeoutMs: model.timeoutMs,
            requestQueue: model.requestQueue, concurrency: model.ocrConcurrency, priority: AI_MODEL_PRIORITY.foreground,
          });
          selected = narration ? readNarration(answer, source) : readPageSpeechSelection(answer, candidates);
        }
        abort.signal.throwIfAborted();
        if (!parsePageSpeechSentences(selected)) throw new PageSpeechFailure(422, 'too_long');
        const saved = await ocr.savePageSpeechScript(folder, filename, pageIndex, revision, cached.scriptRevision, selected);
        if (!saved?.sentences || !saved.scriptRevision) throw new PageSpeechFailure(409, 'changed');
        return { ...saved, sentences: saved.sentences, scriptRevision: saved.scriptRevision, cached: false };
      })();
      current = { abort, promise, listeners: 0 };
      preparing.set(key, current);
      const cleanup = () => { if (preparing.get(key)?.promise === promise) preparing.delete(key); };
      void promise.then(cleanup, cleanup);
    }

    current.listeners++;
    const waiter = new AbortController();
    try {
      return await new Promise<PageSpeechScript>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true, signal: waiter.signal });
        void current.promise.then(resolve, reject);
      });
    } finally {
      waiter.abort();
      if (--current.listeners === 0 && preparing.get(key) === current) current.abort.abort();
    }
  };
}
