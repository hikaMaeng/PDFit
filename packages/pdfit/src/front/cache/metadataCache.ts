import type { FolderInfo, PdfInfo } from '../api/folders.js';
import type { BookmarkRecord } from '../../common/protocol/bookmarks/index.js';
import type { ViewerStatePayload } from '../api/viewerState.js';
import { distinctTagColor, withDistinctTagColors } from '../../shared/tagColor.js';
import { compactSearchText, titleChoseong } from '../../shared/choseong.js';
import { configureDocumentOpenHistory } from '../model/documentOpenHistory.js';

/** Metadata source (hosted Spreadsheet) schema this cache accepts; must equal the service's spreadsheet schema version. */
export const PDFIT_METADATA_SOURCE_SCHEMA_VERSION = '1';
/** Local IndexedDB layout version; bump to discard caches written by an older layout. */
export const PDFIT_METADATA_CACHE_SCHEMA_VERSION = '4';

export interface CachedFolderRow {
  driveFolderId: string; parentFolderId: string; name: string; color: string;
  isRoot: boolean; trashed: boolean; createdAt: string; updatedAt: string;
}
export interface CachedPdfRow {
  driveFileId: string; parentFolderId: string; name: string; mimeType: string;
  size: number; md5Checksum: string; driveVersion: string; createdTime: string;
  modifiedTime: string; trashed: boolean; updatedAt: string;
}

export interface PdfitMetadataCacheSnapshot {
  system: Array<Record<string, unknown>>;
  folders: CachedFolderRow[];
  pdfs: CachedPdfRow[];
  tags: Array<Record<string, unknown>>;
  pdf_tags: Array<Record<string, unknown>>;
  bookmarks: Array<Record<string, unknown>>;
  reading_progress: Array<Record<string, unknown>>;
  viewer_state: Array<Record<string, unknown>>;
  sync_state: Array<Record<string, unknown>>;
}

export interface PdfitMetadataBootstrap {
  libraryInstanceId: string;
  schemaVersion: string;
  hydratedAt: string;
  snapshot: PdfitMetadataCacheSnapshot;
}

export interface PdfitMetadataCacheOptions {
  scope: () => string;
  bootstrapUrl?: string;
}

export interface LibraryMetadataChanges {
  allFolders: boolean;
  folderSummary: boolean;
  tagSummary: boolean;
  files: Set<string>;
  tags: Set<string>;
}

const STORE_DEFINITIONS = {
  meta: 'key', folders: 'driveFolderId', pdfs: 'driveFileId', tags: 'tagId',
  pdfTags: 'relationId', bookmarks: 'bookmarkId', progress: 'driveFileId',
  viewerStates: 'driveFileId', syncState: 'key',
} as const;

const STORE_INDEXES: Record<string, Record<string, string | string[]>> = {
  folders: { name: 'name' },
  pdfs: { parentFolderId: 'parentFolderId', folderAndName: ['parentFolderId', 'name'] },
  pdfTags: { driveFileId: 'driveFileId', fileAndTag: ['driveFileId', 'tagId'] },
};

let options: PdfitMetadataCacheOptions | null = null;
const hydrationRequests = new Map<string, Promise<void>>();
const revalidationRequests = new Map<string, Promise<LibraryMetadataChanges | null>>();

export function configurePdfitMetadataCache(value?: PdfitMetadataCacheOptions): void {
  options = value ?? null;
  configureDocumentOpenHistory(value?.scope);
}

/** Cache keys for per-user client-only metadata; see docs/internals.md. */
export function pdfitMetadataScope(): string { return options?.scope() ?? ''; }

function databaseName(scope: string): string {
  return `pdfit-metadata-${encodeURIComponent(scope)}`;
}

function openDatabase(scope: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName(scope), 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const [name, keyPath] of Object.entries(STORE_DEFINITIONS)) {
        const store = database.objectStoreNames.contains(name)
          ? request.transaction!.objectStore(name)
          : database.createObjectStore(name, { keyPath });
        for (const [index, path] of Object.entries(STORE_INDEXES[name] ?? {})) {
          if (!store.indexNames.contains(index)) store.createIndex(index, path);
        }
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
  });
}

async function isHydrated(scope: string): Promise<boolean> {
  const database = await openDatabase(scope);
  try {
    const transaction = database.transaction('meta', 'readonly');
    const row = await requestResult<{ key: string; schemaVersion: string } | undefined>(transaction.objectStore('meta').get('hydration'));
    return row?.schemaVersion === PDFIT_METADATA_CACHE_SCHEMA_VERSION;
  } finally { database.close(); }
}

async function replaceSnapshot(scope: string, bootstrap: PdfitMetadataBootstrap): Promise<void> {
  if (bootstrap.schemaVersion !== PDFIT_METADATA_SOURCE_SCHEMA_VERSION) throw new Error(`Unsupported metadata source schema ${bootstrap.schemaVersion}.`);
  const database = await openDatabase(scope);
  const names = Object.keys(STORE_DEFINITIONS);
  try {
    const transaction = database.transaction(names, 'readwrite');
    const rows = {
      folders: bootstrap.snapshot.folders, pdfs: bootstrap.snapshot.pdfs,
      tags: bootstrap.snapshot.tags, pdfTags: bootstrap.snapshot.pdf_tags,
      bookmarks: bootstrap.snapshot.bookmarks, progress: bootstrap.snapshot.reading_progress,
      viewerStates: bootstrap.snapshot.viewer_state, syncState: bootstrap.snapshot.sync_state,
    };
    for (const [storeName, values] of Object.entries(rows)) {
      const store = transaction.objectStore(storeName);
      store.clear();
      for (const value of values) store.put(value);
    }
    const meta = transaction.objectStore('meta');
    meta.clear();
    for (const value of bootstrap.snapshot.system) meta.put(value);
    meta.put({ key: 'hydration', schemaVersion: PDFIT_METADATA_CACHE_SCHEMA_VERSION, libraryInstanceId: bootstrap.libraryInstanceId, hydratedAt: bootstrap.hydratedAt });
    await transactionDone(transaction);
  } finally { database.close(); }
}

