import type { FavoriteColor, FavoritePagesState } from '../common/protocol/favoritePages.js';
import type { Sticker, StickerCount, StickerPages } from '../common/protocol/stickers/index.js';
export interface ViewerStateRecord {
  page: number;
  scale: number;
  fitMode: string;
  viewMode: string;
  inverted: boolean;
  scrollTop: number;
  roboMinimized?: boolean;
  showIndicators?: boolean;
}

export { distinctTagColor, withDistinctTagColors } from './tagColor.js';
export { compareUnicode } from './unicodeOrder.js';
export { BOOKSTORE_TAG_GROUPS, BOOKSTORE_TAG_TAXONOMY, DOCUMENT_TAG_TAXONOMY, bookstoreTagGroupFor, documentTagFromTitle } from './tagTaxonomy.js';
export type { BookstoreTagGroupId } from './tagTaxonomy.js';
import type { TagDetailsPatch, TagDetailsUpdateResult, TagIconName } from './tagDetails.js';
import type { BookSearchScope, ContentSearchResult, ContentSearchScope, SearchBook } from '../common/protocol/search/index.js';
import type { EditTagFolderRequest, MoveTagFolderRequest, TagFolder } from '../common/protocol/tagFolders/index.js';
import type { SavedTranslation, TranslationBook, TranslationLanguageChange, TranslationLanguages, TranslationPage, TranslationPageResponse } from '../common/protocol/page-translation/index.js';
import type { BookstoreBook, BookstoreLinksResponse, BookstoreMatches } from '../common/protocol/bookstore-links/index.js';
import type { FreeDriveBookReference } from '../common/protocol/free-drive/index.js';

export type { BookmarkRecord, BookmarkRect, CreateBookmarkRequest, UpdateBookmarkRequest } from '../common/protocol/bookmarks/index.js';
export type { Annotation, CreateAnnotationRequest, UpdateAnnotationRequest } from '../common/protocol/annotations/index.js';
export type { BookOutlineEntry, BookOutlinePayload } from '../common/protocol/outlines/index.js';
export type { BookComment, BookCommentImage, BookCommentStore, WriteBookCommentImage } from '../common/protocol/book-comments/index.js';
export { BOOK_COMMENT_IMAGE_BYTES, BOOK_COMMENT_PAGE_SIZE, bookCommentPageCount, isBookCommentImageType,
  parseBookCommentImage, parseBookCommentReferencePages } from '../common/protocol/book-comments/index.js';

export interface TagSummary {
  name: string;
  bookCount: number;
  color: string;
  /** Stable edit handle, present only in stores that support tag editing. */
  id?: string;
  icon?: TagIconName;
}

export interface RegistrationScan {
  id: string;
  folder: string;
  filename: string;
  stamp: string;
  nextPage: number;
}

export interface RegistrationScanStore {
  next(): Promise<RegistrationScan | undefined>;
  claim(scan: RegistrationScan, page: number, token?: string): Promise<boolean>;
  defer?(scan: RegistrationScan, reason: string): Promise<void>;
  finish(scan: RegistrationScan): Promise<void>;
}

export interface BookRecord extends Partial<import('../common/protocol/bookmarks/index.js').BookClipCount> {
  folder: string;
  filename: string;
  size: number;
  modified_at: string;
  freeDrive?: FreeDriveBookReference;
}

/** 인덱스 페이지가 책을 식별하고 열기 위해 필요한 최소 정보. */
export interface TagIndexBook {
  folder: string;
  filename: string;
  driveFileId?: string;
  freeDrive?: FreeDriveBookReference;
}

/** 태그 하나와 그 태그가 붙은 모든 책. 인덱스 페이지의 카드 한 장에 해당한다. */
export interface TagIndexEntry {
  name: string;
  color: string;
  icon?: TagIconName;
  books: TagIndexBook[];
}

export interface TaggedBookRecord extends BookRecord {
  tags: string[];
}

export interface RecentBookRecord extends TaggedBookRecord {
  registeredAt: string;
}

/** `books` 테이블 제목 검색 결과. `total`은 `limit`과 무관한 전체 일치 수다. */
export interface BookTitleSearchResult {
  total: number;
  books: TaggedBookRecord[];
}

