import { parseCommentBook } from '../book-comments/index.js';
import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_TRANSLATION_PATH = '/api/page-translation';
export const PAGE_TRANSLATION_LANGUAGES_PATH = '/languages';
export const PAGE_TRANSLATION_CHANGE_EVENT = 'page-translation.changed';
export const PAGE_TRANSLATION_ORIGIN_HEADER = 'X-Pdfit-Translation-Origin';
export const TRANSLATION_LANGUAGE_NAMES = {
  en: 'English', ko: 'Korean', zh: 'Chinese (Simplified)', es: 'Spanish', hi: 'Hindi', ar: 'Arabic',
  fr: 'French', pt: 'Portuguese', ru: 'Russian', ms: 'Malay', bn: 'Bengali', ja: 'Japanese', de: 'German',
} as const;
export type TranslationLanguage = keyof typeof TRANSLATION_LANGUAGE_NAMES;
export type TranslationLanguages = { source: TranslationLanguage; target: TranslationLanguage };
export const DEFAULT_TRANSLATION_LANGUAGES: TranslationLanguages = { source: 'en', target: 'ko' };
export const TRANSLATION_TEXT_LIMIT = 32_000;
export const TRANSLATION_RESULT_LIMIT = 1_000_000;

export type TranslationBook = { folder: string; filename: string };
export type TranslationPage = TranslationBook & { page: number };
export type TranslationChange =
  | (TranslationBook & { kind: 'languages'; origin?: string })
  | (TranslationPage & { kind: 'result'; origin?: string; revision?: string });
export type TranslationInput = { mode: 'ocr' } | { mode: 'manual'; text: string };
export type TranslationRequest = TranslationPage & { languages: TranslationLanguages; input: TranslationInput };
export type TranslationLanguageChange = { field: keyof TranslationLanguages; language: TranslationLanguage };
export type SavedTranslation = { languages: TranslationLanguages; input: TranslationInput | null; markdown: string };
export type TranslationResultEdit = { markdown: string; previousMarkdown: string | null };
export type TranslationPageResponse = { languages: TranslationLanguages; translation: SavedTranslation | null };
export type TranslationError = 'ocr_required' | 'model_missing' | 'input_too_long' | 'busy' | 'page_changed' | 'failed';
export type TranslationEvent =
  | { type: 'progress'; phase: 'queued' | 'running' }
  | { type: 'delta'; text: string }
  | { type: 'saved'; translation: SavedTranslation }
  | { type: 'error'; error: TranslationError };

export function isTranslationLanguage(value: unknown): value is TranslationLanguage {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TRANSLATION_LANGUAGE_NAMES, value);
}

export function parseTranslationBook(value: unknown): TranslationBook | null {
  const book = parseCommentBook(value);
  return book && !book.driveFileId && book.folder.length <= 1024 && book.filename.length <= 1024 &&
    isLibraryFolderPath(book.folder) && !/[/\\]/.test(book.filename) && /\.pdf$/i.test(book.filename)
    ? { folder: book.folder, filename: book.filename } : null;
}

export function parseTranslationPage(value: unknown): TranslationPage | null {
  const book = parseTranslationBook(value);
  if (!book) return null;
  const raw = (value as { page?: unknown }).page;
  const page = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  return typeof page === 'number' && Number.isInteger(page) && page >= 1 && page <= 2_147_483_647
    ? { ...book, page } : null;
}

export function parseTranslationOrigin(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : undefined;
}

export function parseTranslationChange(value: unknown): TranslationChange | null {
  const book = parseTranslationBook(value);
  if (!book) return null;
  const { kind, origin: rawOrigin, revision } = value as Record<string, unknown>;
  const origin = parseTranslationOrigin(rawOrigin);
  if (kind === 'languages') return { ...book, kind, origin };
  if (kind !== 'result' || (revision !== undefined && (typeof revision !== 'string' || revision.length > 128))) return null;
  const page = parseTranslationPage(value);
  return page ? { ...page, kind, origin, revision } : null;
}

export function parseTranslationLanguages(value: unknown): TranslationLanguages | null {
  if (!value || typeof value !== 'object') return null;
  const { source, target } = value as Record<string, unknown>;
  return isTranslationLanguage(source) && isTranslationLanguage(target) ? { source, target } : null;
}

export function parseTranslationLanguageChange(value: unknown): TranslationLanguageChange | null {
  if (!value || typeof value !== 'object') return null;
  const { field, language } = value as Record<string, unknown>;
  return (field === 'source' || field === 'target') && isTranslationLanguage(language) ? { field, language } : null;
}

function parseTranslationInput(value: unknown): TranslationInput | null {
  if (!value || typeof value !== 'object') return null;
  const { mode, text } = value as Record<string, unknown>;
  if (mode === 'ocr') return { mode };
  return mode === 'manual' && typeof text === 'string' && text.length <= TRANSLATION_TEXT_LIMIT &&
    !text.includes('\0') && text.trim() ? { mode, text } : null;
}

export function parseTranslationRequest(value: unknown): TranslationRequest | null {
  const page = parseTranslationPage(value);
  if (!page) return null;
  const { languages, input } = value as Record<string, unknown>;
  const pair = parseTranslationLanguages(languages);
  const source = parseTranslationInput(input);
  return pair && source ? { ...page, languages: pair, input: source } : null;
}

export function isEditableTranslationMarkdown(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TRANSLATION_RESULT_LIMIT && !value.includes('\0') && Boolean(value.trim());
}

export function parseTranslationResultEdit(value: unknown): TranslationResultEdit | null {
  if (!value || typeof value !== 'object') return null;
  const { markdown, previousMarkdown } = value as Record<string, unknown>;
  return isEditableTranslationMarkdown(markdown) && (previousMarkdown === null || typeof previousMarkdown === 'string')
    ? { markdown, previousMarkdown } : null;
}

export function parseSavedTranslation(value: unknown): SavedTranslation | null {
  if (!value || typeof value !== 'object') return null;
  const { languages, input, markdown } = value as Record<string, unknown>;
  const pair = parseTranslationLanguages(languages);
  const source = parseTranslationInput(input);
  return pair && (input === null || source) && typeof markdown === 'string' && markdown.trim()
    ? { languages: pair, input: source, markdown } : null;
}

export function parseTranslationPageResponse(value: unknown): TranslationPageResponse | null {
  if (!value || typeof value !== 'object') return null;
  const { languages, translation } = value as Record<string, unknown>;
  const pair = parseTranslationLanguages(languages);
  const result = parseSavedTranslation(translation);
  return pair && (translation === null || result) ? { languages: pair, translation: result } : null;
}

export function parseTranslationEvent(value: unknown): TranslationEvent | null {
  if (!value || typeof value !== 'object') return null;
  const { type, text, phase, translation, error } = value as Record<string, unknown>;
  if (type === 'progress' && (phase === 'queued' || phase === 'running')) return { type, phase };
  if (type === 'delta' && typeof text === 'string') return { type, text };
  if (type === 'saved') {
    const result = parseSavedTranslation(translation);
    return result ? { type, translation: result } : null;
  }
  if (type === 'error' && (error === 'ocr_required' || error === 'model_missing' || error === 'input_too_long' ||
    error === 'busy' || error === 'page_changed' || error === 'failed')) return { type, error };
  return null;
}