function libraryChanges(allFolders = false): LibraryMetadataChanges {
  return { allFolders, folderSummary: allFolders, tagSummary: allFolders, files: new Set(), tags: new Set() };
}

function applySnapshotRows<T extends object>(
  store: IDBObjectStore,
  previous: T[],
  next: T[],
  keyOf: (row: T) => IDBValidKey,
  changed?: (before: T | undefined, after: T | undefined) => void,
): void {
  const byKey = new Map(previous.map((row) => [keyOf(row), row]));
  for (const row of next) {
    const key = keyOf(row);
    const old = byKey.get(key);
    byKey.delete(key);
    const fields = Object.keys(row) as Array<keyof T>;
    if (old && fields.length === Object.keys(old).length
      && fields.every((name) => Object.prototype.hasOwnProperty.call(old, name) && Object.is(old[name], row[name]))) continue;
    store.put(row);
    changed?.(old, row);
  }
  for (const [key, row] of byKey) {
    store.delete(key);
    changed?.(row, undefined);
  }
}

async function updateLibrarySnapshot(scope: string, bootstrap: PdfitMetadataBootstrap): Promise<LibraryMetadataChanges> {
  if (bootstrap.schemaVersion !== PDFIT_METADATA_SOURCE_SCHEMA_VERSION) throw new Error(`Unsupported metadata source schema ${bootstrap.schemaVersion}.`);
  const database = await openDatabase(scope);
  let transaction: IDBTransaction | undefined;
  try {
    transaction = database.transaction(['meta', 'folders', 'pdfs', 'tags', 'pdfTags', 'syncState'], 'readwrite');
    const meta = transaction.objectStore('meta');
    const folders = transaction.objectStore('folders');
    const pdfs = transaction.objectStore('pdfs');
    const tags = transaction.objectStore('tags');
    const relations = transaction.objectStore('pdfTags');
    const sync = transaction.objectStore('syncState');
    const [hydration, previousFolders, previousPdfs, previousTags, previousRelations, previousSync] = await Promise.all([
      requestResult<{ libraryInstanceId: string } | undefined>(meta.get('hydration')),
      requestResult<CachedFolderRow[]>(folders.getAll()),
      requestResult<CachedPdfRow[]>(pdfs.getAll()),
      requestResult<CachedTag[]>(tags.getAll()),
      requestResult<CachedRelation[]>(relations.getAll()),
      requestResult<Array<{ key: string }>>(sync.getAll()),
    ]);
    const next = bootstrap.snapshot;
    const changes = libraryChanges(hydration?.libraryInstanceId !== bootstrap.libraryInstanceId);
    const oldFolderNames = new Map(previousFolders.map((folder) => [folder.driveFolderId, folder.name]));
    const newFolderNames = new Map(next.folders.map((folder) => [folder.driveFolderId, folder.name]));
    const oldPdfFolders = new Map(previousPdfs.map((file) => [file.driveFileId, oldFolderNames.get(file.parentFolderId)]));
    const newPdfFolders = new Map(next.pdfs.map((file) => [file.driveFileId, newFolderNames.get(file.parentFolderId)]));

    applySnapshotRows(folders, previousFolders, next.folders, (folder) => folder.driveFolderId, (old, current) => {
      if (old && current && old.name === current.name && old.isRoot === current.isRoot
        && old.color === current.color && old.trashed === current.trashed
        && old.parentFolderId === current.parentFolderId && old.createdAt === current.createdAt) return;
      changes.folderSummary = true;
      if (!old || !current || old.name !== current.name || old.isRoot !== current.isRoot || old.trashed !== current.trashed) {
        if (old) changes.files.add(old.name);
        if (current) changes.files.add(current.name);
      }
      if (!old || !current || old.trashed !== current.trashed) changes.tagSummary = true;
    });
    applySnapshotRows(pdfs, previousPdfs, next.pdfs, (file) => file.driveFileId, (old, current) => {
      if (old && current && old.parentFolderId === current.parentFolderId && old.name === current.name
        && old.size === current.size && old.modifiedTime === current.modifiedTime
        && old.createdTime === current.createdTime && old.trashed === current.trashed
        && old.driveVersion === current.driveVersion) return;
      const previous = old && oldFolderNames.get(old.parentFolderId);
      const updated = current && newFolderNames.get(current.parentFolderId);
      if (previous !== undefined) changes.files.add(previous);
      if (updated !== undefined) changes.files.add(updated);
      if (!old || !current || old.trashed !== current.trashed || old.parentFolderId !== current.parentFolderId) {
        changes.folderSummary = true;
        changes.tagSummary = true;
      }
    });
    const modifiedTags = new Set<string>();
    const nextRelations = next.pdf_tags as CachedRelation[];
    applySnapshotRows(tags, previousTags, next.tags as CachedTag[], (tag) => tag.tagId, (old, current) => {
      if (old && current && old.name === current.name && old.color === current.color && old.deletedAt === current.deletedAt) return;
      changes.tagSummary = true;
      if (old) modifiedTags.add(old.tagId);
      if (current) modifiedTags.add(current.tagId);
    });
    applySnapshotRows(relations, previousRelations, nextRelations, (row) => row.relationId, (old, current) => {
      if (old && current && old.tagId === current.tagId && old.driveFileId === current.driveFileId && old.deletedAt === current.deletedAt) return;
      const previous = old && oldPdfFolders.get(old.driveFileId);
      const updated = current && newPdfFolders.get(current.driveFileId);
      if (previous !== undefined) changes.tags.add(previous);
      if (updated !== undefined) changes.tags.add(updated);
      changes.tagSummary = true;
    });
    if (modifiedTags.size) {
      for (const [rows, folderByFile] of [[previousRelations, oldPdfFolders], [nextRelations, newPdfFolders]] as const) {
        for (const row of rows) {
          if (row.deletedAt || !modifiedTags.has(row.tagId)) continue;
          const name = folderByFile.get(row.driveFileId);
          if (name !== undefined) changes.tags.add(name);
        }
      }
    }
    applySnapshotRows(sync, previousSync, next.sync_state as Array<{ key: string }>, (row) => row.key);
    meta.put({ key: 'hydration', schemaVersion: PDFIT_METADATA_CACHE_SCHEMA_VERSION, libraryInstanceId: bootstrap.libraryInstanceId, hydratedAt: bootstrap.hydratedAt });
    await transactionDone(transaction);
    return changes;
  } catch (error) {
    try { transaction?.abort(); } catch { /* The transaction already settled. */ }
    throw error;
  } finally { database.close(); }
}

