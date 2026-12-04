import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_SPEECH_PATH = '/api/ocr/page/speech';
export const PAGE_SPEECH_SCRIPT_PATH = `${PAGE_SPEECH_PATH}/script`;
export const PAGE_SPEECH_SCRIPT_STATUS_PATH = `${PAGE_SPEECH_SCRIPT_PATH}/status`;
export const PAGE_SPEECH_MEDIA_TYPE = 'audio/mpeg';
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
};

export type StoredPageSpeechScript = { sentences: string[] | null; scriptRevision: string | null };
export type PageSpeechScript = { sentences: string[]; scriptRevision: string; cached: boolean };
export type EditPageSpeechScriptRequest = PageSpeechRequest & { scriptRevision: string; text?: string };

export function parsePageSpeechSentences(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > PAGE_SPEECH_LIMIT || !value.every((sentence) =>
    typeof sentence === 'string' && sentence.trim() && !/[\r\n\0]/.test(sentence))) return null;
  return Array.from(value.join(' ')).length <= PAGE_SPEECH_LIMIT ? value : null;
}

export function parseStoredPageSpeechScript(value: unknown): StoredPageSpeechScript | null {
  if (!value || typeof value !== 'object' || !('sentences' in value) || !('scriptRevision' in value)) return null;
  const { sentences, scriptRevision } = value;
  if (sentences === null && scriptRevision === null) return { sentences, scriptRevision };
  if (typeof scriptRevision !== 'string' || !/^[a-f0-9-]{36}$/.test(scriptRevision)) return null;
  if (sentences === null) return { sentences, scriptRevision };
  const lines = parsePageSpeechSentences(sentences);
  return lines && { sentences: lines, scriptRevision };
}

export function parsePageSpeechScript(value: unknown): PageSpeechScript | null {
  const script = parseStoredPageSpeechScript(value);
  if (!script?.sentences || !script.scriptRevision || !value || typeof value !== 'object' ||
    !('cached' in value) || typeof value.cached !== 'boolean') return null;
  return { sentences: script.sentences, scriptRevision: script.scriptRevision, cached: value.cached };
}

export function parseEditPageSpeechScriptRequest(value: unknown, editing: boolean): EditPageSpeechScriptRequest | null {
  const page = parsePageSpeechRequest(value);
  if (!page || !value || typeof value !== 'object' || !('scriptRevision' in value) ||
    typeof value.scriptRevision !== 'string' || !/^[a-f0-9-]{36}$/.test(value.scriptRevision)) return null;
  const text = 'text' in value ? value.text : undefined;
  if (editing ? typeof text !== 'string' || !text.trim() || text.length > PAGE_SPEECH_SOURCE_LIMIT || text.includes('\0') : text !== undefined) return null;
  return { ...page, scriptRevision: value.scriptRevision, ...(typeof text === 'string' && { text }) };
}

export const PAGE_SPEECH_ERRORS = ['invalid', 'changed', 'no_text', 'too_long', 'llm_missing', 'tts_missing', 'extraction_failed', 'speech_failed'] as const;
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
  const { folder, filename, pageIndex, revision, details, progress } = value as Record<string, unknown>;
  if (!isLibraryFolderPath(folder) || typeof filename !== 'string' || filename.length > 500 ||
    /[/\\\0]/.test(filename) || !/\.pdf$/i.test(filename) || typeof pageIndex !== 'number' ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
    (details !== undefined && details !== true) || (progress !== undefined && (progress !== true || details !== true))) return null;
  return { folder, filename, pageIndex, revision, ...(details === true && { details }), ...(progress === true && { progress }) };
}

export function parsePageSpeechError(value: unknown): PageSpeechError | undefined {
  if (value && typeof value === 'object' && 'code' in value) {
    return PAGE_SPEECH_ERRORS.find((code) => code === value.code);
  }
}

export function parsePageSpeechEvent(value: unknown): PageSpeechEvent | null {
  if (!value || typeof value !== 'object' || !('type' in value)) return null;
  if (value.type === 'audio' && 'data' in value && typeof value.data === 'string' && value.data.length > 0) {
    return { type: 'audio', data: value.data };
  }
  if (value.type === 'done') return { type: 'done' };
  if (value.type === 'chunk') return { type: 'chunk' };
  if (value.type === 'progress' && 'index' in value && typeof value.index === 'number' &&
    Number.isSafeInteger(value.index) && value.index >= 0 && value.index < PAGE_SPEECH_LIMIT && 'state' in value &&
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
