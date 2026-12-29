import { FREE_DRIVE_PATH } from '../free-drive/index.js';

export const LIBRARY_COMMENTS_PATH = '/api/library-comments';
export const LIBRARY_BOARD: CommentBook = { folder: '', filename: '', library: true };
// The browser's Drive cookie is scoped to /api/drive. This list also includes local posts.
export const PUBLISHED_COMMENTS_PATH = FREE_DRIVE_PATH + '/published-comments';
export const PUBLISHED_PAGE_SIZE = 10;
export type PublicationOrder = 'latest' | 'oldest';
export interface PublishedComment {
  postId: string;
  book: CommentBook | null;
  title: string;
  visibility: 'private' | 'public';
  replies: number;
  views: number;
  publishedAt: string | null;
  createdAt: string;
}
export interface PublishedPage { items: PublishedComment[]; total: number; page: number }

export interface CommentBook {
  library?: boolean;
  folder: string;
  filename: string;
  driveFileId?: string;
  freeDrive?: boolean;
}

export interface CommentDiscussionSummary {
  visibility: 'off' | 'private' | 'public';
  count: number;
}

export interface BookComment {
  discussion?: CommentDiscussionSummary;
  referenceBook?: CommentBook;
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  images?: BookCommentImage[];
  referencePages?: number[];
  quiz?: BookCommentQuiz;
  /** Set when the comment was created from a viewer robot message. */
  source?: 'robo';
}

/** The comment body is the question. */
export interface BookCommentQuiz {
  choices: string[];
  correct: number;
  explanation?: string;
  /** One note per choice; an empty string falls back to the explanation. */
  feedback?: string[];
}

export const BOOK_COMMENT_QUIZ_MIN_CHOICES = 2;
export const BOOK_COMMENT_QUIZ_MAX_CHOICES = 6;
export const BOOK_COMMENT_QUIZ_CHOICE_LIMIT = 200;
export const BOOK_COMMENT_QUIZ_NOTE_LIMIT = 1_000;

export function parseBookCommentQuiz(value: unknown): BookCommentQuiz | null {
  if (!value || typeof value !== 'object') return null;
  const { choices, correct, explanation, feedback } = value as Record<string, unknown>;
  const note = (text: unknown): text is string => typeof text === 'string' &&
    text.length <= BOOK_COMMENT_QUIZ_NOTE_LIMIT && !text.includes('\0');
  if (!Array.isArray(choices) || choices.length < BOOK_COMMENT_QUIZ_MIN_CHOICES || choices.length > BOOK_COMMENT_QUIZ_MAX_CHOICES ||
    !choices.every((choice) => typeof choice === 'string' && choice.trim() &&
      choice.length <= BOOK_COMMENT_QUIZ_CHOICE_LIMIT && !choice.includes('\0')) ||
    typeof correct !== 'number' || !Number.isInteger(correct) || correct < 0 || correct >= choices.length ||
    (explanation !== undefined && !note(explanation)) ||
    (feedback !== undefined && (!Array.isArray(feedback) || feedback.length !== choices.length || !feedback.every(note)))) return null;
  const quiz: BookCommentQuiz = { choices: (choices as string[]).map((choice) => choice.trim()), correct };
  if (new Set(quiz.choices).size !== quiz.choices.length) return null;
  if (typeof explanation === 'string' && explanation.trim()) quiz.explanation = explanation.trim();
  const notes = (feedback as string[] | undefined)?.map((text) => text.trim());
  if (notes?.some(Boolean)) quiz.feedback = notes;
  return quiz;
}

export interface BookCommentImage {
  id: string;
  name: string;
}

export const BOOK_COMMENT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type BookCommentImageType = typeof BOOK_COMMENT_IMAGE_TYPES[number];
export const BOOK_COMMENT_IMAGE_LIMIT = 4;
export const BOOK_COMMENT_IMAGE_BYTES = 3 * 1024 * 1024;
export const BOOK_COMMENT_IMAGE_NAME_LIMIT = 200;
export const BOOK_COMMENT_IMAGE_PATH = '/image';

export type BookCommentImageContent = { mimeType: BookCommentImageType; data: Uint8Array };
export type WriteBookCommentImage = { id: string } | (BookCommentImage & BookCommentImageContent);

export interface BookCommentPage {
  comments: BookComment[];
  page: number;
  total: number;
}

export const BOOK_COMMENTS_PATH = '/api/book-comments';
export function bookCommentsPath(freeDrive?: boolean): string {
  return freeDrive ? FREE_DRIVE_PATH + '/book-comments' : BOOK_COMMENTS_PATH;
}
export const BOOK_COMMENT_COUNTS_PATH = '/counts';
export const BOOK_COMMENT_PAGES_PATH = '/pages';
export const BOOK_COMMENT_COUNTS_LIMIT = 200;
export const BOOK_COMMENT_LIMIT = 10_000;
export const BOOK_COMMENT_PAGE_SIZE = 5;
export const BOOK_COMMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WriteBookComment {
  referenceBook?: CommentBook | null;
  id: string;
  body: string;
  images?: WriteBookCommentImage[];
  referencePages?: number[];
  /** Omitted keeps the stored quiz on update; null removes it. */
  quiz?: BookCommentQuiz | null;
  /** Create only: the robot message this comment was copied from. */
  roboId?: string;
}

export interface BookCommentStore {
  readBookComment?(book: CommentBook, id: string): Promise<BookComment | null>;
  listBookCommentCounts(books: readonly CommentBook[]): Promise<number[]>;
  listBookCommentPages?(book: CommentBook): Promise<number[]>;
  listBookComments(book: CommentBook, page: number, referencePage?: number): Promise<BookCommentPage>;
  createBookComment(book: CommentBook, input: WriteBookComment): Promise<BookComment | null>;
  updateBookComment(book: CommentBook, input: WriteBookComment, expectedUpdatedAt?: string): Promise<BookComment | null>;
  deleteBookComment(book: CommentBook, id: string, expectedUpdatedAt?: string): Promise<void | boolean>;
  readBookCommentImage(book: CommentBook, id: string, imageId: string): Promise<BookCommentImageContent | null>;
}

