import { once } from 'node:events';
import { Router } from 'express';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_LIMIT, PAGE_SPEECH_SOURCE_LIMIT, parsePageSpeechRequest, type PageSpeechError, type PageSpeechEvent } from '../../common/protocol/ocr/speech.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';
import { openEventStream } from '../services/eventStream.js';
import { pageSpeechMessages, readPageSpeechSelection } from './prompt.js';
import { streamPageSpeech, type SpeechEndpoint } from './synthesis.js';

export type PageSpeechOptions = {
  resolveModel(): Promise<(Omit<SpeechEndpoint, 'voice'> & { ocrConcurrency?: number }) | null>;
  resolveSpeech(): Promise<SpeechEndpoint | null>;
  request?: typeof fetch;
};

export function createPageSpeechRouter(ocr: Pick<OcrService, 'getCachedPage'>, options: PageSpeechOptions, edits?: PageEditCoordinator) {
  const router = Router();
  // See docs/api.md#page-read-aloud.
  router.post('/', async (req, res) => {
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
      const [model, speech] = await Promise.all([options.resolveModel(), options.resolveSpeech()]);
      if (!model) { fail(503, 'llm_missing'); return; }
      if (!speech) { fail(503, 'tts_missing'); return; }
      client.signal.throwIfAborted();
      stream = openEventStream<PageSpeechEvent>(res, AI_MODEL_EVENT_STREAM);
      const selection = readPageSpeechSelection(await streamAiCompletion(chatCompletionsUrl(model.baseUrl), {
        model: model.model, messages: pageSpeechMessages(page.text), temperature: 0,
      }, {
        signal: client.signal, request: options.request, headers: model.headers, timeoutMs: model.timeoutMs,
        concurrency: model.ocrConcurrency, priority: AI_MODEL_PRIORITY.foreground,
      }), page.text);
      if (!selection) { fail(422, 'no_text'); return; }
      if (Array.from(selection).length > PAGE_SPEECH_LIMIT) { fail(422, 'too_long'); return; }
      if ((await read())?.revision !== revision) { fail(409, 'changed'); return; }

      failure = 'speech_failed';
      const output = stream;
      await streamPageSpeech(selection, speech, options.request ?? fetch, client.signal, async (chunk, signal) => {
        for (let offset = 0; offset < chunk.length; offset += 32_768) {
          signal.throwIfAborted();
          if (!output.write({ type: 'audio', data: chunk.subarray(offset, offset + 32_768).toString('base64') })) {
            await once(res, 'drain', { signal });
          }
        }
      });
      output.write({ type: 'done' });
    } catch (error) {
      if (client.signal.aborted) return;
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
  });
  return router;
}