async function ensureHydrated(): Promise<string | null> {
  if (!options || typeof indexedDB === 'undefined') return null;
  const scope = options.scope();
  if (!scope) return null;
  if (await isHydrated(scope)) return scope;
  let pending = hydrationRequests.get(scope);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(options?.bootstrapUrl ?? '/api/folders/cache');
      const body = await response.json() as PdfitMetadataBootstrap & { error?: string };
      if (!response.ok) throw new Error(body.error ?? 'Metadata hydration failed.');
      await replaceSnapshot(scope, body);
    })().finally(() => hydrationRequests.delete(scope));
    hydrationRequests.set(scope, pending);
  }
  await pending;
  return scope;
}

async function readAll<T>(scope: string, storeName: string): Promise<T[]> {
  return readCache(scope, [storeName], (transaction) => requestResult<T[]>(transaction.objectStore(storeName).getAll()));
}

async function readCache<T>(scope: string, stores: string[], read: (transaction: IDBTransaction) => Promise<T>): Promise<T> {
  const database = await openDatabase(scope);
  try {
    return await read(database.transaction(stores, 'readonly'));
  } finally { database.close(); }
}

async function cachedScope(): Promise<string | null> { return ensureHydrated(); }

async function mutateStores(scope: string, stores: string[], action: (transaction: IDBTransaction) => Promise<void>): Promise<void> {
  const database = await openDatabase(scope);
  try { const transaction = database.transaction(stores, 'readwrite'); await action(transaction); await transactionDone(transaction); }
  finally { database.close(); }
}

async function cachedFolder(transaction: IDBTransaction, name: string): Promise<CachedFolderRow | undefined> {
  const folders = await requestResult<CachedFolderRow[]>(transaction.objectStore('folders').index('name').getAll(name));
  return folders.find((folder) => !folder.trashed);
}

async function findCachedFile(transaction: IDBTransaction, folderName: string, filename: string, driveFileId?: string | null): Promise<CachedPdfRow | null> {
  const folders = transaction.objectStore('folders');
  const pdfs = transaction.objectStore('pdfs');
  if (driveFileId) {
    const pdf = await requestResult<CachedPdfRow | undefined>(pdfs.get(driveFileId));
    if (!pdf || pdf.trashed || pdf.name !== filename) return null;
    const parent = await requestResult<CachedFolderRow | undefined>(folders.get(pdf.parentFolderId));
    return parent && !parent.trashed && parent.name === folderName ? pdf : null;
  }
  const folder = await cachedFolder(transaction, folderName);
  if (!folder) return null;
  const matching = await requestResult<CachedPdfRow[]>(pdfs.index('folderAndName').getAll([folder.driveFolderId, filename]));
  return matching.find((file) => !file.trashed) ?? null;
}

function cachedFile(scope: string, folderName: string, filename: string, driveFileId?: string | null): Promise<CachedPdfRow | null> {
  return readCache(scope, ['folders', 'pdfs'], (transaction) => findCachedFile(transaction, folderName, filename, driveFileId));
}

type CachedTag = { tagId: string; name: string; color: string; createdAt: string; updatedAt: string; deletedAt: string };
type CachedRelation = { relationId: string; driveFileId: string; tagId: string; createdAt: string; updatedAt: string; deletedAt: string };

function groupFileIdsByTag(relations: CachedRelation[], isActiveFile: (id: string) => boolean): Map<string, Set<string>> {
  const filesByTag = new Map<string, Set<string>>();
  for (const relation of relations) {
    if (relation.deletedAt || !isActiveFile(relation.driveFileId)) continue;
    let files = filesByTag.get(relation.tagId);
    if (!files) filesByTag.set(relation.tagId, files = new Set());
    files.add(relation.driveFileId);
  }
  return filesByTag;
}

/** Projects a tag page entirely from the hydrated browser snapshot. */
export async function listCachedBooksByTag(tagName: string): Promise<Array<{ folder: string; filename: string; driveFileId: string; size: number; modified_at: string; tags: string[] }> | null> {
  const scope = await cachedScope(); if (!scope) return null;
  const [tags, relations, pdfs, folders] = await Promise.all([
    readAll<CachedTag>(scope, 'tags'), readAll<CachedRelation>(scope, 'pdfTags'),
    readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders'),
  ]);
  const activeTags = tags.filter((tag) => !tag.deletedAt);
  const selected = activeTags.find((tag) => tag.name === tagName);
  if (!selected) return [];
  const tagNames = new Map(activeTags.map((tag) => [tag.tagId, tag.name]));
  const tagsByFile = new Map<string, string[]>();
  for (const relation of relations) {
    const name = !relation.deletedAt ? tagNames.get(relation.tagId) : undefined;
    if (!name) continue;
    const current = tagsByFile.get(relation.driveFileId) ?? [];
    current.push(name);
    tagsByFile.set(relation.driveFileId, current);
  }
  const selectedFileIds = new Set(relations.filter((relation) => !relation.deletedAt && relation.tagId === selected.tagId).map((relation) => relation.driveFileId));
  const folderNames = new Map(folders.filter((folder) => !folder.trashed).map((folder) => [folder.driveFolderId, folder.name]));
  return pdfs
    .filter((pdf) => !pdf.trashed && selectedFileIds.has(pdf.driveFileId) && folderNames.has(pdf.parentFolderId))
    .map((pdf) => ({
      folder: folderNames.get(pdf.parentFolderId)!, filename: pdf.name, driveFileId: pdf.driveFileId, size: pdf.size,
      modified_at: pdf.modifiedTime, tags: (tagsByFile.get(pdf.driveFileId) ?? []).sort((left, right) => left.localeCompare(right, 'ko')),
    }))
    .sort((left, right) => left.folder.localeCompare(right.folder, 'ko') || left.filename.localeCompare(right.filename, 'ko'));
}