function bookQuery(book: CommentBook): URLSearchParams {
  const query = new URLSearchParams({ folder: book.folder, filename: book.filename });
  if (book.driveFileId) query.set('driveFileId', book.driveFileId);
  return query;
}

export function bookCommentUrl(book: CommentBook): string {
  if (book.library) return LIBRARY_COMMENTS_PATH + '?board=library';
  return `${bookCommentsPath(book.freeDrive)}?${bookQuery(book)}`;
}

export function bookCommentPagesUrl(book: CommentBook): string {
  return `${bookCommentsPath(book.freeDrive)}${BOOK_COMMENT_PAGES_PATH}?${bookQuery(book)}`;
}

export function bookCommentImageUrl(book: CommentBook, id: string, imageId: string): string {
  const query = bookQuery(book);
  query.set('id', id);
  query.set('imageId', imageId);
  if (book.library) return `${LIBRARY_COMMENTS_PATH}${BOOK_COMMENT_IMAGE_PATH}?${query}`;
  return `${bookCommentsPath(book.freeDrive)}${BOOK_COMMENT_IMAGE_PATH}?${query}`;
}

export function isBookCommentImageType(value: unknown): value is BookCommentImageType {
  return BOOK_COMMENT_IMAGE_TYPES.some((type) => type === value);
}

export function parseBookCommentImage(value: unknown): BookCommentImage | null {
  if (!value || typeof value !== 'object' || !('id' in value) || !('name' in value) ||
    typeof value.id !== 'string' || !BOOK_COMMENT_ID.test(value.id) || typeof value.name !== 'string' ||
    !value.name.trim() || value.name.length > BOOK_COMMENT_IMAGE_NAME_LIMIT || value.name.includes('\0')) return null;
  return { id: value.id.toLowerCase(), name: value.name };
}

export function parseCommentBook(value: unknown): CommentBook | null {
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, driveFileId, freeDrive } = value as Partial<CommentBook>;
  if (typeof folder !== 'string' || !folder || folder.includes('\0') ||
    typeof filename !== 'string' || !filename || filename.includes('\0') ||
    (driveFileId !== undefined && (typeof driveFileId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(driveFileId)))) return null;
  return { folder, filename, driveFileId, ...(freeDrive === true ? { freeDrive } : {}) };
}

export function isBookCommentReferencePage(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

export function parseBookCommentReferencePages(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.every(isBookCommentReferencePage)) return null;
  return [...new Set<number>(value)].sort((left, right) => left - right);
}

export function parseBookComment(value: unknown): BookComment | null {
  if (!value || typeof value !== 'object' || !('id' in value) || !('body' in value) ||
    !('createdAt' in value) || !('updatedAt' in value) ||
    typeof value.id !== 'string' || typeof value.body !== 'string' ||
    typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.updatedAt))) return null;
  const comment: BookComment = { id: value.id, body: value.body, createdAt: value.createdAt, updatedAt: value.updatedAt };
  if ('discussion' in value && value.discussion !== undefined) {
    const summary = value.discussion;
    if (!summary || typeof summary !== 'object' || !('visibility' in summary) || !('count' in summary) ||
        (summary.visibility !== 'off' && summary.visibility !== 'public' && summary.visibility !== 'private') ||
        typeof summary.count !== 'number' || !Number.isSafeInteger(summary.count) || summary.count < 0) return null;
    comment.discussion = { visibility: summary.visibility, count: summary.count };
  }
  if ('referenceBook' in value && value.referenceBook) {
    const reference = parseCommentBook(value.referenceBook);
    if (!reference) return null;
    comment.referenceBook = reference;
  }
  if ('referencePages' in value && value.referencePages !== undefined) {
    const pages = parseBookCommentReferencePages(value.referencePages);
    if (!pages) return null;
    comment.referencePages = pages;
  }
  if ('quiz' in value && value.quiz !== undefined) {
    const quiz = parseBookCommentQuiz(value.quiz);
    if (!quiz) return null;
    comment.quiz = quiz;
  }
  if ('source' in value && value.source === 'robo') comment.source = 'robo';
  if (!('images' in value) || value.images === undefined) return comment;
  if (!Array.isArray(value.images) || value.images.length > BOOK_COMMENT_IMAGE_LIMIT) return null;
  const images = value.images.map(parseBookCommentImage);
  return images.every((image) => image !== null) ? { ...comment, images } : null;
}

export function parseBookCommentPage(value: unknown): BookCommentPage | null {
  if (!value || typeof value !== 'object' || !('comments' in value) || !Array.isArray(value.comments) ||
    !('page' in value) || !('total' in value) ||
    typeof value.page !== 'number' || !Number.isSafeInteger(value.page) || value.page < 1 ||
    typeof value.total !== 'number' || !Number.isSafeInteger(value.total) || value.total < 0 ||
    value.page > bookCommentPageCount(value.total)) return null;
  const expectedCount = Math.min(BOOK_COMMENT_PAGE_SIZE, value.total - (value.page - 1) * BOOK_COMMENT_PAGE_SIZE);
  if (value.comments.length !== expectedCount) return null;
  const comments = value.comments.map(parseBookComment);
  if (comments.some((comment) => comment === null)) return null;
  return { comments: comments.filter((comment) => comment !== null), page: value.page, total: value.total };
}

export function bookCommentPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / BOOK_COMMENT_PAGE_SIZE));
}