export interface PageTranslationStore {
  get(page: TranslationPage): Promise<TranslationPageResponse | null>;
  setLanguage(book: TranslationBook, change: TranslationLanguageChange): Promise<TranslationLanguages | null>;
  setLanguages?(book: TranslationBook, languages: TranslationLanguages, previous?: TranslationLanguages): Promise<TranslationLanguages | null>;
  save(page: TranslationPage, translation: SavedTranslation, expected: SavedTranslation | null, ocrRevision?: string): Promise<boolean>;
}

export interface BookTagChange {
  expected?: readonly string[];
  addedTags: readonly string[];
  removedTags: readonly string[];
}

export interface MetadataStore {
  bookstoreLinks?: BookstoreLinkStore;
  pageEditJournal?: import('../server/pdf-page-edit/journal.js').PageEditJournal;
  bookComments?: import('../common/protocol/book-comments/index.js').BookCommentStore;
  pageTranslation?: PageTranslationStore;
  relocateBook?(fromFolder: string, filename: string, toFolder: string, file: import('../common/protocol/file-rename/index.js').RenamedPdf): Promise<import('../common/protocol/file-rename/index.js').RenamedPdf>;
  relocateFolder?(fromFolder: string, toFolder: string): Promise<void>;
  /**
   * 책 제목(파일명에서 `.pdf`를 뺀 값)에 `query`가 부분 문자열로 들어 있는 책을 DB 기준으로 찾는다.
   * 대소문자와 유니코드 정규화(NFC/NFD) 차이는 무시한다. 구현하지 않는 저장소는 라우트가 501로 답한다.
   */
  searchBooksByTitle?(query: string, limit?: number): Promise<BookTitleSearchResult>;
  searchContent?(scope: ContentSearchScope, query: string, limit?: number): Promise<ContentSearchResult>;
  searchBookContent?(book: SearchBook, scope: BookSearchScope, query: string, limit?: number): Promise<ContentSearchResult>;
  savePageOcrText?(folder: string, filename: string, sourceStamp: string, pageIndex: number, text: string): Promise<void>;
  readPageOcrText?(folder: string, filename: string, sourceStamp: string, pageIndex: number): Promise<string | null>;
  removePageOcrText?(folder: string, filename: string, sourceStamp: string, pageIndex: number): Promise<void>;
  listPageOcrIndexes?(folder: string, filename: string, sourceStamp: string, pageIndex?: number): Promise<number[]>;
  listTrackedBooks(): Promise<Array<{ folder: string; filename: string }>>;
  getProgress(folder: string, filename: string, driveFileId?: string): Promise<number | null>;
  setProgress(folder: string, filename: string, page: number, driveFileId?: string): Promise<void>;
  listTags(): Promise<string[]>;
  listTagSummaries(): Promise<TagSummary[]>;
  listBooksByTag(tag: string): Promise<TaggedBookRecord[]>;
  /** 모든 태그와 각 태그의 책을 한 번에 돌려준다(사이드바 "인덱스"). 구현하지 않는 저장소는 라우트가 501로 답한다. */
  listTagIndex?(): Promise<TagIndexEntry[]>;
  /** 태그가 하나도 붙지 않은 책(사이드바 "미분류"). 구현하지 않는 저장소는 라우트가 501로 답한다. */
  listUntaggedBooks?(): Promise<TaggedBookRecord[]>;
  /** `listUntaggedBooks()`의 개수만 계산한다(사이드바 배지용). */
  countUntaggedBooks?(): Promise<number>;
  /**
   * 즐겨찾기 표시한 책의 (folder, filename) 목록. `books` 테이블(DB)만 보며 파일 시스템은 열지 않는다.
   * 구현하지 않는 저장소는 라우트가 501로 답하고 화면은 즐겨찾기 UI를 숨긴다.
   */
  listFavoriteKeys?(): Promise<Array<{ folder: string; filename: string }>>;
  /** 즐겨찾기한 책의 전체 레코드(사이드바 "즐겨찾기" 보기). 태그 목록을 함께 돌려준다. */
  listFavoriteBooks?(): Promise<TaggedBookRecord[]>;
  listRecentBooks?(): Promise<RecentBookRecord[]>;
  /** 즐겨찾기를 켜거나 끈다. `books`에 없는 책은 켜지 않는다. 바뀐 값을 돌려준다. */
  setFavorite?(folder: string, filename: string, favorite: boolean): Promise<boolean>;
  /**
   * 태그 폴더(사이드바에서 태그를 묶어 접고 펴는 그룹). 책 폴더와는 무관하다.
   * 구현하지 않는 저장소는 라우트가 501로 답하고 화면은 태그 폴더 UI를 숨긴다.
   */
  listTagFolders?(): Promise<TagFolder[]>;
  /** 태그 폴더를 만든다. 이미 있으면 false. */
  createTagFolder?(name: string): Promise<boolean>;
  editTagFolder?(id: string, patch: EditTagFolderRequest): Promise<'updated' | 'missing' | 'duplicate'>;
  moveTagFolder?(id: string, move: MoveTagFolderRequest): Promise<'moved' | 'missing' | 'stale'>;
  /** 태그 폴더를 지운다. 안의 태그는 폴더에서만 빠지고 태그 자체는 남는다. 있었으면 true. */
  deleteTagFolder?(name: string): Promise<boolean>;
  /** 태그를 폴더에 넣는다. 폴더나 태그가 없으면 false. 이미 들어 있으면 true. */
  addTagToTagFolder?(folderName: string, tag: string): Promise<boolean>;
  /** 폴더 안 태그의 표시 순서를 정한다. `tags`는 지금 들어 있는 태그를 한 번씩 모두 담아야 한다. */
  orderTagFolder?(folderName: string, tags: string[]): Promise<'ordered' | 'missing' | 'stale'>;
  /** 태그를 폴더에서 뺀다. 태그 자체는 지우지 않는다. */
  removeTagFromTagFolder?(folderName: string, tag: string): Promise<boolean>;
  listBooksByFolder(folder: string): Promise<BookRecord[]>;
  thumbnailSource?(folder: string, filename: string): Promise<Pick<BookRecord, 'modified_at' | 'size'> | null>;
  listFolderBookCounts(): Promise<Record<string, number>>;
  listFolderColors(): Promise<Record<string, string>>;
  updateFolderColor(folder: string, color: string): Promise<void>;
  syncBooks(books: BookRecord[]): Promise<void>;
  readonly registrationScans?: RegistrationScanStore;
  readonly libraryFileOperations?: import('./libraryFileOperations.js').LibraryFileOperationStore;
  listFolderTags(folder: string): Promise<Record<string, string[]>>;
  listBookTags(folder: string, filename: string, driveFileId?: string): Promise<string[]>;
  changeBookTags?(folder: string, filename: string, change: BookTagChange): Promise<void>;
  addTag(folder: string, filename: string, tag: string, driveFileId?: string): Promise<void>;
  addTags?(relations: Array<{ folder: string; filename: string; tag: string; driveFileId?: string }>): Promise<void>;
  removeTag(folder: string, filename: string, tag: string, driveFileId?: string): Promise<void>;
  deleteTag(tag: string): Promise<void>;
  deleteAllTags(): Promise<void>;
  updateTagColor(tag: string, color: string): Promise<void>;
  updateTagDetails?(id: string, patch: TagDetailsPatch): Promise<TagDetailsUpdateResult>;
  getViewerState(folder: string, filename: string, driveFileId?: string): Promise<ViewerStateRecord | null>;
  setViewerState(folder: string, filename: string, state: ViewerStateRecord, driveFileId?: string): Promise<void>;
  getFavoritePages(folder: string, filename: string): Promise<FavoritePagesState>;
  setFavoritePage(folder: string, filename: string, page: number, favorite: boolean, color?: FavoriteColor): Promise<FavoritePagesState>;
  setShowIndicators(folder: string, filename: string, visible: boolean, driveFileId?: string): Promise<void>;
  setRoboMinimized(folder: string, filename: string, minimized: boolean, driveFileId?: string): Promise<void>;
  /**
   * Stored table of contents (`/api/outlines`). Optional: a store without them answers 501 and the
   * viewer reads the outline from the PDF every time. `getBookOutline` returns null when nothing is
   * stored or the PDF changed (size or modified time) after the outline was stored. An empty
   * array records a deletion and prevents the viewer from automatically restoring the outline.
   */
  getBookOutline?(folder: string, filename: string, driveFileId?: string): Promise<import('../common/protocol/outlines/index.js').BookOutlineEntry[] | null>;
  setBookOutline?(folder: string, filename: string, entries: import('../common/protocol/outlines/index.js').BookOutlineEntry[], driveFileId?: string, generated?: boolean): Promise<void>;
  initializeBookOutline?(folder: string, filename: string, entries: import('../common/protocol/outlines/index.js').BookOutlineEntry[], driveFileId?: string): Promise<boolean>;
  compareBookOutline?(folder: string, filename: string, expected: import('../common/protocol/outlines/index.js').BookOutlineEntry[], entries: import('../common/protocol/outlines/index.js').BookOutlineEntry[], driveFileId?: string): Promise<boolean>;
  bookIndex?: import('../common/protocol/book-index/index.js').BookIndexStore;
  purgeFile(folder: string, filename: string): Promise<void>;
  purgeFolder(folder: string): Promise<void>;
  purgeOrphanTags(): Promise<void>;
  listBookmarkIds?(): Promise<string[]>;
  listAllBookmarks(): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord[]>;
  listBookmarks(folder: string, filename: string, driveFileId?: string): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord[]>;
  createBookmark(folder: string, filename: string, bookmark: import('../common/protocol/bookmarks/index.js').CreateBookmarkRequest, driveFileId?: string): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord>;
  updateBookmark(id: string, update: import('../common/protocol/bookmarks/index.js').UpdateBookmarkRequest, expectedUpdatedAt?: string): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord | null>;
  deleteBookmark(id: string, expectedUpdatedAt?: string): Promise<void | import('../common/protocol/bookmarks/index.js').BookClipCount>;
  /** Clip OCR (local runtime). Optional: a store without them keeps clips without text. */
  getBookmark?(id: string): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord | null>;
  listBookmarksWithOcrStatus?(status: import('../common/protocol/bookmarks/index.js').BookmarkOcr['status'], limit: number): Promise<import('../common/protocol/bookmarks/index.js').BookmarkRecord[]>;
  setBookmarkOcr?(id: string, ocr: Omit<import('../common/protocol/bookmarks/index.js').BookmarkOcr, 'updatedAt'>, imageUrl?: string, attempt?: string | null): Promise<boolean>;
  stickers: {
    list(defaults: Sticker[]): Promise<Sticker[]>;
    register(sticker: Sticker): Promise<void>;
    remove(id: string): Promise<boolean>;
    tag(id: string, tags: string[]): Promise<void>;
    counts(ids: string[]): Promise<StickerCount[]>;
    pages(document: string): Promise<StickerPages[]>;
  };
  stickerRoots: { personal: string; cache: string; source: string };
  listAnnotations(documentId: string): Promise<import('../common/protocol/annotations/index.js').Annotation[]>;
  annotationDocumentId?(id: string): Promise<string | null>;
  createAnnotation(annotation: import('../common/protocol/annotations/index.js').CreateAnnotationRequest): Promise<import('../common/protocol/annotations/index.js').Annotation>;
  updateAnnotation(id: string, update: import('../common/protocol/annotations/index.js').UpdateAnnotationRequest, expectedUpdatedAt?: string): Promise<import('../common/protocol/annotations/index.js').Annotation | null>;
  deleteAnnotation(id: string, expectedUpdatedAt?: string): Promise<void | boolean>;
}

export interface BookstoreLinkStore {
  read(book: BookstoreBook, enqueue: boolean): Promise<BookstoreLinksResponse | null>;
  update(book: BookstoreBook, changes: BookstoreMatches): Promise<BookstoreLinksResponse | null>;
  ready(limit: number): Promise<string[]>;
  prepare(filename: string): Promise<BookstoreMatches | null>;
  settle(filename: string, matches: BookstoreMatches): Promise<void>;
}

export { parseBookIndex, type BookIndexStore } from '../common/protocol/book-index/index.js';