/** 모든 활성 태그와 각 태그의 책을 하이드레이트된 스냅샷에서 한 번에 투영한다(인덱스 페이지). 책이 없는 태그는 뺀다. */
export async function listCachedTagIndex(): Promise<Array<{ name: string; color: string; books: Array<{ folder: string; filename: string; driveFileId: string }> }> | null> {
  const scope = await cachedScope(); if (!scope) return null;
  const [tags, relations, pdfs, folders] = await Promise.all([
    readAll<CachedTag>(scope, 'tags'), readAll<CachedRelation>(scope, 'pdfTags'),
    readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders'),
  ]);
  const folderNames = new Map(folders.filter((folder) => !folder.trashed).map((folder) => [folder.driveFolderId, folder.name]));
  const activePdfs = new Map(pdfs.filter((pdf) => !pdf.trashed && folderNames.has(pdf.parentFolderId)).map((pdf) => [pdf.driveFileId, pdf]));
  const filesByTag = groupFileIdsByTag(relations, (id) => activePdfs.has(id));
  return withDistinctTagColors(tags
    .filter((tag) => !tag.deletedAt && filesByTag.has(tag.tagId))
    .map((tag) => ({
      name: tag.name,
      color: tag.color,
      books: [...filesByTag.get(tag.tagId)!].map((driveFileId) => {
        const pdf = activePdfs.get(driveFileId)!;
        return { folder: folderNames.get(pdf.parentFolderId)!, filename: pdf.name, driveFileId };
      }).sort((left, right) => left.folder.localeCompare(right.folder, 'ko') || left.filename.localeCompare(right.filename, 'ko')),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'ko')));
}

async function cachedUntaggedRows() {
  const scope = await cachedScope(); if (!scope) return null;
  const [tags, relations, pdfs, folders] = await Promise.all([
    readAll<CachedTag>(scope, 'tags'), readAll<CachedRelation>(scope, 'pdfTags'),
    readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders'),
  ]);
  const activeTagIds = new Set(tags.filter((tag) => !tag.deletedAt).map((tag) => tag.tagId));
  const taggedFileIds = new Set(relations.filter((relation) => !relation.deletedAt && activeTagIds.has(relation.tagId)).map((relation) => relation.driveFileId));
  const folderNames = new Map(folders.filter((folder) => !folder.trashed).map((folder) => [folder.driveFolderId, folder.name]));
  return {
    pdfs: pdfs.filter((pdf) => !pdf.trashed && folderNames.has(pdf.parentFolderId) && !taggedFileIds.has(pdf.driveFileId)),
    folderNames,
  };
}

export async function countCachedUntaggedBooks(): Promise<number | null> {
  const untagged = await cachedUntaggedRows();
  return untagged?.pdfs.length ?? null;
}

/** 활성 태그 관계가 하나도 없는 PDF(사이드바 "미분류")를 하이드레이트된 스냅샷에서 투영한다. */
export async function listCachedUntaggedBooks(): Promise<Array<{ folder: string; filename: string; driveFileId: string; size: number; modified_at: string; tags: string[] }> | null> {
  const rows = await cachedUntaggedRows();
  if (!rows) return null;
  const { pdfs, folderNames } = rows;
  return pdfs
    .map((pdf) => ({
      folder: folderNames.get(pdf.parentFolderId)!, filename: pdf.name, driveFileId: pdf.driveFileId, size: pdf.size,
      modified_at: pdf.modifiedTime, tags: [] as string[],
    }))
    .sort((left, right) => left.folder.localeCompare(right.folder, 'ko') || left.filename.localeCompare(right.filename, 'ko'));
}

/** 서버 `searchBooksByTitle`과 같은 규칙(제목=`.pdf` 제외 파일명, NFC·대소문자 무시 부분 문자열, 초성 필드 동시 검색)을 하이드레이트된 DB 스냅샷에 적용한다. */
export async function searchCachedBooksByTitle(query: string): Promise<{ total: number; books: Array<{ folder: string; filename: string; driveFileId: string; size: number; modified_at: string; tags: string[] }> } | null> {
  const scope = await cachedScope(); if (!scope) return null;
  const needle = query.normalize('NFC').trim().toLowerCase();
  const choseongNeedle = compactSearchText(query);
  if (!needle) return { total: 0, books: [] };
  const [tags, relations, pdfs, folders] = await Promise.all([
    readAll<CachedTag>(scope, 'tags'), readAll<CachedRelation>(scope, 'pdfTags'),
    readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders'),
  ]);
  const tagNames = new Map(tags.filter((tag) => !tag.deletedAt).map((tag) => [tag.tagId, tag.name]));
  const tagsByFile = new Map<string, string[]>();
  for (const relation of relations) {
    const name = !relation.deletedAt ? tagNames.get(relation.tagId) : undefined;
    if (!name) continue;
    const current = tagsByFile.get(relation.driveFileId);
    if (current) current.push(name);
    else tagsByFile.set(relation.driveFileId, [name]);
  }
  const folderNames = new Map(folders.filter((folder) => !folder.trashed).map((folder) => [folder.driveFolderId, folder.name]));
  const books = pdfs
    .filter((pdf) => !pdf.trashed && folderNames.has(pdf.parentFolderId) && (pdf.name.normalize('NFC').replace(/\.pdf$/i, '').toLowerCase().includes(needle) || titleChoseong(pdf.name).includes(choseongNeedle)))
    .map((pdf) => ({
      folder: folderNames.get(pdf.parentFolderId)!, filename: pdf.name, driveFileId: pdf.driveFileId, size: pdf.size,
      modified_at: pdf.modifiedTime, tags: (tagsByFile.get(pdf.driveFileId) ?? []).sort((left, right) => left.localeCompare(right, 'ko')),
    }))
    .sort((left, right) => left.filename.localeCompare(right.filename, 'ko') || left.folder.localeCompare(right.folder, 'ko'));
  return { total: books.length, books };
}

export async function listCachedTagSummaries(): Promise<Array<{ name: string; bookCount: number; color: string }> | null> {
  const scope = await cachedScope(); if (!scope) return null;
  const [tags, relations, pdfs, folders] = await Promise.all([
    readAll<CachedTag>(scope, 'tags'), readAll<CachedRelation>(scope, 'pdfTags'),
    readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders'),
  ]);
  const activeFolderIds = new Set(folders.filter((row) => !row.trashed).map((row) => row.driveFolderId));
  const activePdfIds = new Set(pdfs.filter((row) => !row.trashed && activeFolderIds.has(row.parentFolderId)).map((row) => row.driveFileId));
  const filesByTag = groupFileIdsByTag(relations, (id) => activePdfIds.has(id));
  return withDistinctTagColors(tags.filter((tag) => !tag.deletedAt).map((tag) => ({
    name: tag.name,
    color: tag.color,
    bookCount: filesByTag.get(tag.tagId)?.size ?? 0,
  })).filter((tag) => tag.bookCount > 0).sort((a, b) => a.name.localeCompare(b.name, 'ko')));
}

export async function listCachedBookTags(folder: string, filename: string, driveFileId?: string | null): Promise<string[] | null> {
  const scope = await cachedScope();
  if (!scope) return null;
  return readCache(scope, ['folders', 'pdfs', 'tags', 'pdfTags'], async (transaction) => {
    const file = await findCachedFile(transaction, folder, filename, driveFileId);
    if (!file) return [];
    const relations = await requestResult<CachedRelation[]>(transaction.objectStore('pdfTags').index('driveFileId').getAll(file.driveFileId));
    const ids = new Set(relations.filter((row) => !row.deletedAt).map((row) => row.tagId));
    const store = transaction.objectStore('tags');
    const tags = await Promise.all(Array.from(ids, (id) => requestResult<CachedTag | undefined>(store.get(id))));
    return tags.flatMap((tag) => tag && !tag.deletedAt ? [tag.name] : []).sort();
  });
}

async function cachedFilesInFolder(transaction: IDBTransaction, folderName: string): Promise<CachedPdfRow[]> {
  const folder = await cachedFolder(transaction, folderName);
  if (!folder) return [];
  const files = await requestResult<CachedPdfRow[]>(transaction.objectStore('pdfs').index('parentFolderId').getAll(folder.driveFolderId));
  return files.filter((file) => !file.trashed);
}

export async function listCachedFolderTags(folder: string): Promise<Record<string, string[]> | null> {
  const scope = await cachedScope();
  if (!scope) return null;
  return readCache(scope, ['folders', 'pdfs', 'tags', 'pdfTags'], async (transaction) => {
    const files = await cachedFilesInFolder(transaction, folder);
    const relations = transaction.objectStore('pdfTags').index('driveFileId');
    const idsByFile = await Promise.all(files.map(async (file) => {
      const rows = await requestResult<CachedRelation[]>(relations.getAll(file.driveFileId));
      return new Set(rows.filter((row) => !row.deletedAt).map((row) => row.tagId));
    }));
    const tagIds = new Set(idsByFile.flatMap((ids) => [...ids]));
    const store = transaction.objectStore('tags');
    const tags = await Promise.all(Array.from(tagIds, (id) => requestResult<CachedTag | undefined>(store.get(id))));
    const tagNames = new Map(tags.flatMap((tag) => tag && !tag.deletedAt ? [[tag.tagId, tag.name]] : []));
    return Object.fromEntries(files.map((file, index) => [
      file.driveFileId,
      [...idsByFile[index]].flatMap((id) => tagNames.has(id) ? [tagNames.get(id)!] : []).sort(),
    ]));
  });
}

export async function mutateCachedTag(folder: string, filename: string, name: string, deleted: boolean, driveFileId?: string | null): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  const file = await cachedFile(scope, folder, filename, driveFileId); if (!file) return;
  await mutateStores(scope, ['tags', 'pdfTags'], async (transaction) => {
    const tags = await requestResult<CachedTag[]>(transaction.objectStore('tags').getAll());
    const existing = tags.find((tag) => tag.name === name); const timestamp = new Date().toISOString();
    const tag = existing ?? { tagId: crypto.randomUUID(), name, color: distinctTagColor(name, tags.filter((candidate) => !candidate.deletedAt).map((candidate) => candidate.color)), createdAt: timestamp, updatedAt: timestamp, deletedAt: '' };
    transaction.objectStore('tags').put({ ...tag, deletedAt: '' });
    const relation = await requestResult<CachedRelation | undefined>(transaction.objectStore('pdfTags').index('fileAndTag').get([file.driveFileId, tag.tagId]));
    transaction.objectStore('pdfTags').put({ relationId: relation?.relationId ?? crypto.randomUUID(), driveFileId: file.driveFileId, tagId: tag.tagId, createdAt: relation?.createdAt ?? timestamp, updatedAt: timestamp, deletedAt: deleted ? timestamp : '' });
  });
}

