import { isLibraryFolderPath } from '../library-folder/index.js';

export const PAGE_OCR_PATH = '/page';
export const PAGE_OCR_TEXT_LAYER_PATH = '/page/text-layer';
export const PAGE_OCR_WRITE_ROUTE = { path: PAGE_OCR_PATH, method: 'put' } as const;

const PAGE_OCR_SOURCES = ['text-layer', 'vision', 'ocr-search-index', 'blank', 'none'] as const;
export type OcrSource = Exclude<typeof PAGE_OCR_SOURCES[number], 'none'>;

export interface PageOcrResult {
  text: string;
  /** 'blank' is a saved page with no OCR text. 'none' is an unavailable scan. */
  source: OcrSource | 'none';
  cached: boolean;
  pageIndex: number;
  pageCount: number | null;
  durationMs: number;
  edited?: true;
  revision?: string;
}

export type PageOcrWriteRequest = { folder: string; filename: string; pageIndex: number } & (
  | { revision: string; text: string; source?: never }
  | { revision: string | null; source: 'blank'; text?: never }
);

function isOcrRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function parseOcrPage(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, pageIndex } = value as Record<string, unknown>;
  if (!isLibraryFolderPath(folder) || typeof filename !== 'string' || filename.length > 500 ||
    /[/\\\0]/.test(filename) || !/\.pdf$/i.test(filename) || typeof pageIndex !== 'number' ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0) return null;
  return { folder, filename, pageIndex };
}

export function parsePageOcrWriteRequest(value: unknown): PageOcrWriteRequest | null {
  const page = parseOcrPage(value);
  if (!page) return null;
  const { revision, source, text } = value as Record<string, unknown>;
  if (source === 'blank' && text === undefined && (revision === null || isOcrRevision(revision))) {
    return { ...page, revision, source };
  }
  if (source === undefined && isOcrRevision(revision) && typeof text === 'string' &&
    text.length <= 1_000_000 && !text.includes('\0')) return { ...page, revision, text };
  return null;
}

export function parsePageOcrResult(value: unknown): PageOcrResult | null {
  if (!value || typeof value !== 'object') return null;
  const { text, source, cached, pageIndex, pageCount, durationMs, edited, revision } = value as Record<string, unknown>;
  const resultSource = PAGE_OCR_SOURCES.find((item) => item === source);
  if (!resultSource || typeof text !== 'string' || typeof cached !== 'boolean' ||
    ((resultSource === 'blank' || resultSource === 'none') && text !== '') ||
    typeof pageIndex !== 'number' || !Number.isSafeInteger(pageIndex) || pageIndex < 0 ||
    (pageCount !== null && (typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount) || pageCount < 1)) ||
    typeof durationMs !== 'number' || !Number.isFinite(durationMs) ||
    (edited !== undefined && edited !== true) || (revision !== undefined && !isOcrRevision(revision))) return null;
  return { text, source: resultSource, cached, pageIndex, pageCount, durationMs, edited, revision };
}
