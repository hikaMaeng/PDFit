import { Readable } from 'node:stream';
import { Router } from 'express';
import { AI_MODEL_EVENT_STREAM, aiModelTimeoutMs } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_LIMIT, PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE, PAGE_SPEECH_SOURCE_LIMIT, parsePageSpeechRequest, type PageSpeechError, type PageSpeechEvent } from '../../common/protocol/ocr/speech.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';
import { openEventStream } from '../services/eventStream.js';
import { pageSpeechMessages, readPageSpeechSelection } from './prompt.js';

type ModelEndpoint = { baseUrl: string; model: string; headers?: Record<string, string>; timeoutMs?: number };

export type PageSpeechOptions = {
  resolveModel(): Promise<(ModelEndpoint & { ocrConcurrency?: number }) | null>;
  resolveSpeech(): Promise<(ModelEndpoint & { voice: string }) | null>;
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
      const url = new URL(speech.baseUrl);
      url.pathname = `${url.pathname.replace(/\/$/, '')}/audio/speech`;
      const headers = new Headers(speech.headers);
      headers.set('Content-Type', 'application/json');
      headers.set('Accept', PAGE_SPEECH_MEDIA_TYPE);
      const signal = AbortSignal.any([client.signal, AbortSignal.timeout(speech.timeoutMs ?? aiModelTimeoutMs())]);
      const audio = await (options.request ?? fetch)(url.toString(), {
        method: 'POST', headers, signal,
        body: JSON.stringify({ model: speech.model, voice: speech.voice, input: selection, response_format: 'mp3' }),
      });
      if (!audio.ok || audio.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== PAGE_SPEECH_MEDIA_TYPE || !audio.body) {
        await audio.body?.cancel();
        console.warn('[page-speech] Unexpected synthesis response', audio.status);
        fail(502, failure);
        return;
      }
      let size = 0;
      for await (const chunk of Readable.fromWeb(audio.body as Parameters<typeof Readable.fromWeb>[0], { signal })) {
        size += chunk.length;
        if (size > PAGE_SPEECH_MAX_AUDIO_BYTES) throw new Error('Page speech audio exceeded the limit');
        for (let offset = 0; offset < chunk.length; offset += 32_768) {
          stream.write({ type: 'audio', data: chunk.subarray(offset, offset + 32_768).toString('base64') });
        }
      }
      if (size) stream.write({ type: 'done' });
      else fail(502, failure);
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
