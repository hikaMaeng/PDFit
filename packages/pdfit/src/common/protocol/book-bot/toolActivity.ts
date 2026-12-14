import { isBookCommentReferencePage } from '../book-comments/index.js';
import { BOOK_BOT_WEB_SEARCH } from './webSearch.js';

export const BOOK_BOT_TOOL_NAMES = [
  'scan_page_ocr', 'read_pdf_page_image', 'import_book_index_from_ocr', 'set_book_index_first_page',
  'search_current_book', 'list_related_books', 'search_library_book', 'search_library_ocr', BOOK_BOT_WEB_SEARCH,
  'get_page_ocr', 'list_book_clips', 'get_book_clip',
  'get_pdf_info', 'lookup_yes24_book', 'get_book_index', 'add_page_comment', 'edit_book_outline', 'edit_book_index', 'edit_page_ocr', 'align_outline_pages_from_ocr',
  'number_outline_titles_from_ocr', 'regenerate_book_outline', 'build_book_outline_from_text', 'delete_book_outline',
  'pdf_page', 'book_clip', 'book_comment', 'page_translation',
  'book_annotation', 'book_details', 'viewer', 'pdf_document', 'book_index',
] as const;
export const BOOK_BOT_TOOL_LIMIT = 6;
export type BookBotToolName = typeof BOOK_BOT_TOOL_NAMES[number] | 'unknown' | `mcp_${string}`;
export type BookBotToolOutcome = 'done' | 'empty' | 'prepared' | 'failed' | 'limited';
export type BookBotToolActivity = { step: number; name: BookBotToolName; page?: number } & (
  { status: 'running' } | { status: BookBotToolOutcome; resultCount?: number }
);

export function bookBotToolName(name: string): BookBotToolName {
  if (/^mcp_[\w-]{1,47}_[a-f0-9]{12}$/.test(name)) return name as `mcp_${string}`;
  return BOOK_BOT_TOOL_NAMES.find((known) => known === name) ?? 'unknown';
}

export function parseBookBotToolActivity(value: unknown): BookBotToolActivity | null {
  if (!value || typeof value !== 'object') return null;
  const { step, name, status, page, resultCount } = value as Record<string, unknown>;
  if (typeof step !== 'number' || !Number.isInteger(step) || step < 1 || step > BOOK_BOT_TOOL_LIMIT ||
    typeof name !== 'string' || (name !== 'unknown' && bookBotToolName(name) === 'unknown') ||
    (page !== undefined && !isBookCommentReferencePage(page))) return null;
  const base = { step, name: bookBotToolName(name), ...(page !== undefined && { page }) };
  if (status === 'running') return { ...base, status };
  if (status !== 'done' && status !== 'empty' && status !== 'prepared' && status !== 'failed' && status !== 'limited') return null;
  if (resultCount !== undefined && (typeof resultCount !== 'number' || !Number.isSafeInteger(resultCount) || resultCount < 0)) return null;
  return { ...base, status, ...(resultCount !== undefined && { resultCount }) };
}
