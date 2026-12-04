import { once } from 'node:events';
import { Router, type Request, type Response } from 'express';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_SOURCE_LIMIT, parsePageSpeechRequest, type PageSpeechError, type PageSpeechEvent } from '../../common/protocol/ocr/speech.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { openEventStream } from '../services/eventStream.js';
import { createPageSpeechPlanner, PageSpeechFailure } from './script.js';
import { streamPageSpeech, type SpeechEndpoint } from './synthesis.js';

export type PageSpeechOptions = {
  resolveModel(): Promise<(Omit<SpeechEndpoint, 'voice'> & { ocrConcurrency?: number }) | null>;
  resolveSpeech(): Promise<SpeechEndpoint | null>;
  request?: typeof fetch;
};

export function createPageSpeechRouter(ocr: Pick<OcrService, 'getCachedPage' | 'getPageSpeechScript' | 'savePageSpeechScript'>,
  options: PageSpeechOptions, edits?: PageEditCoordinator) {
  const router = Router();
  const plan = createPageSpeechPlanner(ocr, options);
  // See docs/api.md#page-read-aloud.
  async function serve(req: Request, res: Response, scriptOnly: boolean) {
    res.set('Cache-Control', 'no-store');
    let stream: ReturnType<typeof openEventStream<PageSpeechEvent>> | undefined;
    const fail = (status: number, code: PageSpeechError) => {
      if (stream) stream.write({ type: 'error', code });
      else res.status(status).json({ code });
    };
    const input = parsePageSpeechRequest(req.body);
    if (!input) { fail(400, 'invalid'); return; }
    const { folder, filename, pageIndex, revision } = input;
    const client = new AbortController();
    const disconnect = () => client.abort();
    res.once('close', disconnect);
    let failure: PageSpeechError = 'extraction_failed';
    try {
      const read = () => ocr.getCachedPage(folder, filename, pageIndex);
      const fileRevision = req.get(PDF_PAGE_REVISION_HEADER);
      let page;
      if (edits && fileRevision) page = await edits.write(input, fileRevision, read);
      else {
        await edits?.ready(input);
        page = await read();
      }
      if (!page || page.revision !== revision) { fail(409, 'changed'); return; }
      if (page.source === 'none' || !page.text.trim()) { fail(422, 'no_text'); return; }
      if (page.text.length > PAGE_SPEECH_SOURCE_LIMIT) { fail(422, 'too_long'); return; }
      const speech = scriptOnly ? null : await options.resolveSpeech();
      if (!scriptOnly && !speech) { fail(503, 'tts_missing'); return; }
      client.signal.throwIfAborted();
      if (!scriptOnly) stream = openEventStream<PageSpeechEvent>(res, AI_MODEL_EVENT_STREAM);
      const script = await plan(input, page.text, client.signal);
      if ((await read())?.revision !== revision) { fail(409, 'changed'); return; }
      if (!stream || !speech) { res.json(script); return; }
      if (input.details) stream.write({ type: 'script', script });
      if (!script.sentences.length) { fail(422, 'no_text'); return; }

      failure = 'speech_failed';
      const output = stream;
      await streamPageSpeech(script.sentences, speech, options.request ?? fetch, client.signal, async (chunk, signal) => {
        for (let offset = 0; offset < chunk.length; offset += 32_768) {
          signal.throwIfAborted();
          if (!output.write({ type: 'audio', data: chunk.subarray(offset, offset + 32_768).toString('base64') })) {
            await once(res, 'drain', { signal });
          }
        }
      }, input.details ? () => { output.write({ type: 'chunk' }); } : undefined);
      output.write({ type: 'done' });
    } catch (error) {
      if (client.signal.aborted) return;
      if (error instanceof PageSpeechFailure) { fail(error.status, error.code); return; }
      if (error instanceof PdfPageEditError || [404, 409].includes((error as { status?: number }).status ?? 0)) {
        fail(409, 'changed');
        return;
      }
      console.warn('[page-speech]', failure, error instanceof Error ? error.name : 'Error');
      fail(502, failure);
    } finally {
      stream?.close();
      res.off('close', disconnect);
    }
  }
  router.post('/script', (req, res) => serve(req, res, true));
  router.post('/', (req, res) => serve(req, res, false));
  return router;
}