export async function deleteCachedFolderTags(folder: string): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  await mutateStores(scope, ['folders', 'pdfs', 'pdfTags'], async (transaction) => {
    const files = await cachedFilesInFolder(transaction, folder);
    const store = transaction.objectStore('pdfTags');
    const index = store.index('driveFileId');
    const relations = (await Promise.all(files.map((file) => requestResult<CachedRelation[]>(index.getAll(file.driveFileId))))).flat();
    const timestamp = new Date().toISOString();
    for (const relation of relations) {
      if (!relation.deletedAt) {
        store.put({ ...relation, updatedAt: timestamp, deletedAt: timestamp });
      }
    }
  });
}

export async function deleteCachedTag(name: string): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  await mutateStores(scope, ['tags'], async (transaction) => { const store = transaction.objectStore('tags'); const tags = await requestResult<CachedTag[]>(store.getAll()); const tag = tags.find((row) => row.name === name); if (tag) store.put({ ...tag, deletedAt: new Date().toISOString() }); });
}

export async function deleteAllCachedTags(): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  await mutateStores(scope, ['tags', 'pdfTags'], async (transaction) => {
    const timestamp = new Date().toISOString();
    const tagStore = transaction.objectStore('tags');
    const relationStore = transaction.objectStore('pdfTags');
    const [tags, relations] = await Promise.all([
      requestResult<CachedTag[]>(tagStore.getAll()),
      requestResult<CachedRelation[]>(relationStore.getAll()),
    ]);
    for (const tag of tags) tagStore.put({ ...tag, updatedAt: timestamp, deletedAt: timestamp });
    for (const relation of relations) relationStore.put({ ...relation, updatedAt: timestamp, deletedAt: timestamp });
  });
}

