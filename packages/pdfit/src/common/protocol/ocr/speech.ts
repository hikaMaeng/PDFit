import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_SPEECH_PATH = '/api/ocr/page/speech';
export const PAGE_SPEECH_MEDIA_TYPE = 'audio/mpeg';
export const PAGE_SPEECH_MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const PAGE_SPEECH_LIMIT = 4096;
export const PAGE_SPEECH_SOURCE_LIMIT = 12_000;

export type PageSpeechRequest = {
  folder: string;
  filename: string;
  pageIndex: number;
  revision: string;
};

export const PAGE_SPEECH_ERRORS = ['invalid', 'changed', 'no_text', 'too_long', 'llm_missing', 'tts_missing', 'extraction_failed', 'speech_failed'] as const;
export type PageSpeechError = typeof PAGE_SPEECH_ERRORS[number];
export type PageSpeechEvent =
  | { type: 'audio'; data: string }
  | { type: 'done' }
  | { type: 'error'; code: PageSpeechError };

export function parsePageSpeechRequest(value: unknown): PageSpeechRequest | null {
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, pageIndex, revision } = value as Record<string, unknown>;
  if (!isLibraryFolderPath(folder) || typeof filename !== 'string' || filename.length > 500 ||
    /[/\\\0]/.test(filename) || !/\.pdf$/i.test(filename) || typeof pageIndex !== 'number' ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) return null;
  return { folder, filename, pageIndex, revision };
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
  const code = parsePageSpeechError(value);
  return value.type === 'error' && code ? { type: 'error', code } : null;
}
