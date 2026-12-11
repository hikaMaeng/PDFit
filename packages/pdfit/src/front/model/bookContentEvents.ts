import { parseCommentBook, type CommentBook } from '../../common/protocol/book-comments/index.js';
import { pdfitMetadataScope } from '../cache/metadataCache.js';
import { notifyWindowSyncMessage, publishWindowSyncMessage, subscribeWindowSyncMessage } from './windowSync.js';

const topic = 'book-content.changed';
const kinds = ['outline', 'index', 'comments', 'page-ocr', 'bot-session', 'clip-ocr', 'clip-memo', 'annotation'] as const;
export type BookContentChangeKind = typeof kinds[number];
type Change = { scope: string; book: CommentBook; kind: BookContentChangeKind; origin?: string };

function change(book: CommentBook, kind: BookContentChangeKind, origin?: string): Change {
  return { scope: pdfitMetadataScope(), book, kind, origin };
}

export function sameContentBook(book: CommentBook, target: CommentBook): boolean {
  if (book.freeDrive || target.freeDrive) {
    return book.freeDrive === true && target.freeDrive === true && book.folder === target.folder && book.driveFileId === target.driveFileId;
  }
  return book.driveFileId || target.driveFileId
    ? Boolean(book.driveFileId) && book.driveFileId === target.driveFileId
    : book.folder === target.folder && book.filename === target.filename;
}

export function publishBookContentChange(book: CommentBook, kind: BookContentChangeKind, origin?: string) {
  publishWindowSyncMessage(topic, change(book, kind, origin));
}

/** Forward an update already delivered by the server to this window. */
export function notifyBookContentChange(book: CommentBook, kind: BookContentChangeKind) {
  notifyWindowSyncMessage(topic, change(book, kind));
}

export function subscribeBookContentChanges(book: CommentBook, listener: (kind: BookContentChangeKind) => void, ignoreOrigin?: string) {
  return subscribeWindowSyncMessage<Change>(topic, (payload) => {
    if (payload?.scope !== pdfitMetadataScope() || (ignoreOrigin && payload.origin === ignoreOrigin)
      || !kinds.includes(payload.kind)) return;
    const target = parseCommentBook(payload.book);
    if (target && sameContentBook(book, target)) listener(payload.kind);
  });
}
