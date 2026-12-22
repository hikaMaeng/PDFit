import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_SPEECH_PATH = '/api/ocr/page/speech';
export const PAGE_SPEECH_SCRIPT_PATH = `${PAGE_SPEECH_PATH}/script`;
export const PAGE_SPEECH_SCRIPT_STATUS_PATH = `${PAGE_SPEECH_SCRIPT_PATH}/status`;
export const PAGE_SPEECH_MEDIA_TYPE = 'audio/mpeg';
export const PAGE_SPEECH_OPENING_SENTENCES = 3;
export const PAGE_SPEECH_MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const PAGE_SPEECH_LIMIT = 4096;
export const PAGE_SPEECH_SOURCE_LIMIT = 12_000;

export type PageSpeechRequest = {
  folder: string;
  filename: string;
  pageIndex: number;
  revision: string;
  details?: true;
  progress?: true;
  expectedScriptRevision?: string;
  fromLine?: { id: string; scriptRevision: string };
};

export type SpeechLineEdit = { id?: string; text: string };
type SpeechLineMetadata = { lineIds?: string[]; audioReady?: string[] };
export type StoredPageSpeechScript = { sentences: string[] | null; scriptRevision: string | null } & SpeechLineMetadata;
export type PageSpeechScript = { sentences: string[]; scriptRevision: string; cached: boolean } & SpeechLineMetadata;
export type EditPageSpeechScriptRequest = PageSpeechRequest & {
  scriptRevision: string; text?: string; lines?: SpeechLineEdit[]; clearAudioId?: string;
};

export function isLineId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

export function validSentences(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((sentence) =>
    typeof sentence === 'string' && sentence.trim() && !/[\r\n\0]/.test(sentence));
}

export function parsePageSpeechSentences(value: unknown): string[] | null {
  if (!validSentences(value) || value.length > PAGE_SPEECH_LIMIT) return null;
  return Array.from(value.join(' ')).length <= PAGE_SPEECH_LIMIT ? value : null;
}

export function parseStoredPageSpeechScript(value: unknown, summary = false): StoredPageSpeechScript | null {
  if (!value || typeof value !== 'object' || !('sentences' in value) || !('scriptRevision' in value)) return null;
  const { sentences, scriptRevision } = value;
  if (sentences === null && scriptRevision === null) return { sentences, scriptRevision };
  if (typeof scriptRevision !== 'string' || !/^[a-f0-9-]{36}$/.test(scriptRevision)) return null;
  if (sentences === null) return { sentences, scriptRevision };
  const lines = summary && validSentences(sentences) ? sentences : parsePageSpeechSentences(sentences);
  if (!lines) return null;
  const { lineIds, audioReady } = value as SpeechLineMetadata;
  if (lineIds !== undefined && (!Array.isArray(lineIds) || !lineIds.every(isLineId) ||
    lineIds.length !== lines.length || new Set(lineIds).size !== lineIds.length)) return null;
  const ids = new Set(lineIds);
  if (audioReady !== undefined && (!Array.isArray(audioReady) || !audioReady.every((id) => ids.has(id)))) return null;
  return { sentences: lines, scriptRevision, ...(lineIds && { lineIds }), ...(audioReady && { audioReady }) };
}

export function parsePageSpeechScript(value: unknown): PageSpeechScript | null {
  const script = parseStoredPageSpeechScript(value);
  if (!script?.sentences || !script.scriptRevision || !value || typeof value !== 'object' ||
    !('cached' in value) || typeof value.cached !== 'boolean') return null;
  return { ...script, sentences: script.sentences, scriptRevision: script.scriptRevision, cached: value.cached };
}

