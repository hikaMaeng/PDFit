import type { Request, Response } from 'express';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import type { MetadataStore } from '../../shared/index.js';
import type { PageEditCoordinator } from './coordinator.js';
import { PdfPageEditError } from './editPdfPage.js';
import type { PageEditBook } from './journal.js';
import { sanitizeName } from '../services/filesystem.js';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import { LIBRARY_VOLUME_COOLDOWN_MS, LibraryOfflineError } from '../services/libraryVolume.js';

export function sendPageRevisionError(res: Response, error: unknown): boolean {
  if (error instanceof LibraryOfflineError) {
    res.set('Retry-After', error.volumeFailure === 'busy' ? '1' : String(LIBRARY_VOLUME_COOLDOWN_MS / 1000));
    res.status(503).json({ code: error.code, error: error.message });
    return true;
  }
  if (!(error instanceof PdfPageEditError)) return false;
  res.status(error.code === 'conflict' ? 409 : error.code === 'missing' ? 404 : 503).json({ code: error.code });
  return true;
}

function bookFromDocumentId(documentId?: string | null): PageEditBook | null {
  const match = /^\/api\/folders\/([^/]+)\/files\/([^/?]+)$/.exec(documentId ?? '');
  if (!match) return null;
  try {
    const [folder, filename] = match.slice(1).map(decodeURIComponent);
    if (!isLibraryFolderPath(folder) || filename !== sanitizeName(filename) ||
      !/\.pdf$/i.test(filename) || /[\\\0]/.test(folder + filename)) return null;
    return { folder, filename };
  }
  catch { return null; }
}

export function pageRevisionMetadata(store: MetadataStore, edits: PageEditCoordinator, request: Request): MetadataStore {
  const revision = request.get(PDF_PAGE_REVISION_HEADER);
  const write = <T>(book: PageEditBook | null, work: () => Promise<T>) => book ? edits.write(book, revision, work) : work();
  const read = async <T>(book: PageEditBook, work: () => Promise<T>) => {
    await edits.ready(book);
    return work();
  };
  const overrides: Partial<MetadataStore> = {
    createBookmark: (folder, filename, bookmark, id) => write({ folder, filename }, () => store.createBookmark(folder, filename, bookmark, id)),
    async updateBookmark(id, update, expectedUpdatedAt) {
      const apply = () => store.updateBookmark(id, update, expectedUpdatedAt);
      if (!update.capture) return apply();
      const clip = await store.getBookmark?.(id);
      return clip ? write({ folder: clip.folder, filename: clip.filename }, apply) : null;
    },
    createAnnotation: (annotation) => write(bookFromDocumentId(annotation.documentId), () => store.createAnnotation(annotation)),
    listAnnotations: (documentId) => {
      const book = bookFromDocumentId(documentId);
      return book ? read(book, () => store.listAnnotations(documentId)) : store.listAnnotations(documentId);
    },
    async updateAnnotation(id, geometry) {
      return write(bookFromDocumentId(await store.annotationDocumentId?.(id)), () => store.updateAnnotation(id, geometry));
    },
    setProgress: (folder, filename, page, id) => write({ folder, filename }, () => store.setProgress(folder, filename, page, id)),
    getFavoritePages: (folder, filename) => read({ folder, filename }, () => store.getFavoritePages(folder, filename)),
    setFavoritePage: (folder, filename, page, favorite, color) =>
      write({ folder, filename }, () => store.setFavoritePage(folder, filename, page, favorite, color)),
    setViewerState: (folder, filename, state, id) => write({ folder, filename }, () => store.setViewerState(folder, filename, state, id)),
    getProgress: (folder, filename, id) => read({ folder, filename }, () => store.getProgress(folder, filename, id)),
    getViewerState: (folder, filename, id) => read({ folder, filename }, () => store.getViewerState(folder, filename, id)),
    listBookmarks: (folder, filename, id) => read({ folder, filename }, () => store.listBookmarks(folder, filename, id)),
  };
  if (store.getBookOutline) overrides.getBookOutline = (folder, filename, id) => read({ folder, filename }, () => store.getBookOutline!(folder, filename, id));
  if (store.setBookOutline) overrides.setBookOutline = (folder, filename, entries, id, generated) =>
    write({ folder, filename }, () => store.setBookOutline!(folder, filename, entries, id, generated));
  if (store.initializeBookOutline) overrides.initializeBookOutline = (folder, filename, entries, id) =>
    write({ folder, filename }, () => store.initializeBookOutline!(folder, filename, entries, id));
  if (store.compareBookOutline) overrides.compareBookOutline = (folder, filename, expected, entries, id) =>
    write({ folder, filename }, () => store.compareBookOutline!(folder, filename, expected, entries, id));
  const index = store.bookIndex;
  if (index) overrides.bookIndex = {
    read: (book) => read(book, () => index.read(book)),
    write: (book, data) => write(book, () => index.write(book, data)),
  };
  const comments = store.bookComments;
  if (comments) overrides.bookComments = {
    ...comments,
    listBookComments: (book, page, referencePage) => read(book, () => comments.listBookComments(book, page, referencePage)),
    ...(comments.listBookCommentPages && {
      listBookCommentPages: (book) => read(book, () => comments.listBookCommentPages!(book)),
    }),
    createBookComment: (book, input) => write(book, () => comments.createBookComment(book, input)),
    updateBookComment: (book, input, expectedUpdatedAt) => write(book, () => comments.updateBookComment(book, input, expectedUpdatedAt)),
  };
  return new Proxy(store, {
    get(target, key: keyof MetadataStore) {
      if (Object.hasOwn(overrides, key)) return overrides[key];
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
