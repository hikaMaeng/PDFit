import { createBrowserUuid } from './browserUuid.js';
import { parseCommentBook } from '../common/protocol/book-comments/index.js';
import { publishBookContentChange, type BookContentChangeKind } from './model/bookContentEvents.js';
import { applyLocalCover } from './api/covers.js';

export interface AssistantContext {
  tabId: string;
  surface: 'viewer' | 'library';
  book?: { folder: string; filename: string; driveFileId?: string };
  page?: number;
  pageCount?: number;
  revision?: string;
  selection?: string;
  viewer?: Record<string, unknown>;
  outline?: unknown;
  location?: string;
}

export interface AssistantHost {
  snapshot(): AssistantContext | Promise<AssistantContext>;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
}

export type AssistantSurface = AssistantContext['surface'];
export type AssistantPanelRegistrar = (panel: string, open: (args: Record<string, unknown>) => boolean | Promise<boolean>) => () => void;

let documentTabId: string | undefined;
export function assistantTabId() {
  return documentTabId ??= createBrowserUuid();
}

const contentKinds = new Set<string>(['outline', 'index', 'comments', 'page-ocr', 'clip-ocr', 'clip-memo', 'annotation']);
export function invalidateAssistantContent(args: Record<string, unknown>) {
  const book = parseCommentBook(args.book);
  if (!book || typeof args.kind !== 'string' || !contentKinds.has(args.kind)) throw new Error('Invalid content change.');
  publishBookContentChange(book, args.kind as BookContentChangeKind);
  return { updated: true };
}

export async function uploadAssistantCover(args: Record<string, unknown>) {
  const { folder, filename, driveFileId, imageBase64, mimeType, title } = args;
  if (typeof folder !== 'string' || typeof filename !== 'string' || driveFileId || typeof imageBase64 !== 'string' ||
    typeof mimeType !== 'string' || !/^image\/(png|jpeg|webp)$/.test(mimeType)) throw new Error('A local book and reader image are required.');
  const file = new File([Uint8Array.from(atob(imageBase64), char => char.charCodeAt(0))], 'cover-image', { type: mimeType });
  const version = await applyLocalCover(folder, filename, file, 'upload', typeof title === 'string' ? title : filename);
  window.dispatchEvent(new Event('folders-changed'));
  return { saved: true, version };
}