export function parseEditPageSpeechScriptRequest(value: unknown, editing: boolean): EditPageSpeechScriptRequest | null {
  const page = parsePageSpeechRequest(value);
  if (!page || !value || typeof value !== 'object' || !('scriptRevision' in value) ||
    typeof value.scriptRevision !== 'string' || !/^[a-f0-9-]{36}$/.test(value.scriptRevision)) return null;
  const { text, lines, clearAudioId } = value as Record<string, unknown>;
  const fields = [text, lines, clearAudioId].filter((field) => field !== undefined).length;
  if (fields !== Number(editing)) return null;
  const input = { ...page, scriptRevision: value.scriptRevision };
  if (!editing) return input;
  if (isLineId(clearAudioId)) return { ...input, clearAudioId };
  if (typeof text === 'string' && text.trim() && text.length <= PAGE_SPEECH_SOURCE_LIMIT && !text.includes('\0')) return { ...input, text };
  if (!Array.isArray(lines) || lines.length > PAGE_SPEECH_LIMIT || !lines.every((line) => line &&
    typeof line === 'object' && (line.id === undefined || isLineId(line.id)))) return null;
  const sentences = parsePageSpeechSentences(lines.map((line) => line.text));
  const ids = lines.flatMap((line) => line.id === undefined ? [] : [line.id]);
  if (!sentences || new Set(ids).size !== ids.length) return null;
  return { ...input, lines: lines.map(({ id, text }) => ({ id, text })) };
}

export const PAGE_SPEECH_ERRORS = ['invalid', 'changed', 'no_text', 'too_long', 'llm_missing', 'tts_missing', 'llm_access_denied', 'llm_unavailable', 'script_unavailable', 'extraction_failed', 'speech_failed'] as const;
export type PageSpeechError = typeof PAGE_SPEECH_ERRORS[number];
export type PageSpeechProgress = { type: 'progress'; index: number; state: 'requested' | 'received' | 'failed' };
export type PageSpeechEvent =
  | { type: 'audio'; data: string }
  | { type: 'script'; script: PageSpeechScript }
  | { type: 'chunk' }
  | PageSpeechProgress
  | { type: 'done' }
  | { type: 'error'; code: PageSpeechError };

export function parsePageSpeechRequest(value: unknown): PageSpeechRequest | null {
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, pageIndex, revision, details, progress, fromLine } = value as Record<string, unknown>;
  if (!isLibraryFolderPath(folder) || typeof filename !== 'string' || filename.length > 500 ||
    /[/\\\0]/.test(filename) || !/\.pdf$/i.test(filename) || typeof pageIndex !== 'number' ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
    (details !== undefined && details !== true) || (progress !== undefined && (progress !== true || details !== true))) return null;
  const page: PageSpeechRequest = { folder, filename, pageIndex, revision, ...(details === true && { details }), ...(progress === true && { progress }) };
  if ('expectedScriptRevision' in value) {
    if (!details || fromLine !== undefined || !isLineId(value.expectedScriptRevision)) return null;
    page.expectedScriptRevision = value.expectedScriptRevision;
  }
  if (fromLine !== undefined) {
    if (!details || !fromLine || typeof fromLine !== 'object' || !('id' in fromLine) || !isLineId(fromLine.id) ||
      !('scriptRevision' in fromLine) || !isLineId(fromLine.scriptRevision)) return null;
    page.fromLine = { id: fromLine.id, scriptRevision: fromLine.scriptRevision };
  }
  return page;
}

export function parsePageSpeechError(value: unknown): PageSpeechError | undefined {
  if (value && typeof value === 'object' && 'code' in value) {
    return PAGE_SPEECH_ERRORS.find((code) => code === value.code);
  }
}

export function parsePageSpeechEvent(value: unknown, summary = false): PageSpeechEvent | null {
  if (!value || typeof value !== 'object' || !('type' in value)) return null;
  if (value.type === 'audio' && 'data' in value && typeof value.data === 'string' && value.data.length > 0) {
    return { type: 'audio', data: value.data };
  }
  if (value.type === 'done') return { type: 'done' };
  if (value.type === 'chunk') return { type: 'chunk' };
  if (value.type === 'progress' && 'index' in value && typeof value.index === 'number' &&
    Number.isSafeInteger(value.index) && value.index >= 0 && (summary || value.index < PAGE_SPEECH_LIMIT) && 'state' in value &&
    (value.state === 'requested' || value.state === 'received' || value.state === 'failed')) {
    return { type: 'progress', index: value.index, state: value.state };
  }
  if (value.type === 'script' && 'script' in value) {
    const script = parsePageSpeechScript(value.script);
    return script && { type: 'script', script };
  }
  const code = parsePageSpeechError(value);
  return value.type === 'error' && code ? { type: 'error', code } : null;
}
