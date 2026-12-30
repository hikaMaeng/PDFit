import { chatPreferences } from '../../common/protocol/ai-model/index.js';
import { createHash } from 'node:crypto';
import {
  isEditableTranslationMarkdown, TRANSLATION_TEXT_LIMIT, type SavedTranslation, type TranslationError,
  type TranslationPage, type TranslationRequest,
  type TranslationBook,
} from '../../common/protocol/page-translation/index.js';
import type { PageTranslationStore } from '../../shared/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';
import { pageTranslationMessages } from './prompt.js';
import type { PageTranslationOptions } from './router.js';

export class PageTranslationFailure extends Error {
  constructor(readonly code: TranslationError) { super(code); }
}

export type PageTranslationSnapshot = { previous: string | null; ocrRevision?: string };

function fingerprint(result?: SavedTranslation | null) {
  return result ? createHash('sha256').update(JSON.stringify([
    result.languages.source, result.languages.target, result.input?.mode,
    result.input?.mode === 'manual' ? result.input.text : null, result.markdown,
  ])).digest('hex') : null;
}

export function createPageTranslationService(store: PageTranslationStore, ocr: OcrService, options: PageTranslationOptions) {
  const running = new Set<string>();
  const cached = ({ folder, filename, page }: TranslationPage) => ocr.getCachedPage(folder, filename, page - 1);
  return {
    read: (page: TranslationPage) => store.get(page),
    begin({ folder, filename, page }: TranslationPage) {
      const key = JSON.stringify([folder, filename, page]);
      if (running.has(key)) return null;
      running.add(key);
      return () => { running.delete(key); };
    },
    async source(request: TranslationRequest) {
      const current = await store.get(request);
      if (!current) throw new PdfPageEditError('missing');
      const previous = fingerprint(current.translation);
      const { folder, filename, page, input } = request;
      if (input.mode === 'manual') {
        if (page > await ocr.pdfPageCount(folder, filename)) throw new PdfPageEditError('conflict');
        return { text: input.text, snapshot: { previous } };
      }
      const original = await cached(request);
      const text = original?.source === 'none' ? '' : original?.text ?? '';
      if (!text.trim()) throw new PageTranslationFailure('ocr_required');
      return { text, snapshot: { previous, ocrRevision: original?.revision } };
    },
    async generate(request: TranslationRequest, text: string,
      callbacks: Pick<NonNullable<Parameters<typeof streamAiCompletion>[2]>, 'signal' | 'onProgress' | 'onDelta'> = {}) {
      if (text.length > TRANSLATION_TEXT_LIMIT) throw new PageTranslationFailure('input_too_long');
      const model = await options.resolveModel();
      if (!model) throw new PageTranslationFailure('model_missing');
      const markdown = (await streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
        model: model.model, messages: pageTranslationMessages(request.languages, text), temperature: 0.2, ...chatPreferences(model.preferences),
      }, {
        context: { kind: 'translation', language: request.languages.target }, headers: model.headers, request: options.request, requestQueue: model.requestQueue, concurrency: model.ocrConcurrency, timeoutMs: model.timeoutMs,
        priority: AI_MODEL_PRIORITY.foreground, ...callbacks,
      })).trim();
      if (!isEditableTranslationMarkdown(markdown)) throw new PageTranslationFailure('failed');
      return markdown;
    },
    async save(page: TranslationPage, result: SavedTranslation, snapshot: PageTranslationSnapshot, signal?: AbortSignal) {
      const save = async () => {
        signal?.throwIfAborted();
        const current = await store.get(page);
        if (!current) throw new PdfPageEditError('missing');
        const before = fingerprint(current.translation);
        if (before === fingerprint(result)) return true;
        if (before !== snapshot.previous || (snapshot.ocrRevision !== undefined &&
          (await cached(page))?.revision !== snapshot.ocrRevision)) return false;
        return store.save(page, result, current.translation ?? null, snapshot.ocrRevision);
      };
      return ocr.withPageEdit ? ocr.withPageEdit(save) : save();
    },
    changed(page: TranslationPage, revision?: string, origin?: string) {
      const { folder, filename, page: number } = page;
      try { options.onChange?.({ folder, filename, page: number, kind: 'result', revision, origin }); }
      catch (error) { console.warn('[page-translation] Could not notify viewers:', error instanceof Error ? error.name : 'Error'); }
    },
    languagesChanged({ folder, filename }: TranslationBook) {
      try { options.onChange?.({ folder, filename, kind: 'languages' }); }
      catch (error) { console.warn('[page-translation] Could not notify viewers:', error instanceof Error ? error.name : 'Error'); }
    },
  };
}

export type PageTranslationService = ReturnType<typeof createPageTranslationService>;