export async function restoreCachedTag(name: string): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  await mutateStores(scope, ['tags'], async (transaction) => { const store = transaction.objectStore('tags'); const tags = await requestResult<CachedTag[]>(store.getAll()); const tag = tags.find((row) => row.name === name); if (tag) store.put({ ...tag, updatedAt: new Date().toISOString(), deletedAt: '' }); });
}

export async function updateCachedTagColor(name: string, color: string): Promise<void> {
  const scope = await cachedScope(); if (!scope) return;
  await mutateStores(scope, ['tags'], async (transaction) => { const store = transaction.objectStore('tags'); const tags = await requestResult<CachedTag[]>(store.getAll()); const tag = tags.find((row) => row.name === name); if (tag) store.put({ ...tag, color, updatedAt: new Date().toISOString(), deletedAt: '' }); });
}

export async function getCachedProgress(folder: string, filename: string, driveFileId?: string | null): Promise<number | null> {
  const scope = await cachedScope();
  if (!scope) return null;
  return readCache(scope, ['folders', 'pdfs', 'progress'], async (transaction) => {
    const file = await findCachedFile(transaction, folder, filename, driveFileId);
    if (!file) return 1;
    const row = await requestResult<{ lastPage: number } | undefined>(transaction.objectStore('progress').get(file.driveFileId));
    return row?.lastPage ?? 1;
  });
}
export async function saveCachedProgress(folder: string, filename: string, page: number, driveFileId?: string | null): Promise<void> { const scope = await cachedScope(); if (!scope) return; const file = await cachedFile(scope, folder, filename, driveFileId); if (!file) return; await mutateStores(scope, ['progress'], async (transaction) => { transaction.objectStore('progress').put({ driveFileId: file.driveFileId, lastPage: page, updatedAt: new Date().toISOString() }); }); }
export async function getCachedViewerState(folder: string, filename: string, driveFileId?: string | null): Promise<ViewerStatePayload | null | undefined> {
  const scope = await cachedScope();
  if (!scope) return undefined;
  return readCache(scope, ['folders', 'pdfs', 'viewerStates'], async (transaction) => {
    const file = await findCachedFile(transaction, folder, filename, driveFileId);
    if (!file) return null;
    const row = await requestResult<(ViewerStatePayload & { driveFileId: string }) | undefined>(transaction.objectStore('viewerStates').get(file.driveFileId));
    if (!row) return null;
    const { driveFileId: _, ...state } = row;
    return state;
  });
}
export async function saveCachedViewerState(folder: string, filename: string, state: ViewerStatePayload, driveFileId?: string | null): Promise<void> { const scope = await cachedScope(); if (!scope) return; const file = await cachedFile(scope, folder, filename, driveFileId); if (!file) return; await mutateStores(scope, ['viewerStates'], async (transaction) => { transaction.objectStore('viewerStates').put({ driveFileId: file.driveFileId, ...state, updatedAt: new Date().toISOString() }); }); }

