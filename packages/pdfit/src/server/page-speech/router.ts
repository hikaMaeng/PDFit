import { once } from 'node:events';
import { Router, type Request, type Response } from 'express';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_SOURCE_LIMIT, parseEditPageSpeechScriptRequest, parsePageSpeechRequest, parsePageSpeechSentences, type PageSpeechError, type PageSpeechEvent, type PageSpeechRequest, type StoredPageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { AiModelRequestError } from '../services/aiModelRequest.js';
import { openEventStream } from '../services/eventStream.js';
import { createPageSpeechPlanner, PageSpeechFailure } from './script.js';
import { splitPageSpeechText } from './prompt.js';
import { streamPageSpeech, type SpeechEndpoint } from './synthesis.js';
import { speechAudioProfile, type PageSpeechAudioCache } from './audioCache.js';

export type PageSpeechOptions = {
  resolveModel(): Promise<(Omit<SpeechEndpoint, 'voice'> & { ocrConcurrency?: number; preferences?: import('../../common/protocol/ai-model/index.js').ChatSettings }) | null>;
  resolveSpeech(): Promise<SpeechEndpoint | null>;
  request?: typeof fetch;
  audioCache?: PageSpeechAudioCache;
};

export function createPageSpeechRouter(ocr: Pick<OcrService, 'getCachedPage' | 'getPageSpeechScript' | 'savePageSpeechScript' | 'withPageEdit'>,
  options: PageSpeechOptions, edits?: PageEditCoordinator) {
  const router = Router();
  const plan = createPageSpeechPlanner(ocr, options);
  const audioCache = options.audioCache;
  async function withAudioStatus<T extends StoredPageSpeechScript>(script: T, speech?: SpeechEndpoint | null): Promise<T> {
    if (!audioCache || !script.lineIds?.length) return script;
    const endpoint = speech === undefined ? await options.resolveSpeech() : speech;
    const audioReady = endpoint ? await audioCache.ready(script.lineIds, speechAudioProfile(endpoint)) : [];
    return { ...script, audioReady };
  }
  const withSource = async <T>(req: Request, input: PageSpeechRequest, work: () => Promise<T>) => {
    const fileRevision = req.get(PDF_PAGE_REVISION_HEADER);
    if (edits && fileRevision) return edits.write(input, fileRevision, work);
    await edits?.ready(input);
    return work();
  };
  async function manage(req: Request, res: Response, operation: 'status' | 'edit' | 'delete') {
    res.set('Cache-Control', 'no-store');
    try {
      if (operation === 'status') {
        const input = parsePageSpeechRequest(req.body);
        if (!input) throw new PageSpeechFailure(400, 'invalid');
        const { folder, filename, pageIndex, revision } = input;
        const script = await withSource(req, input, () => ocr.getPageSpeechScript(folder, filename, pageIndex, revision));
        if (!script) throw new PageSpeechFailure(409, 'changed');
        res.json(await withAudioStatus(script));
        return;
      }
      const input = parseEditPageSpeechScriptRequest(req.body, operation === 'edit');
      if (!input) throw new PageSpeechFailure(400, 'invalid');
      const { folder, filename, pageIndex, revision, scriptRevision, text, clearAudioId } = input;
      let { lines } = input;
      if (clearAudioId) {
        const current = await withSource(req, input, () => ocr.getPageSpeechScript(folder, filename, pageIndex, revision));
        if (!current?.sentences || !current.lineIds?.includes(clearAudioId) || current.scriptRevision !== scriptRevision) {
          throw new PageSpeechFailure(409, 'changed');
        }
        // Changing the audio identity also prevents an earlier stream from restoring the deleted MP3.
        lines = current.sentences.map((text, index) => {
          const id = current.lineIds?.[index];
          return { text, id: id === clearAudioId ? undefined : id };
        });
      }
      const sentences = lines ? lines.map((line) => line.text) : text === undefined ? null : splitPageSpeechText(text);
      if (sentences && !parsePageSpeechSentences(sentences)) throw new PageSpeechFailure(422, 'too_long');
      const script = await withSource(req, input, () => ocr.savePageSpeechScript(folder, filename, pageIndex, revision, scriptRevision, sentences, lines));
      if (!script) throw new PageSpeechFailure(409, 'changed');
      res.json(await withAudioStatus(script));
    } catch (error) {
      if (error instanceof PageSpeechFailure) {
        res.status(error.status).json({ code: error.code });
      } else if (error instanceof PdfPageEditError || [404, 409].includes((error as { status?: number }).status ?? 0)) {
        res.status(409).json({ code: 'changed' });
      } else {
        console.warn('[page-speech] script management failed', error instanceof Error ? error.name : 'Error');
        res.status(502).json({ code: 'speech_failed' });
      }
    }
  }
  // See docs/api.md#page-read-aloud.
  async function serve(req: Request, res: Response, scriptOnly: boolean) {
    res.set('Cache-Control', 'no-store');
    let stream: ReturnType<typeof openEventStream<PageSpeechEvent>> | undefined;
    const fail = (status: number, code: PageSpeechError) => {
      if (stream) stream.write({ type: 'error', code });
      else res.status(status).json({ code });
    };
    const input = parsePageSpeechRequest(req.body);
    if (!input || (scriptOnly && input.fromLine)) { fail(400, 'invalid'); return; }
    const { folder, filename, pageIndex, revision } = input;
    const client = new AbortController();
    const disconnect = () => client.abort();
    res.once('close', disconnect);
    let failure: PageSpeechError = 'extraction_failed';
    try {
      const read = () => ocr.getCachedPage(folder, filename, pageIndex);
      const page = await withSource(req, input, read);
      if (!page || page.revision !== revision) { fail(409, 'changed'); return; }
      if (page.source === 'none' || !page.text.trim()) { fail(422, 'no_text'); return; }
      if (page.text.length > PAGE_SPEECH_SOURCE_LIMIT) { fail(422, 'too_long'); return; }
      const speech = scriptOnly ? null : await options.resolveSpeech();
      if (!scriptOnly && !speech) { fail(503, 'tts_missing'); return; }
      client.signal.throwIfAborted();
      if (!scriptOnly || req.get('Accept') === AI_MODEL_EVENT_STREAM) {
        stream = openEventStream<PageSpeechEvent>(res, AI_MODEL_EVENT_STREAM);
      }
      const script = await withAudioStatus(await plan(input, page.text, client.signal), scriptOnly ? undefined : speech);
      if ((await read())?.revision !== revision) { fail(409, 'changed'); return; }
      if (!stream) { res.json(script); return; }
      if (!speech) {
        stream.write({ type: 'script', script });
        stream.write({ type: 'done' });
        return;
      }
      failure = 'speech_failed';
      const output = stream;
      const ids = script.lineIds;
      const profile = speechAudioProfile(speech);
      const cache = audioCache && ids ? {
        read: (index: number) => audioCache.read(ids[index], profile),
        write: (index: number, data: Buffer) => withSource(req, input, () => ocr.withPageEdit(async () => {
          client.signal.throwIfAborted();
          const current = await ocr.getPageSpeechScript(folder, filename, pageIndex, revision);
          if (current?.lineIds?.includes(ids[index])) await audioCache.write(ids[index], profile, data);
        })),
      } : undefined;
      const startIndex = input.fromLine ? ids?.indexOf(input.fromLine.id) ?? -1 : 0;
      const opening = input.fromLine && startIndex >= 0 ? await cache?.read(startIndex) : undefined;
      if (input.fromLine && !opening) {
        // A voice change or cache eviction can invalidate a green button between display and click.
        output.write({ type: 'script', script: await withAudioStatus(script, speech) });
        fail(409, 'changed');
        return;
      }
      if (input.details) output.write({ type: 'script', script });
      if (!script.sentences.length) { fail(422, 'no_text'); return; }
      const ready = new Set(script.audioReady);
      await streamPageSpeech(script.sentences, speech, options.request ?? fetch, client.signal, async (chunk, signal) => {
        for (let offset = 0; offset < chunk.length; offset += 32_768) {
          signal.throwIfAborted();
          if (!output.write({ type: 'audio', data: chunk.subarray(offset, offset + 32_768).toString('base64') })) {
            await once(res, 'drain', { signal });
          }
        }
      }, input.details ? () => { output.write({ type: 'chunk' }); } : undefined,
      input.progress ? (event) => { output.write(event); } : undefined, cache,
      opening && ids ? { index: startIndex, audio: opening, cached: (index) => ready.has(ids[index]) } : undefined);
      output.write({ type: 'done' });
    } catch (error) {
      if (client.signal.aborted) return;
      if (error instanceof PageSpeechFailure) { fail(error.status, error.code); return; }
      if (error instanceof PdfPageEditError || [404, 409].includes((error as { status?: number }).status ?? 0)) {
        fail(409, 'changed');
        return;
      }
      if (failure === 'extraction_failed' && error instanceof Error && error.name === 'TimeoutError') {
        console.warn('[page-speech] script preparation timed out');
        fail(503, 'llm_unavailable');
        return;
      }
      if (error instanceof AiModelRequestError && failure === 'extraction_failed') {
        const { httpStatus, failureKind, code } = error;
        console.warn('[page-speech] LLM request failed', { httpStatus, failureKind, code });
        if (httpStatus === 401 || httpStatus === 403) { fail(502, 'llm_access_denied'); return; }
        if (failureKind === 'transient-transport' || failureKind === 'model-unavailable') {
          fail(503, 'llm_unavailable');
          return;
        }
      } else {
        console.warn('[page-speech]', failure, error instanceof Error ? error.name : 'Error');
      }
      fail(502, failure);
    } finally {
      stream?.close();
      res.off('close', disconnect);
    }
  }
  router.post('/script/status', (req, res) => manage(req, res, 'status'));
  router.put('/script', (req, res) => manage(req, res, 'edit'));
  router.delete('/script', (req, res) => manage(req, res, 'delete'));
  router.post('/script', (req, res) => serve(req, res, true));
  router.post('/', (req, res) => serve(req, res, false));
  return router;
}
