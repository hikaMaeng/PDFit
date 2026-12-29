import { viewerRequestSignal } from '../services/viewerAi.js';
import { Router } from 'express';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import { PAGE_TRANSLATION_LANGUAGES_PATH, PAGE_TRANSLATION_ORIGIN_HEADER, parseTranslationBook, parseTranslationLanguageChange,
  parseTranslationOrigin, parseTranslationPage, parseTranslationRequest, parseTranslationResultEdit,
  type SavedTranslation, type TranslationChange, type TranslationEvent } from '../../common/protocol/page-translation/index.js';
import type { BookBotModelConfig } from '../book-bot/types.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { sendPageRevisionError } from '../pdf-page-edit/metadata.js';
import type { PageTranslationStore } from '../../shared/index.js';
import { openEventStream } from '../services/eventStream.js';
import { createPageTranslationService, PageTranslationFailure } from './service.js';

export type PageTranslationOptions = {
  resolveModel: () => Promise<Omit<BookBotModelConfig, 'contextTokens'> | null>;
  request?: typeof fetch;
  onChange?: (change: TranslationChange) => void;
};

// See docs/api.md#page-translation-local-runtime.
export function createPageTranslationRouter(store: PageTranslationStore, ocr: OcrService,
  options: PageTranslationOptions, edits?: PageEditCoordinator, service = createPageTranslationService(store, ocr, options)) {
  const router = Router();
  const changed = (change: TranslationChange) => {
    try { options.onChange?.(change); }
    catch (error) { console.warn('[page-translation] Could not notify viewers:', error instanceof Error ? error.name : 'Error'); }
  };

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin && (!URL.canParse(origin) || new URL(origin).host !== req.get('host'))) {
      res.sendStatus(403);
      return;
    }
    next();
  });

  router.get('/', async (req, res, next) => {
    const page = parseTranslationPage(req.query);
    if (!page) { res.sendStatus(400); return; }
    try {
      const revision = req.get(PDF_PAGE_REVISION_HEADER);
      if (!revision) await edits?.ready(page);
      const result = revision && edits ? await edits.write(page, revision, () => store.get(page)) : await store.get(page);
      if (result) res.json(result);
      else res.sendStatus(404);
    } catch (error) { if (!sendPageRevisionError(res, error)) next(error); }
  });

  router.put(PAGE_TRANSLATION_LANGUAGES_PATH, async (req, res, next) => {
    const book = parseTranslationBook(req.query);
    const change = parseTranslationLanguageChange(req.body);
    if (!book || !change) { res.sendStatus(400); return; }
    try {
      const result = await store.setLanguage(book, change);
      if (result) {
        changed({ ...book, kind: 'languages', origin: parseTranslationOrigin(req.get(PAGE_TRANSLATION_ORIGIN_HEADER)) });
        res.json(result);
      } else res.sendStatus(404);
    } catch (error) { next(error); }
  });

  router.patch('/', async (req, res, next) => {
    const page = parseTranslationPage(req.query);
    const edit = parseTranslationResultEdit(req.body);
    if (!page || !edit) { res.sendStatus(400); return; }
    const finish = service.begin(page);
    if (!finish) { res.status(409).json({ code: 'busy' }); return; }
    const revision = req.get(PDF_PAGE_REVISION_HEADER);
    const save = async () => {
      const current = await store.get(page);
      if (!current) throw new PdfPageEditError('missing');
      if (page.page > await ocr.pdfPageCount(page.folder, page.filename)) throw new PdfPageEditError('conflict');
      if (current.translation?.markdown === edit.markdown) return current.translation;
      if ((current.translation?.markdown ?? null) !== edit.previousMarkdown) return null;
      const result: SavedTranslation = {
        languages: current.translation?.languages ?? current.languages,
        input: current.translation?.input ?? null,
        markdown: edit.markdown,
      };
      if (!await store.save(page, result, current.translation ?? null)) return null;
      changed({ ...page, kind: 'result', revision, origin: parseTranslationOrigin(req.get(PAGE_TRANSLATION_ORIGIN_HEADER)) });
      return result;
    };
    try {
      const result = edits ? await edits.write(page, revision, save) : await save();
      if (result) res.json(result);
      else res.status(409).json({ code: 'result_changed' });
    } catch (error) {
      if (!sendPageRevisionError(res, error)) next(error);
    } finally {
      finish();
    }
  });

  router.post('/', async (req, res) => {
    const translation = parseTranslationRequest(req.body);
    if (!translation) { res.sendStatus(400); return; }
    const { input, languages } = translation;
    const stream = openEventStream<TranslationEvent>(res, AI_MODEL_EVENT_STREAM);
    const finish = service.begin(translation);
    if (!finish) {
      stream.write({ type: 'error', error: 'busy' });
      stream.close();
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    const signal = viewerRequestSignal(req, controller.signal);
    const revision = req.get(PDF_PAGE_REVISION_HEADER);
    const write = <T>(work: () => Promise<T>) => edits ? edits.write(translation, revision, work) : work();
    try {
      const { text, snapshot } = await write(() => service.source(translation));
      signal.throwIfAborted();
      const markdown = await service.generate(translation, text, {
        signal, onProgress: (phase) => stream.write({ type: 'progress', phase }),
        onDelta: (text) => stream.write({ type: 'delta', text }),
      });
      const saved: SavedTranslation = { languages, input, markdown };
      await write(async () => {
        if (!await service.save(translation, saved, snapshot, signal)) throw new PdfPageEditError('conflict');
        service.changed(translation, revision, parseTranslationOrigin(req.get(PAGE_TRANSLATION_ORIGIN_HEADER)));
      });
      stream.write({ type: 'saved', translation: saved });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof PdfPageEditError) stream.write({ type: 'error', error: 'page_changed' });
      else if (error instanceof PageTranslationFailure) stream.write({ type: 'error', error: error.code });
      else {
        console.warn('[page-translation] Request failed:', error instanceof Error ? error.name : 'Error');
        stream.write({ type: 'error', error: 'failed' });
      }
    } finally {
      finish();
      res.off('close', abort);
      stream.close();
    }
  });
  return router;
}
