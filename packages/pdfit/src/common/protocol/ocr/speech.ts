import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_SPEECH_PATH = '/api/ocr/page/speech';
export const PAGE_SPEECH_SCRIPT_PATH = `${PAGE_SPEECH_PATH}/script`;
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
};

export type PageSpeechScript = { sentences: string[]; cached: boolean };

export function parsePageSpeechSentences(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > PAGE_SPEECH_LIMIT || !value.every((sentence) =>
    typeof sentence === 'string' && sentence.trim() && !/[\r\n\0]/.test(sentence))) return null;
  return Array.from(value.join(' ')).length <= PAGE_SPEECH_LIMIT ? value : null;
}

export function parsePageSpeechScript(value: unknown): PageSpeechScript | null {
  if (!value || typeof value !== 'object' || !('sentences' in value) || !('cached' in value) || typeof value.cached !== 'boolean') return null;
  const sentences = parsePageSpeechSentences(value.sentences);
  return sentences && { sentences, cached: value.cached };
}

export const PAGE_SPEECH_ERRORS = ['invalid', 'changed', 'no_text', 'too_long', 'llm_missing', 'tts_missing', 'extraction_failed', 'speech_failed'] as const;
export type PageSpeechError = typeof PAGE_SPEECH_ERRORS[number];
export type PageSpeechEvent =
  | { type: 'audio'; data: string }
  | { type: 'script'; script: PageSpeechScript }
  | { type: 'chunk' }
  | { type: 'done' }
  | { type: 'error'; code: PageSpeechError };

export function parsePageSpeechRequest(value: unknown): PageSpeechRequest | null {
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, pageIndex, revision, details } = value as Record<string, unknown>;
  if (!isLibraryFolderPath(folder) || typeof filename !== 'string' || filename.length > 500 ||
    /[/\\\0]/.test(filename) || !/\.pdf$/i.test(filename) || typeof pageIndex !== 'number' ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
    (details !== undefined && details !== true)) return null;
  return { folder, filename, pageIndex, revision, ...(details === true && { details }) };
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
  if (value.type === 'script' && 'script' in value) {
    const script = parsePageSpeechScript(value.script);
    return script && { type: 'script', script };
  }
  const code = parsePageSpeechError(value);
  return value.type === 'error' && code ? { type: 'error', code } : null;
}
