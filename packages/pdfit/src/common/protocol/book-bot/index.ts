import { parseCommentBook, type CommentBook } from '../book-comments/index.js';
import { isLibraryFolderPath } from '../library-folder/index.js';

/** Mount path of the reading companion API. The name is kept for existing clients. */
export const BOOK_BOT_PATH = '/api/book-bot';
export const BOOK_BOT_MIN_CONTEXT_TOKENS = 16_384;
export const BOOK_BOT_MAX_CONTEXT_TOKENS = 2_097_152;

export type BookBotBook = CommentBook;

export function parseBookBotBook(value: unknown): BookBotBook | null {
  const book = parseCommentBook(value);
  return book && book.folder.length <= 1024 && book.filename.length <= 1024 &&
    isLibraryFolderPath(book.folder) && !/[/\\]/.test(book.filename) && /\.pdf$/i.test(book.filename) ? book : null;
}

export function isBookBotContextTokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= BOOK_BOT_MIN_CONTEXT_TOKENS && value <= BOOK_BOT_MAX_CONTEXT_TOKENS;
}