type CachedBookmark = Record<string, unknown> & { bookmarkId: string; driveFileId: string; deletedAt: string };
export async function listCachedBookmarks(folder?: string, filename?: string): Promise<BookmarkRecord[] | null> {
  const scope = await cachedScope(); if (!scope) return null;
  const [rows, pdfs, folders] = await Promise.all([readAll<CachedBookmark>(scope, 'bookmarks'), readAll<CachedPdfRow>(scope, 'pdfs'), readAll<CachedFolderRow>(scope, 'folders')]);
  const pdfById = new Map(pdfs.map((pdf) => [pdf.driveFileId, pdf]));
  const folderById = new Map(folders.map((parent) => [parent.driveFolderId, parent]));
  const result: BookmarkRecord[] = [];
  for (const row of rows) {
    if (row.deletedAt) continue;
    const pdf = pdfById.get(row.driveFileId);
    const parent = pdf && folderById.get(pdf.parentFolderId);
    if (!pdf || !parent || (folder && parent.name !== folder) || (filename && pdf.name !== filename)) continue;
    result.push({ id: row.bookmarkId, folder: parent.name, filename: pdf.name, pageIndex: Number(row.pageIndex), rect: { x: Number(row.x), y: Number(row.y), width: Number(row.width), height: Number(row.height) }, borderColor: String(row.borderColor), fillColor: row.fillColor ? String(row.fillColor) : null, fillOpacity: Number(row.fillOpacity), comment: row.memo ? String(row.memo) : null, imageMimeType: String(row.imageMimeType || 'image/jpeg') as BookmarkRecord['imageMimeType'], imageUrl: typeof row.localImageUrl === 'string' && row.localImageUrl ? row.localImageUrl : `/api/bookmark-assets/${encodeURIComponent(row.bookmarkId)}`, createdAt: String(row.createdAt), updatedAt: String(row.updatedAt) });
  }
  return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function cacheBookmarkRecord(record: BookmarkRecord): Promise<void> { const scope = await cachedScope(); if (!scope) return; const file = await cachedFile(scope, record.folder, record.filename); if (!file) return; await mutateStores(scope, ['bookmarks'], async (transaction) => { transaction.objectStore('bookmarks').put({ bookmarkId: record.id, driveFileId: file.driveFileId, pageIndex: record.pageIndex, x: record.rect.x, y: record.rect.y, width: record.rect.width, height: record.rect.height, borderColor: record.borderColor, fillColor: record.fillColor ?? '', fillOpacity: record.fillOpacity, memo: record.comment ?? '', imageDriveId: '', imageMimeType: record.imageMimeType, localImageUrl: record.imageUrl.startsWith('data:') ? record.imageUrl : '', createdAt: record.createdAt, updatedAt: record.updatedAt, deletedAt: '' }); }); }
export async function deleteCachedBookmark(id: string): Promise<void> { const scope = await cachedScope(); if (!scope) return; await mutateStores(scope, ['bookmarks'], async (transaction) => { const store = transaction.objectStore('bookmarks'); const row = await requestResult<CachedBookmark | undefined>(store.get(id)); if (row) store.put({ ...row, deletedAt: new Date().toISOString() }); }); }

export async function listCachedFolders(): Promise<FolderInfo[] | null> {
  const scope = await ensureHydrated();
  if (!scope) return null;
  const [folders, pdfs] = await Promise.all([readAll<CachedFolderRow>(scope, 'folders'), readAll<CachedPdfRow>(scope, 'pdfs')]);
  const counts = new Map<string, number>();
  for (const pdf of pdfs) if (!pdf.trashed) counts.set(pdf.parentFolderId, (counts.get(pdf.parentFolderId) ?? 0) + 1);
  return folders.filter((folder) => !folder.trashed).map((folder) => ({
    name: folder.name, pdfCount: counts.get(folder.driveFolderId) ?? 0,
    createdAt: folder.createdAt, isRoot: folder.isRoot, color: folder.color || '#3b82f6',
    driveFolderId: folder.driveFolderId, parentFolderId: folder.parentFolderId,
  }));
}

export async function listCachedFiles(folderName: string): Promise<PdfInfo[] | null> {
  const scope = await ensureHydrated();
  if (!scope) return null;
  const files = await readCache(scope, ['folders', 'pdfs'], (transaction) => cachedFilesInFolder(transaction, folderName));
  return files.map((pdf) => ({ name: pdf.name, size: pdf.size, modifiedAt: pdf.modifiedTime || pdf.createdTime, uploadedAt: pdf.createdTime, driveFileId: pdf.driveFileId }));
}

export async function getCachedFolderRoot(folderName: string): Promise<boolean | null> {
  const scope = await ensureHydrated();
  if (!scope) return null;
  const folder = await readCache(scope, ['folders'], (transaction) => cachedFolder(transaction, folderName));
  return folder?.isRoot ?? false;
}

async function timedCacheMutation(operation: string, action: (scope: string) => Promise<void>): Promise<void> {
  const scope = await cachedScope();
  if (!scope) return;
  const startedAt = performance.now();
  await action(scope);
  console.info('[library-performance]', JSON.stringify({ operation, indexedDbMetadataMs: Math.round(performance.now() - startedAt), fullInvalidation: false }));
}

/** Adds or replaces one folder without invalidating the hydrated metadata database. */
export async function upsertCachedFolder(folder: FolderInfo, replaceId?: string): Promise<void> {
  if (!folder.driveFolderId) return;
  const driveFolderId = folder.driveFolderId;
  await timedCacheMutation('folder.upsert', async (scope) => mutateStores(scope, ['folders'], async (transaction) => {
    const timestamp = new Date().toISOString();
    const store = transaction.objectStore('folders');
    if (replaceId && replaceId !== driveFolderId) store.delete(replaceId);
    store.put({
      driveFolderId,
      parentFolderId: folder.parentFolderId ?? 'root',
      name: folder.name,
      color: folder.color,
      isRoot: folder.isRoot,
      trashed: false,
      createdAt: folder.createdAt || timestamp,
      updatedAt: timestamp,
    } satisfies CachedFolderRow);
  }));
}

/** Updates one cached folder color while preserving its stable Drive identity. */
export async function updateCachedFolderColor(name: string, color: string): Promise<void> {
  await timedCacheMutation('folder.color', async (scope) => mutateStores(scope, ['folders'], async (transaction) => {
    const store = transaction.objectStore('folders');
    const rows = await requestResult<CachedFolderRow[]>(store.getAll());
    const row = rows.find((value) => !value.trashed && value.name === name);
    if (row) store.put({ ...row, color, updatedAt: new Date().toISOString() });
  }));
}

async function deletePdfRelations(transaction: IDBTransaction, driveFileIds: Set<string>): Promise<void> {
  const relations = await requestResult<CachedRelation[]>(transaction.objectStore('pdfTags').getAll());
  for (const relation of relations) if (driveFileIds.has(relation.driveFileId)) transaction.objectStore('pdfTags').delete(relation.relationId);
  const bookmarks = await requestResult<CachedBookmark[]>(transaction.objectStore('bookmarks').getAll());
  for (const bookmark of bookmarks) if (driveFileIds.has(bookmark.driveFileId)) transaction.objectStore('bookmarks').delete(bookmark.bookmarkId);
  for (const driveFileId of driveFileIds) {
    transaction.objectStore('progress').delete(driveFileId);
    transaction.objectStore('viewerStates').delete(driveFileId);
  }
}

/** Removes one folder, its PDFs, and file-scoped metadata in one transaction. */
export async function deleteCachedFolder(driveFolderId: string): Promise<void> {
  if (!driveFolderId) return;
  await timedCacheMutation('folder.delete', async (scope) => mutateStores(scope, ['folders', 'pdfs', 'pdfTags', 'bookmarks', 'progress', 'viewerStates'], async (transaction) => {
    const pdfStore = transaction.objectStore('pdfs');
    const pdfs = await requestResult<CachedPdfRow[]>(pdfStore.getAll());
    const removedIds = new Set(pdfs.filter((pdf) => pdf.parentFolderId === driveFolderId).map((pdf) => pdf.driveFileId));
    transaction.objectStore('folders').delete(driveFolderId);
    for (const driveFileId of removedIds) pdfStore.delete(driveFileId);
    await deletePdfRelations(transaction, removedIds);
  }));
}

/** Hides or restores one folder while a remote delete is pending, retaining all relations for rollback. */
export async function setCachedFolderTrashed(driveFolderId: string, trashed: boolean): Promise<void> {
  if (!driveFolderId) return;
  await timedCacheMutation('folder.tombstone', async (scope) => mutateStores(scope, ['folders'], async (transaction) => {
    const store = transaction.objectStore('folders');
    const row = await requestResult<CachedFolderRow | undefined>(store.get(driveFolderId));
    if (row) store.put({ ...row, trashed, updatedAt: new Date().toISOString() });
  }));
}

/** Adds or replaces one PDF under the named cached folder. */
export async function upsertCachedFile(folderName: string, file: PdfInfo): Promise<void> {
  if (!file.driveFileId) return;
  const driveFileId = file.driveFileId;
  await timedCacheMutation('file.upsert', async (scope) => mutateStores(scope, ['folders', 'pdfs'], async (transaction) => {
    const folders = await requestResult<CachedFolderRow[]>(transaction.objectStore('folders').getAll());
    const folder = folders.find((value) => !value.trashed && value.name === folderName);
    if (!folder) throw new Error(`Cached folder ${folderName} does not exist.`);
    const timestamp = new Date().toISOString();
    const previous = await requestResult<CachedPdfRow | undefined>(transaction.objectStore('pdfs').get(driveFileId));
    transaction.objectStore('pdfs').put({
      driveFileId,
      parentFolderId: folder.driveFolderId,
      name: file.name,
      mimeType: 'application/pdf',
      size: file.size,
      md5Checksum: '',
      driveVersion: '',
      createdTime: previous?.createdTime ?? file.uploadedAt ?? file.modifiedAt,
      modifiedTime: file.modifiedAt,
      trashed: false,
      updatedAt: timestamp,
    } satisfies CachedPdfRow);
  }));
}

/** Removes one PDF and all file-scoped cached metadata. */
export async function deleteCachedFile(driveFileId: string): Promise<void> {
  if (!driveFileId) return;
  await timedCacheMutation('file.delete', async (scope) => mutateStores(scope, ['pdfs', 'pdfTags', 'bookmarks', 'progress', 'viewerStates'], async (transaction) => {
    transaction.objectStore('pdfs').delete(driveFileId);
    await deletePdfRelations(transaction, new Set([driveFileId]));
  }));
}

/** Hides or restores one PDF while a remote delete is pending, retaining file-scoped metadata for rollback. */
export async function setCachedFileTrashed(driveFileId: string, trashed: boolean): Promise<void> {
  if (!driveFileId) return;
  await timedCacheMutation('file.tombstone', async (scope) => mutateStores(scope, ['pdfs'], async (transaction) => {
    const store = transaction.objectStore('pdfs');
    const row = await requestResult<CachedPdfRow | undefined>(store.get(driveFileId));
    if (row) store.put({ ...row, trashed, updatedAt: new Date().toISOString() });
  }));
}

/** Reparents one PDF to an existing cached folder. */
export async function moveCachedFile(driveFileId: string, targetFolderName: string): Promise<void> {
  if (!driveFileId) return;
  await timedCacheMutation('file.move', async (scope) => mutateStores(scope, ['folders', 'pdfs'], async (transaction) => {
    const folders = await requestResult<CachedFolderRow[]>(transaction.objectStore('folders').getAll());
    const target = folders.find((value) => !value.trashed && value.name === targetFolderName);
    if (!target) throw new Error(`Cached folder ${targetFolderName} does not exist.`);
    const store = transaction.objectStore('pdfs');
    const file = await requestResult<CachedPdfRow | undefined>(store.get(driveFileId));
    if (file) store.put({ ...file, parentFolderId: target.driveFolderId, updatedAt: new Date().toISOString() });
  }));
}

/** Stores the latest explicit Drive refresh token without replacing cached entities. */
export async function upsertCachedSyncState(row: { key: string; value: string; updatedAt: string }): Promise<void> {
  await timedCacheMutation('refresh.sync-state', async (scope) => mutateStores(scope, ['syncState'], async (transaction) => {
    transaction.objectStore('syncState').put(row);
  }));
}

export async function invalidatePdfitMetadataCache(): Promise<void> {
  if (!options || typeof indexedDB === 'undefined') return;
  const scope = options.scope();
  if (!scope) return;
  hydrationRequests.delete(scope);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName(scope));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('IndexedDB delete failed.'));
    request.onblocked = () => reject(new Error('IndexedDB delete was blocked.'));
  });
}

