import { PAGE_SUMMARY_PATH, type PageSummary } from '../../common/protocol/ocr/summary.js';
import { AI_MODEL_EVENT_STREAM } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE, PAGE_SPEECH_PATH, PAGE_SPEECH_SCRIPT_PATH, PAGE_SPEECH_SCRIPT_STATUS_PATH, parsePageSpeechError, parsePageSpeechEvent, parsePageSpeechScript, parseStoredPageSpeechScript, type EditPageSpeechScriptRequest, type PageSpeechProgress, type PageSpeechRequest, type PageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { readServerSentData } from '../../common/protocol/server-sent-data.js';
import { pageRevisionHeaders } from './pageRevision.js';

export async function managePageSpeechScript(
  input: PageSpeechRequest | EditPageSpeechScriptRequest,
  fileRevision: string | null | undefined,
  operation: 'status' | 'edit' | 'delete',
  signal: AbortSignal,
) {
  const response = await fetch(operation === 'status' ? PAGE_SPEECH_SCRIPT_STATUS_PATH : PAGE_SPEECH_SCRIPT_PATH, {
    method: { status: 'POST', edit: 'PUT', delete: 'DELETE' }[operation],
    headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(fileRevision) },
    body: JSON.stringify(input), signal,
  });
  const body: unknown = await response.json().catch(() => null);
  const script = response.ok ? parseStoredPageSpeechScript(body) : null;
  return script ? { script } as const : { error: parsePageSpeechError(body) ?? 'speech_failed' } as const;
}

export async function fetchPageSpeechScript(input: PageSpeechRequest, fileRevision: string | null | undefined, signal: AbortSignal) {
  const disconnected = { error: 'script_unavailable' } as const;
  // A lost response can leave a complete script in storage or a selection still in flight.
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    const result = await requestScript(input, fileRevision, signal);
    if (!('receivedScript' in result)) return result;
    // Give the network a moment to reconnect within the server's five-second grace period.
    if (!result.receivedScript && attempt === 0) await new Promise(resolve => setTimeout(resolve, 750));
    signal.throwIfAborted();
    const status = await managePageSpeechScript(input, fileRevision, 'status', signal).catch(() => null);
    signal.throwIfAborted();
    if (!status) return disconnected;
    if (status.error) return status.error === 'speech_failed' ? disconnected : { error: status.error };
    const saved = parsePageSpeechScript({ ...status.script, cached: true });
    if (saved) return { script: saved };
    // Do not recreate a script deleted after the server sent it.
    if (result.receivedScript || status.script.scriptRevision) break;
  }
  return disconnected;
}

async function requestScript(input: PageSpeechRequest, fileRevision: string | null | undefined, signal: AbortSignal) {
  let script: PageSpeechScript | undefined;
  try {
    const response = await fetch(PAGE_SPEECH_SCRIPT_PATH, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: AI_MODEL_EVENT_STREAM, ...pageRevisionHeaders(fileRevision) },
      body: JSON.stringify(input), signal,
    });
    if (response.ok && response.body && response.headers.get('content-type')?.startsWith(AI_MODEL_EVENT_STREAM)) {
      for await (const data of readServerSentData(response.body, signal)) {
        const event = parsePageSpeechEvent(JSON.parse(data));
        if (event?.type === 'error') return { error: event.code } as const;
        if (event?.type === 'done' && script) return { script } as const;
        if (event?.type !== 'script' || script) return { error: 'script_unavailable' } as const;
        script = event.script;
      }
      return { receivedScript: !!script };
    }
    // Older servers and errors raised before opening the stream use JSON.
    const body: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    const json = response.ok && parsePageSpeechScript(body);
    if (json) return { script: json } as const;
    const code = parsePageSpeechError(body);
    if (!code && [502, 503, 504].includes(response.status)) return { receivedScript: false };
    return { error: code ?? 'script_unavailable' } as const;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SyntaxError) return { error: 'script_unavailable' } as const;
    return { receivedScript: !!script };
  }
}

export async function fetchPageSpeech(
  input: PageSpeechRequest & { summary?: PageSummary },
  fileRevision: string | null | undefined,
  signal: AbortSignal,
  appendAudio?: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>,
  events?: { onScript(script: PageSpeechScript): void; onChunk(): void; onProgress(event: PageSpeechProgress): void },
) {
  const { summary, ...page } = input;
  const response = await fetch(summary ? `${PAGE_SUMMARY_PATH}/audio` : PAGE_SPEECH_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: AI_MODEL_EVENT_STREAM, ...pageRevisionHeaders(fileRevision) },
    body: JSON.stringify({ ...page, details: true, progress: true }),
    signal,
  });
  if (!response.ok) {
    const code = parsePageSpeechError(await response.json().catch(() => null));
    return { error: code ?? 'speech_failed' } as const;
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith(AI_MODEL_EVENT_STREAM)) {
    return { error: 'speech_failed' } as const;
  }
  // The server checked the requested summary revision before opening the stream.
  if (summary) events?.onScript({ ...summary, cached: true });
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const sentences: Blob[] = [];
  const start = page.fromLine && summary ? summary.lineIds.indexOf(page.fromLine.id) : 0;
  let completed = 0;
  let segmentBytes = 0;
  let size = 0;
  for await (const data of readServerSentData(response.body, signal)) {
    const event = parsePageSpeechEvent(JSON.parse(data), !!summary);
    if (!event) break;
    if (event.type === 'error') return { error: event.code } as const;
    if (event.type === 'script') { events?.onScript(event.script); continue; }
    if (event.type === 'progress') { events?.onProgress(event); continue; }
    if (event.type === 'chunk') {
      if (summary && (!segmentBytes || completed + start >= summary.sentences.length)) break;
      if (summary && !appendAudio) {
        sentences.push(new Blob(parts));
        parts.length = 0;
      }
      completed++;
      segmentBytes = 0;
      events?.onChunk();
      continue;
    }
    if (event.type === 'done') {
      if (summary && (segmentBytes || completed + start !== summary.sentences.length)) break;
      if (size) return { audio: appendAudio ? null : new Blob(summary ? sentences : parts, { type: PAGE_SPEECH_MEDIA_TYPE }) };
      break;
    }
    const chunk = Uint8Array.from(atob(event.data), (byte) => byte.charCodeAt(0));
    size += chunk.byteLength;
    segmentBytes += chunk.byteLength;
    if ((summary ? segmentBytes : size) > PAGE_SPEECH_MAX_AUDIO_BYTES) break;
    if (appendAudio) await appendAudio(chunk);
    else parts.push(chunk);
  }
  return { error: 'speech_failed' } as const;
}
