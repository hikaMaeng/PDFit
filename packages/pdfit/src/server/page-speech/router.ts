import { once } from 'node:events';
import { viewerAiSignal, viewerRequestSignal } from '../services/viewerAi.js';
import { Router, type Request, type Response } from 'express';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { parseOcrPage } from '../../common/protocol/ocr/index.js';
import type { SummaryPage } from '../../common/protocol/ocr/summary.js';
import { generateSummary, summarySentences } from './summary.js';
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

type ScriptModel = Omit<SpeechEndpoint, 'voice'> & { ocrConcurrency?: number; preferences?: import('../../common/protocol/ai-model/index.js').ChatSettings };
export type PageSpeechOptions = {
  resolveModel(): Promise<ScriptModel | null>;
  resolveOcrModel?(): Promise<string | undefined>;
  resolveNarration?(): Promise<ScriptModel | null>;
  resolveSpeech(): Promise<SpeechEndpoint | null>;
  request?: typeof fetch;
  audioCache?: PageSpeechAudioCache;
};

export function createPageSpeechRouter(ocr: Pick<OcrService, 'getCachedPage' | 'renderPageImage' | 'getPageSpeechScript' | 'savePageSpeechScript' | 'withPageEdit' | 'summarySource' | 'saveSummary'>,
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
  const withSource = async <T>(req: Request, input: SummaryPage, work: () => Promise<T>) => {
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
  async function summary(req: Request, res: Response, action: 'status' | 'generate' | 'edit') {
    res.set('Cache-Control', 'no-store');
    const input = parseOcrPage(req.body);
    if (!input) { res.status(400).json({ code: 'invalid' }); return; }
    const client = new AbortController();
    const clientSignal = viewerRequestSignal(req, client.signal);
    const disconnect = () => client.abort();
    res.once('close', disconnect);
    let stream: ReturnType<typeof openEventStream<PageSpeechEvent>> | undefined;
    try {
      const source = await withSource(req, input, () => ocr.summarySource(input));
      const { missing, context, summary: saved } = source;
      if (action === 'status') {
        res.json({ missing, context, summary: saved && await withAudioStatus(saved) });
        return;
      }
      const expected = saved?.scriptRevision ?? null;
      if (missing.length || context !== req.body.context || expected !== req.body.expected) {
        throw new PageSpeechFailure(409, 'changed');
      }
      if (action === 'edit' && (!saved || typeof req.body.text !== 'string' || req.body.text.includes('\0'))) {
        throw new PageSpeechFailure(400, 'invalid');
      }
      clientSignal.throwIfAborted();
      if (action === 'generate') stream = openEventStream<PageSpeechEvent>(res, AI_MODEL_EVENT_STREAM);
      const lines = action === 'generate' ? await generateSummary(source.pages, options, clientSignal) : summarySentences(req.body.text);
      // No PDF lock during inference. Revalidate all OCR revisions inside the serialized write.
      const result = await withSource(req, input, () => ocr.saveSummary(input, context, expected, lines, clientSignal));
      if (stream) stream.write({ type: 'done' });
      else res.json({ missing, context, summary: await withAudioStatus(result) });
    } catch (error) {
      if (clientSignal.aborted) { if (!stream && !res.destroyed) res.end(); return; }
      const changed = error instanceof PdfPageEditError || [404, 409].includes((error as { status?: number }).status ?? 0);
      const failure = error instanceof PageSpeechFailure ? error : changed ? new PageSpeechFailure(409, 'changed')
        : error instanceof AiModelRequestError ? new PageSpeechFailure(502,
          [401, 403].includes(error.httpStatus ?? 0) ? 'llm_access_denied' : 'llm_unavailable')
        : new PageSpeechFailure(502, 'extraction_failed');
      if (stream) stream.write({ type: 'error', code: failure.code });
      else res.status(failure.status).json({ code: failure.code });
    } finally {
      stream?.close();
      res.off('close', disconnect);
    }
  }

  async function readSummary(input: PageSpeechRequest) {
    const { summary, context, missing } = await ocr.summarySource(input);
    if (missing.length || !summary || context !== input.revision ||
      summary.scriptRevision !== (input.fromLine?.scriptRevision ?? input.expectedScriptRevision)) {
      throw new PageSpeechFailure(409, 'changed');
    }
    return { ...summary, cached: true };
  }

  // See docs/api.md#page-read-aloud.
  async function serve(req: Request, res: Response, scriptOnly: boolean, isSummary = false) {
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
    const clientSignal = viewerRequestSignal(req, client.signal);
    let expiry: NodeJS.Timeout | undefined;
    const disconnect = () => {
      // Let a viewer reconnect to the same planner entry. Closing the viewer still aborts immediately.
      if (scriptOnly && stream && viewerAiSignal(req)) {
        expiry = setTimeout(() => client.abort(), 5000);
        expiry.unref();
      } else client.abort();
    };
    res.once('close', disconnect);
    let failure: PageSpeechError = 'extraction_failed';
    try {
      const read = () => ocr.getCachedPage(folder, filename, pageIndex);
      const saved = isSummary ? await withSource(req, input, () => readSummary(input)) : undefined;
      const page = saved ? undefined : await withSource(req, input, read);
      if (!saved) {
        if (!page || page.revision !== revision) { fail(409, 'changed'); return; }
        if (page.source === 'none' || !page.text.trim()) { fail(422, 'no_text'); return; }
        if (page.text.length > PAGE_SPEECH_SOURCE_LIMIT) { fail(422, 'too_long'); return; }
      }
      const speech = scriptOnly ? null : await options.resolveSpeech();
      if (!scriptOnly && !speech) { fail(503, 'tts_missing'); return; }
      clientSignal.throwIfAborted();
      if (!scriptOnly || req.get('Accept') === AI_MODEL_EVENT_STREAM) {
        stream = openEventStream<PageSpeechEvent>(res, AI_MODEL_EVENT_STREAM);
      }
      const planned = saved ?? await plan(input, page!.text, clientSignal, page!.edited);
      if (scriptOnly && (res.destroyed || clientSignal.aborted)) return;
      const script = await withAudioStatus(planned, scriptOnly ? undefined : speech);
      if (!saved && (await read())?.revision !== revision) { fail(409, 'changed'); return; }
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
          clientSignal.throwIfAborted();
          const current = saved ? await readSummary(input) : await ocr.getPageSpeechScript(folder, filename, pageIndex, revision);
          if (current?.lineIds?.includes(ids[index])) await audioCache.write(ids[index], profile, data);
        })),
      } : undefined;
      const startIndex = input.fromLine ? ids?.indexOf(input.fromLine.id) ?? -1 : 0;
      if (startIndex < 0) { fail(409, 'changed'); return; }
      const opening = input.fromLine ? await cache?.read(startIndex) : undefined;
      if (input.fromLine && !opening && ids) script.audioReady = script.audioReady?.filter(id => id !== ids[startIndex]);
      if (input.details && !saved) output.write({ type: 'script', script });
      if (!script.sentences.length) { fail(422, 'no_text'); return; }
      const ready = new Set(script.audioReady);
      await streamPageSpeech(script.sentences, speech, options.request ?? fetch, clientSignal, async (chunk, signal) => {
        for (let offset = 0; offset < chunk.length; offset += 32_768) {
          signal.throwIfAborted();
          if (!output.write({ type: 'audio', data: chunk.subarray(offset, offset + 32_768).toString('base64') })) {
            await once(res, 'drain', { signal });
          }
        }
      }, input.details ? () => { output.write({ type: 'chunk' }); } : undefined,
      input.progress ? (event) => { output.write(event); } : undefined, cache,
      input.fromLine && ids ? { index: startIndex, audio: opening ?? null, cached: (index) => ready.has(ids[index]) } : undefined, isSummary);
      output.write({ type: 'done' });
    } catch (error) {
      if (clientSignal.aborted) { if (!stream && !res.destroyed) res.end(); return; }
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
      clearTimeout(expiry);
      stream?.close();
      res.off('close', disconnect);
    }
  }
  router.post('/summary/status', (req, res) => summary(req, res, 'status'));
  router.post('/summary', (req, res) => summary(req, res, 'generate'));
  router.put('/summary', (req, res) => summary(req, res, 'edit'));
  router.post('/summary/audio', (req, res) => serve(req, res, false, true));
  router.post('/script/status', (req, res) => manage(req, res, 'status'));
  router.put('/script', (req, res) => manage(req, res, 'edit'));
  router.delete('/script', (req, res) => manage(req, res, 'delete'));
  router.post('/script', (req, res) => serve(req, res, true));
  router.post('/', (req, res) => serve(req, res, false));
  return router;
}