/** Replaces optimistic metadata with the current remote snapshot after outbox settlement. */
export async function refreshPdfitMetadataCache(): Promise<void> {
  await invalidatePdfitMetadataCache();
  await ensureHydrated();
}

/** Re-reads the signed-in user's canonical metadata without deleting the local database. */
export async function revalidatePdfitMetadataCache(canApply: () => Promise<boolean> = async () => true): Promise<LibraryMetadataChanges | null> {
  if (!options || typeof indexedDB === 'undefined') return null;
  const scope = options.scope();
  if (!scope) return null;
  let pending = revalidationRequests.get(scope);
  if (!pending) {
    pending = (async () => {
      if (!await isHydrated(scope)) {
        await ensureHydrated();
        return options?.scope() === scope ? libraryChanges(true) : null;
      }
      const response = await fetch(options?.bootstrapUrl ?? '/api/folders/cache', { cache: 'no-store' });
      const body = await response.json() as PdfitMetadataBootstrap & { error?: string };
      if (!response.ok) throw new Error(body.error ?? 'Metadata revalidation failed.');
      if (!await canApply() || options?.scope() !== scope) return null;
      return updateLibrarySnapshot(scope, body);
    })().finally(() => revalidationRequests.delete(scope));
    revalidationRequests.set(scope, pending);
  }
  return pending;
}
