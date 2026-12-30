export { cleanLibrary, cleanOrphanChunks } from '../library-cleanup/maintenance.js';
import { bookWrite, checkBookWrite, forgetBookstoreCache, retirePath, retirementSchema } from './retirement.js';
import { postgresStickers, stickerSchema } from './stickers.js';
import { validStickerGeometry } from '../../common/protocol/stickers/index.js';
import { changeBookTags } from './bookTags.js';
import type { FavoriteColor, FavoritePagesState } from '../../common/protocol/favoritePages.js';
import { favoritePagesSchema } from './favoritePages.js';
import { bookmarkSchema } from './bookmarkSchema.js';
import { inTransaction } from './transaction.js';
import { purgeLibraryRecords } from './libraryRemoval.js';
import type { Pool, PoolClient } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type {
  BookTagChange,
  BookRecord,
  BookTitleSearchResult,
  MetadataStore,
  RecentBookRecord,
  TagIndexEntry,
  TagSummary,
  TaggedBookRecord,
  ViewerStateRecord,
} from '../../shared/index.js';
import { withDistinctTagColors } from '../../shared/index.js';
import { DEFAULT_TAG_ICON, isTagIconName, type TagDetailsPatch, type TagDetailsUpdateResult } from '../../shared/tagDetails.js';
import { compactSearchText, titleChoseong } from '../../shared/choseong.js';
import type { BookClipCount, BookmarkOcr, BookmarkRecord, CreateBookmarkRequest, UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import { bookClipCountFromRow, bookClipCountsSchema } from './bookClipCounts.js';
import { listFavoriteBooks, listFavoriteKeys, setFavorite } from './favorites.js';
import { bookCommentsSchema, createPostgresBookComments } from './bookComments.js';
import { bookstoreLinksSchema, createPostgresBookstoreLinks } from './bookstoreLinks.js';
import { ocrRunSchema } from './ocrRuns.js';
import { createRegistrationScanStore, registrationScanSchema } from './registrationScans.js';
import { createPostgresPageTranslation, pageTranslationSchema } from './pageTranslation.js';
import { bookIndexSchema, createPostgresBookIndex } from './bookIndex.js';
import { bookBotSchema, createPostgresBookBot } from './bookBot.js';
import type { BookBotStore } from '../book-bot/types.js';
import { createPostgresLibraryFileOperations, libraryFileOperationsSchema } from './libraryFileOperations.js';
import { ReaderCatalog, readerSchema } from './readerCatalog.js';
import { createPdfPageEditJournal, pdfPageEditSchema } from './pdfPageEditJournal.js';
import type { LibraryFileOperationStore } from '../../shared/libraryFileOperations.js';
import type { RenamedPdf } from '../../common/protocol/file-rename/index.js';
import { contentSearchSchema, LEGACY_PLACEHOLDER_OUTLINE, listPageOcrSearchIndexes, readPageOcrSearchText, removePageOcrSearchText, savePageOcrSearchText, searchBookContent, searchLibraryContent } from './contentSearch.js';
import type { BookSearchScope, ContentSearchScope, SearchBook } from '../../common/protocol/search/index.js';
import type { EditTagFolderRequest, MoveTagFolderRequest, TagFolder } from '../../common/protocol/tagFolders/index.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOKMARK_OCR_STATUSES = new Set<BookmarkOcr['status']>(['pending', 'done', 'failed', 'unavailable']);

type TagFolderPosition = { id: string; name: string; position: number | null };

// Use the sidebar's original name order for folders without a saved position.
// See docs/internals.md#태그-폴더.
function compareTagFolderPosition(left: TagFolderPosition, right: TagFolderPosition): number {
  return (left.position ?? Infinity) - (right.position ?? Infinity)
    || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

/** TIMESTAMPTZ arrives as a Date; String(date) is not ISO 8601. */
function isoTimestamp(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function bookmarkOcrFromRow(row: Record<string, unknown>): BookmarkOcr | null {
  const status = row.ocr_status;
  if (typeof status !== 'string' || !BOOKMARK_OCR_STATUSES.has(status as BookmarkOcr['status'])) return null;
  const source = row.ocr_source === 'text-layer' || row.ocr_source === 'vision' ? row.ocr_source : null;
  return {
    status: status as BookmarkOcr['status'],
    text: row.ocr_text == null ? null : String(row.ocr_text),
    source,
    error: row.ocr_error == null ? null : String(row.ocr_error),
    updatedAt: isoTimestamp(row.ocr_updated_at),
  };
}
import type { Annotation, CreateAnnotationRequest, UpdateAnnotationRequest } from '../../common/protocol/annotations/index.js';

export { createStudyComicStore } from '../study-comic/store.js';
export { submitStudyBatch } from '../study-comic/batchRouter.js';
export { rebuildBatchOutline, syncBatchOutline } from '../study-comic/batchOutline.js';
export { createStudyEducationStore } from '../study-comic/educationStore.js';

export class PostgresMetadataStore implements MetadataStore {
  readonly registrationScans: NonNullable<MetadataStore['registrationScans']>;
  readonly bookstoreLinks: NonNullable<MetadataStore['bookstoreLinks']>;
  readonly bookComments: NonNullable<MetadataStore['bookComments']>;
  readonly pageTranslation: NonNullable<MetadataStore['pageTranslation']>;
  readonly bookIndex: NonNullable<MetadataStore['bookIndex']>;
  readonly bookBot: BookBotStore;
  readonly libraryFileOperations: LibraryFileOperationStore;
  readonly readerCatalog: ReaderCatalog;
  readonly pageEditJournal: NonNullable<MetadataStore['pageEditJournal']>;

  readonly stickers: MetadataStore['stickers'];
  constructor(private readonly db: Pool, private readonly bookmarkAssetRoot: string,
    readonly stickerRoots: MetadataStore['stickerRoots'] = {
      personal: path.resolve(bookmarkAssetRoot, '../stickers'), cache: path.resolve(bookmarkAssetRoot, '../sticker-cache'),
      source: path.resolve(bookmarkAssetRoot, '../public-stickers'),
    }) {
    this.stickers = postgresStickers(db);
    this.readerCatalog = new ReaderCatalog(db);
    this.registrationScans = createRegistrationScanStore(db);
    this.bookstoreLinks = createPostgresBookstoreLinks(db);
    this.bookComments = createPostgresBookComments(db);
    this.pageTranslation = createPostgresPageTranslation(db);
    this.bookIndex = createPostgresBookIndex(db);
    this.bookBot = createPostgresBookBot(db, this);
    this.pageEditJournal = createPdfPageEditJournal(db, bookmarkAssetRoot, (work) => inTransaction(this.db, work));
    this.libraryFileOperations = createPostgresLibraryFileOperations(db, {
      relocate: (client, source, folder, file) => this.relocateBookInTransaction(client, source.folder, source.filename, folder, file),
      purge: (client, { folder, filename }) => purgeLibraryRecords(client, folder, filename),
    });
  }

  async listTrackedBooks(): Promise<Array<{ folder: string; filename: string }>> {
    const result = await this.db.query(`
      SELECT DISTINCT folder, filename FROM (
        SELECT folder, filename FROM reading_progress
        UNION ALL SELECT folder, filename FROM book_tags
        UNION ALL SELECT folder, filename FROM viewer_state
      ) tracked
      ORDER BY folder, filename
    `);
    return result.rows as Array<{ folder: string; filename: string }>;
  }

  async getProgress(folder: string, filename: string): Promise<number | null> {
    const result = await this.db.query(
      'SELECT page FROM reading_progress WHERE folder = $1 AND filename = $2',
      [folder, filename],
    );
    return result.rows[0] ? Number(result.rows[0].page) : null;
  }

  async setProgress(folder: string, filename: string, page: number): Promise<void> {
    await bookWrite(this.db, folder, filename, client => client.query(`
      INSERT INTO reading_progress (folder, filename, page, updated_at)
      VALUES ($1, $2, $3, EXTRACT(EPOCH FROM NOW())::BIGINT)
      ON CONFLICT (folder, filename)
      DO UPDATE SET page = EXCLUDED.page, updated_at = EXCLUDED.updated_at
    `, [folder, filename, page]));
  }

  async listTags(): Promise<string[]> {
    const result = await this.db.query(`
      SELECT DISTINCT t.name
      FROM tags t
      JOIN book_tags bt ON bt.tag_id = t.id
      LEFT JOIN books visible ON (visible.folder,visible.filename)=(bt.folder,bt.filename)
      WHERE visible.available IS DISTINCT FROM false
      ORDER BY t.name
    `);
    return result.rows.map((row) => String(row.name));
  }

  async listTagSummaries(): Promise<TagSummary[]> {
    const result = await this.db.query(`
      SELECT t.id, t.name, t.color, t.icon, COUNT(DISTINCT (bt.folder, bt.filename))::int AS book_count
      FROM tags t
      JOIN book_tags bt ON bt.tag_id = t.id
      LEFT JOIN books visible ON (visible.folder,visible.filename)=(bt.folder,bt.filename)
      WHERE visible.available IS DISTINCT FROM false
      GROUP BY t.id, t.name
      ORDER BY t.name
    `);
    return withDistinctTagColors(result.rows.map((row) => ({
      id: String(row.id), name: String(row.name), color: String(row.color),
      icon: isTagIconName(row.icon) ? row.icon : DEFAULT_TAG_ICON,
      bookCount: Number(row.book_count),
    })));
  }

  async listBooksByTag(tag: string): Promise<TaggedBookRecord[]> {
    const result = await this.db.query(`
      SELECT b.folder, b.filename, b.size, b.modified_at, b.clip_count, b.clip_count_revision,
        COALESCE(array_agg(all_tags.name ORDER BY all_tags.name) FILTER (WHERE all_tags.name IS NOT NULL), '{}') AS tags
      FROM book_tags bt
      JOIN tags selected_tag ON selected_tag.id = bt.tag_id AND selected_tag.name = $1
      JOIN books b ON b.folder = bt.folder AND b.filename = bt.filename AND b.available
      LEFT JOIN book_tags all_bt ON all_bt.folder = b.folder AND all_bt.filename = b.filename
      LEFT JOIN tags all_tags ON all_tags.id = all_bt.tag_id
      GROUP BY b.folder, b.filename, b.size, b.modified_at
      ORDER BY b.folder, b.filename
    `, [tag]);
    return result.rows.map((row) => ({
      folder: String(row.folder), filename: String(row.filename), size: Number(row.size),
      modified_at: String(row.modified_at), tags: (row.tags as string[]).map(String), ...bookClipCountFromRow(row),
    }));
  }

  async listTagIndex(): Promise<TagIndexEntry[]> {
    // `listBooksByTag`와 같은 규칙: `books`에 실제로 있는 책만 센다. 태그마다 쿼리하지 않고 한 번에 읽는다.
    const result = await this.db.query(`
      SELECT t.name, t.color, t.icon, b.folder, b.filename
      FROM tags t
      JOIN book_tags bt ON bt.tag_id = t.id
      JOIN books b ON b.folder = bt.folder AND b.filename = bt.filename AND b.available
      ORDER BY t.name, b.folder, b.filename
    `);
    const byName = new Map<string, TagIndexEntry>();
    for (const row of result.rows) {
      const name = String(row.name);
      let entry = byName.get(name);
      if (!entry) {
        entry = { name, color: String(row.color), icon: isTagIconName(row.icon) ? row.icon : DEFAULT_TAG_ICON, books: [] };
        byName.set(name, entry);
      }
      entry.books.push({ folder: String(row.folder), filename: String(row.filename) });
    }
    return withDistinctTagColors([...byName.values()]);
  }

  async listUntaggedBooks(): Promise<TaggedBookRecord[]> {
    const result = await this.db.query(`
      SELECT b.folder, b.filename, b.size, b.modified_at, b.clip_count, b.clip_count_revision
      FROM books b
      WHERE b.available AND NOT EXISTS (SELECT 1 FROM book_tags bt WHERE bt.folder = b.folder AND bt.filename = b.filename)
      ORDER BY b.folder, b.filename
    `);
    return result.rows.map((row) => ({
      folder: String(row.folder), filename: String(row.filename), size: Number(row.size),
      modified_at: String(row.modified_at), tags: [], ...bookClipCountFromRow(row),
    }));
  }

  async countUntaggedBooks(): Promise<number> {
    const result = await this.db.query(`
      SELECT COUNT(*)::int AS untagged_count
      FROM books b
      WHERE b.available AND NOT EXISTS (SELECT 1 FROM book_tags bt WHERE bt.folder = b.folder AND bt.filename = b.filename)
    `);
    return Number(result.rows[0]?.untagged_count ?? 0);
  }

  async listFavoriteKeys(): Promise<Array<{ folder: string; filename: string }>> {
    return listFavoriteKeys(this.db);
  }

  async listFavoriteBooks(): Promise<TaggedBookRecord[]> {
    return listFavoriteBooks(this.db);
  }

  async listRecentBooks(): Promise<RecentBookRecord[]> {
    const result = await this.db.query(`
      SELECT recent.*, ARRAY(
        SELECT t.name
        FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
        WHERE (bt.folder, bt.filename) = (recent.folder, recent.filename)
        ORDER BY t.name
      ) AS tags
      FROM (
        SELECT folder, filename, size, modified_at, clip_count, clip_count_revision, registered_at
        FROM books
        WHERE available AND registered_at IS NOT NULL
        ORDER BY registered_at DESC, folder, filename
        LIMIT 30
      ) recent
      ORDER BY registered_at DESC, folder, filename
    `);
    return result.rows.map((row) => ({
      folder: String(row.folder), filename: String(row.filename), size: Number(row.size),
      modified_at: String(row.modified_at), registeredAt: row.registered_at.toISOString(),
      tags: (row.tags as string[]).map(String), ...bookClipCountFromRow(row),
    }));
  }

  async setFavorite(folder: string, filename: string, favorite: boolean): Promise<boolean> {
    return setFavorite(this.db, folder, filename, favorite);
  }

  async listTagFolders(): Promise<TagFolder[]> {
    const result = await this.db.query<Omit<TagFolder, 'tags'> & TagFolderPosition & { tags: [string, number | null][] }>(`
      SELECT f.id, f.name, f.color, f.position,
        COALESCE(json_agg(json_build_array(t.name, ft.position)) FILTER (WHERE t.name IS NOT NULL), '[]') AS tags
      FROM tag_folders f
      LEFT JOIN tag_folder_tags ft ON ft.folder_name = f.name
      LEFT JOIN tags t ON t.id = ft.tag_id
      GROUP BY f.name
    `);
    // Ordered tags come first; the ones never placed keep the code unit order of their names.
    const place = (position: number | null) => position ?? Number.MAX_SAFE_INTEGER;
    return result.rows.sort(compareTagFolderPosition).map(({ id, name, color, tags }) => ({ id, name, color,
      tags: tags.sort(([left, a], [right, b]) => place(a) - place(b) || (left < right ? -1 : left > right ? 1 : 0)).map(([tag]) => tag) }));
  }

  async orderTagFolder(folderName: string, tags: string[]): Promise<'ordered' | 'missing' | 'stale'> {
    return inTransaction(this.db, async client => {
      const folder = await client.query('SELECT 1 FROM tag_folders WHERE name = $1 FOR UPDATE', [folderName]);
      if (!folder.rows.length) return 'missing';
      const { rows } = await client.query<{ name: string }>(
        'SELECT t.name FROM tag_folder_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.folder_name = $1', [folderName]);
      const members = new Set(rows.map(row => row.name));
      // The request must name the folder's current tags, each exactly once.
      if (members.size !== tags.length || new Set(tags).size !== tags.length || !tags.every(tag => members.has(tag))) return 'stale';
      await client.query(`
        UPDATE tag_folder_tags AS member SET position = ordered.ordinality - 1
        FROM unnest($2::text[]) WITH ORDINALITY AS ordered(name, ordinality)
        JOIN tags t ON t.name = ordered.name
        WHERE member.folder_name = $1 AND member.tag_id = t.id
      `, [folderName, tags]);
      return 'ordered' as const;
    });
  }

  async createTagFolder(name: string): Promise<boolean> {
    const result = await this.db.query('INSERT INTO tag_folders (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
    return (result.rowCount ?? 0) > 0;
  }

  async editTagFolder(id: string, patch: EditTagFolderRequest): Promise<'updated' | 'missing' | 'duplicate'> {
    try {
      const result = await this.db.query(`
        UPDATE tag_folders
        SET name = COALESCE($2, name),
            color = CASE WHEN $3 THEN $4 ELSE color END
        WHERE id = $1
      `, [id, patch.name, patch.color !== undefined, patch.color]);
      return result.rowCount ? 'updated' : 'missing';
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return 'duplicate';
      throw error;
    }
  }

  async moveTagFolder(id: string, move: MoveTagFolderRequest): Promise<'moved' | 'missing' | 'stale'> {
    return inTransaction(this.db, async client => {
      // Serialize position changes with folder creation, editing and deletion.
      await client.query('LOCK TABLE tag_folders IN SHARE ROW EXCLUSIVE MODE');
      const { rows } = await client.query<TagFolderPosition>('SELECT id, name, position FROM tag_folders');
      rows.sort(compareTagFolderPosition);
      const index = rows.findIndex((folder) => folder.id === id);
      const neighbor = index + (move.direction === 'up' ? -1 : 1);
      if (index === -1 || rows[neighbor]?.id !== move.neighborId) {
        return index === -1 ? 'missing' : 'stale';
      }
      [rows[index], rows[neighbor]] = [rows[neighbor], rows[index]];
      await client.query(`
        UPDATE tag_folders AS folder
        SET position = ordered.ordinality - 1
        FROM unnest($1::uuid[]) WITH ORDINALITY AS ordered(id, ordinality)
        WHERE folder.id = ordered.id AND folder.position IS DISTINCT FROM ordered.ordinality - 1
      `, [rows.map((folder) => folder.id)]);
      return 'moved' as const;
    });
  }

  async deleteTagFolder(name: string): Promise<boolean> {
    // tag_folder_tags는 ON DELETE CASCADE라 소속 관계만 지워지고 태그는 남는다.
    const result = await this.db.query('DELETE FROM tag_folders WHERE name = $1', [name]);
    return (result.rowCount ?? 0) > 0;
  }

  async addTagToTagFolder(folderName: string, tag: string): Promise<boolean> {
    await this.db.query(`
      INSERT INTO tag_folder_tags (folder_name, tag_id)
      SELECT f.name, t.id FROM tag_folders f, tags t WHERE f.name = $1 AND t.name = $2
      ON CONFLICT (folder_name, tag_id) DO NOTHING
    `, [folderName, tag]);
    const existing = await this.db.query(`
      SELECT 1 FROM tag_folder_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.folder_name = $1 AND t.name = $2
    `, [folderName, tag]);
    return existing.rows.length > 0;
  }

  async removeTagFromTagFolder(folderName: string, tag: string): Promise<boolean> {
    const result = await this.db.query(`
      DELETE FROM tag_folder_tags WHERE folder_name = $1 AND tag_id = (SELECT id FROM tags WHERE name = $2)
    `, [folderName, tag]);
    return (result.rowCount ?? 0) > 0;
  }

  async searchBooksByTitle(query: string, limit = 500): Promise<BookTitleSearchResult> {
    const needle = query.normalize('NFC').trim();
    if (!needle) return { total: 0, books: [] };
    // 파일 시스템이 아니라 `books` 테이블(동기화된 DB)을 조회한다. 부분 문자열 비교는 LIKE 이스케이프가
    // 필요 없는 position()으로 하고, NFD 파일명(macOS)도 맞도록 양쪽을 NFC로 정규화한다.
    // 제목과 초성 필드(title_choseong)를 동시에 찾는다. 초성 필드는 공백을 뺀 값이라 검색어도 같게 정리해
    // 변환 없이 그대로 비교한다("자바" 같은 완성형 검색어는 초성 필드에 일치하지 않는다).
    const result = await this.db.query(`
      SELECT b.folder, b.filename, b.size, b.modified_at, b.clip_count, b.clip_count_revision,
        COALESCE(array_agg(t.name ORDER BY t.name) FILTER (WHERE t.name IS NOT NULL), '{}') AS tags,
        COUNT(*) OVER ()::int AS total
      FROM (SELECT * FROM books WHERE available) b
      LEFT JOIN book_tags bt ON bt.folder = b.folder AND bt.filename = b.filename
      LEFT JOIN tags t ON t.id = bt.tag_id
      WHERE position(lower(normalize($1::text, NFC)) IN lower(normalize(regexp_replace(b.filename, '\\.pdf$', '', 'i'), NFC))) > 0
        OR position($3::text IN b.title_choseong) > 0
      GROUP BY b.folder, b.filename, b.size, b.modified_at, b.clip_count, b.clip_count_revision
      ORDER BY b.filename, b.folder
      LIMIT $2
    `, [needle, Math.max(1, Math.min(limit, 2000)), compactSearchText(needle)]);
    return {
      total: result.rows[0] ? Number(result.rows[0].total) : 0,
      books: result.rows.map((row) => ({
        folder: String(row.folder), filename: String(row.filename), size: Number(row.size),
        modified_at: String(row.modified_at), tags: (row.tags as string[]).map(String), ...bookClipCountFromRow(row),
      })),
    };
  }

  searchContent(scope: ContentSearchScope, query: string, limit?: number) {
    return searchLibraryContent(this.db, scope, query, limit);
  }

  searchBookContent(book: SearchBook, scope: BookSearchScope, query: string, limit?: number) {
    return searchBookContent(this.db, book, scope, query, limit);
  }

  savePageOcrText(folder: string, filename: string, stamp: string, pageIndex: number, text: string) {
    return savePageOcrSearchText(this.db, folder, filename, stamp, pageIndex, text);
  }

  readPageOcrText(folder: string, filename: string, stamp: string, pageIndex: number) {
    return readPageOcrSearchText(this.db, folder, filename, stamp, pageIndex);
  }

  removePageOcrText(folder: string, filename: string, stamp: string, pageIndex: number) {
    return removePageOcrSearchText(this.db, folder, filename, stamp, pageIndex);
  }

  listPageOcrIndexes(folder: string, filename: string, stamp: string, pageIndex?: number) {
    return listPageOcrSearchIndexes(this.db, folder, filename, stamp, pageIndex);
  }

  async thumbnailSource(folder: string, filename: string) {
    const { rows: [book] } = await this.db.query(
      'SELECT modified_at, size FROM books WHERE (folder, filename) = ($1, $2) AND available', [folder, filename]);
    return book ? { modified_at: String(book.modified_at), size: Number(book.size) } : null;
  }

  async listBooksByFolder(folder: string): Promise<BookRecord[]> {
    const result = await this.db.query(`
      SELECT folder, filename, size, modified_at, clip_count, clip_count_revision
      FROM books
      WHERE folder = $1 AND available
      ORDER BY filename
    `, [folder]);
    return result.rows.map((row) => ({
      folder: String(row.folder), filename: String(row.filename),
      size: Number(row.size), modified_at: String(row.modified_at), ...bookClipCountFromRow(row),
    }));
  }

  async listFolderBookCounts(): Promise<Record<string, number>> {
    const result = await this.db.query(`
      SELECT folder, COUNT(*)::int AS pdf_count
      FROM books
      WHERE available
      GROUP BY folder
    `);
    return Object.fromEntries(result.rows.map((row) => [String(row.folder), Number(row.pdf_count)]));
  }

  async listFolderColors(): Promise<Record<string, string>> {
    const result = await this.db.query('SELECT name, color FROM folders');
    return Object.fromEntries(result.rows.map((row) => [String(row.name), String(row.color)]));
  }

  async updateFolderColor(folder: string, color: string): Promise<void> {
    await this.db.query('INSERT INTO folders (name, color) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET color = EXCLUDED.color', [folder, color]);
  }

  async syncBooks(books: BookRecord[], client: Pick<Pool, 'query'> = this.db): Promise<void> {
    if (books.length === 0) return;
    // One server round-trip for the complete filesystem snapshot. The old
    // implementation issued one INSERT per PDF, which made startup/refresh
    // hold the event loop while a network-backed library was being indexed.
    // 폴더 새로고침·파일 추가·감시기 갱신은 모두 이 함수로 `books`를 쓴다. 초성 검색 필드(title_choseong)는
    // 여기서 항상 함께 만들어 넣고, 이미 있는 행도 갱신해 필드가 제목과 어긋나지 않게 한다.
    await client.query(`
      INSERT INTO books (folder, filename, size, modified_at, title_choseong, registered_at)
      SELECT folder, filename, size, modified_at, title_choseong, now()
      FROM jsonb_to_recordset($1::jsonb)
        AS snapshot(folder TEXT, filename TEXT, size BIGINT, modified_at TEXT, title_choseong TEXT)
      WHERE NOT EXISTS (
        SELECT FROM library_file_operations operation
        WHERE (snapshot.folder, snapshot.filename) IN (
          (operation.source_folder, operation.source_filename), (operation.destination_folder, operation.destination_filename)
        )
      ) AND NOT EXISTS (
        SELECT FROM pdf_page_edit_pending pending WHERE (pending.folder, pending.filename) = (snapshot.folder, snapshot.filename)
      ) AND NOT EXISTS (
        SELECT FROM pdf_chunk_writeback queued WHERE (queued.folder, queued.filename) = (snapshot.folder, snapshot.filename)
      )
      ON CONFLICT (folder, filename)
      DO UPDATE SET available = TRUE, size = EXCLUDED.size, modified_at = EXCLUDED.modified_at, title_choseong = EXCLUDED.title_choseong,
        registered_at = COALESCE(books.registered_at, EXCLUDED.registered_at)
      WHERE (books.available, books.size, books.modified_at, books.title_choseong, books.registered_at)
        IS DISTINCT FROM (TRUE, EXCLUDED.size, EXCLUDED.modified_at, EXCLUDED.title_choseong,
                          COALESCE(books.registered_at, EXCLUDED.registered_at))
    `, [JSON.stringify(books.map((book) => ({ ...book, title_choseong: titleChoseong(book.filename) })))]);
  }

  /**
   * `title_choseong`이 아직 NULL인 모든 `books` 행(기존 레코드, book_tags에서 보충된 행)에 초성 필드를 채운다.
   * 스키마 준비 때마다 실행하며, 채울 행이 없으면 조회 한 번으로 끝난다.
   */
  private async backfillTitleChoseong(): Promise<void> {
    const batchSize = 1000;
    for (;;) {
      const pending = await this.db.query('SELECT folder, filename FROM books WHERE title_choseong IS NULL LIMIT $1', [batchSize]);
      if (pending.rows.length === 0) return;
      await this.db.query(`
        UPDATE books b SET title_choseong = u.title_choseong
        FROM jsonb_to_recordset($1::jsonb) AS u(folder TEXT, filename TEXT, title_choseong TEXT)
        WHERE b.folder = u.folder AND b.filename = u.filename
      `, [JSON.stringify(pending.rows.map((row) => ({ folder: String(row.folder), filename: String(row.filename), title_choseong: titleChoseong(String(row.filename)) })))]);
    }
  }

  async listFolderTags(folder: string): Promise<Record<string, string[]>> {
    const result = await this.db.query(`
      SELECT bt.filename, t.name
      FROM book_tags bt
      JOIN tags t ON t.id = bt.tag_id
      WHERE NOT EXISTS (SELECT FROM books b WHERE (b.folder,b.filename)=(bt.folder,bt.filename) AND NOT b.available)
        AND bt.folder = $1
      ORDER BY bt.filename, t.name
    `, [folder]);
    const map: Record<string, string[]> = {};
    for (const row of result.rows) {
      const filename = String(row.filename);
      if (!map[filename]) map[filename] = [];
      map[filename].push(String(row.name));
    }
    return map;
  }

  async listBookTags(folder: string, filename: string): Promise<string[]> {
    const result = await this.db.query(`
      SELECT t.name
      FROM book_tags bt
      JOIN tags t ON t.id = bt.tag_id
      WHERE NOT EXISTS (SELECT FROM books b WHERE (b.folder,b.filename)=(bt.folder,bt.filename) AND NOT b.available)
        AND bt.folder = $1 AND bt.filename = $2
      ORDER BY t.name
    `, [folder, filename]);
    return result.rows.map((row) => String(row.name));
  }

  changeBookTags(folder: string, filename: string, change: BookTagChange) {
    return changeBookTags(this.db, folder, filename, change);
  }

  addTag(folder: string, filename: string, tag: string) {
    return this.changeBookTags(folder, filename, { addedTags: [tag], removedTags: [] });
  }

  removeTag(folder: string, filename: string, tag: string) {
    return this.changeBookTags(folder, filename, { addedTags: [], removedTags: [tag] });
  }

  async deleteTag(tag: string): Promise<void> {
    await this.db.query('DELETE FROM tags WHERE name = $1', [tag]);
  }

  async deleteAllTags(): Promise<void> {
    return inTransaction(this.db, async client => {
      await client.query('DELETE FROM book_tags');
      await client.query('DELETE FROM tags');
    });
  }

  async updateTagColor(tag: string, color: string): Promise<void> {
    await this.db.query('UPDATE tags SET color = $2 WHERE name = $1', [tag, color]);
  }

  async updateTagDetails(id: string, patch: TagDetailsPatch): Promise<TagDetailsUpdateResult> {
    // The books and tag folders reference this ID. See docs/internals.md#태그-편집.
    try {
      const { rows } = await this.db.query(`
        WITH updated AS (
          UPDATE tags
          SET name = COALESCE($3, name), color = COALESCE($4, color), icon = COALESCE($5, icon)
          WHERE id = $1 AND name = $2
          RETURNING name, color, icon
        )
        SELECT name, color, icon, true AS updated FROM updated
        UNION ALL
        SELECT name, color, icon, false FROM tags WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM updated)
      `, [id, patch.previousName, patch.name ?? null, patch.color ?? null, patch.icon ?? null]);
      const row = rows[0];
      if (!row) return { status: 'missing' };
      if (!row.updated) return { status: 'stale' };
      const [tag] = withDistinctTagColors([{
        name: String(row.name), color: String(row.color), icon: isTagIconName(row.icon) ? row.icon : DEFAULT_TAG_ICON,
      }]);
      return { status: 'updated', tag };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return { status: 'duplicate' };
      throw error;
    }
  }

  async getViewerState(folder: string, filename: string): Promise<ViewerStateRecord | null> {
    const result = await this.db.query(`
      SELECT page, scale, fit_mode, view_mode, inverted, scroll_top, robo_minimized, show_indicators
      FROM viewer_state
      WHERE folder = $1 AND filename = $2
    `, [folder, filename]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      page: Number(row.page),
      scale: Number(row.scale),
      fitMode: String(row.fit_mode),
      viewMode: String(row.view_mode),
      inverted: Boolean(row.inverted),
      scrollTop: Number(row.scroll_top),
      roboMinimized: Boolean(row.robo_minimized),
      showIndicators: row.show_indicators,
    };
  }

  async getFavoritePages(folder: string, filename: string): Promise<FavoritePagesState> {
    const { rows } = await this.db.query<FavoritePagesState>(`
      SELECT favorite_pages AS pages, favorite_page_colors AS colors FROM viewer_state
      WHERE folder = $1 AND filename = $2`, [folder, filename]);
    return rows[0] ?? { pages: [], colors: {} };
  }

  // Change only the requested page, even if another tab has saved a different set.
  async setFavoritePage(folder: string, filename: string, page: number, favorite: boolean, color?: FavoriteColor): Promise<FavoritePagesState> {
    return bookWrite(this.db, folder, filename, async client => {
      const { rows } = await client.query<FavoritePagesState>(`
        INSERT INTO viewer_state (folder, filename, favorite_pages, favorite_page_colors)
        VALUES ($1, $2, CASE WHEN $4 THEN ARRAY[$3::int] ELSE '{}'::int[] END,
          CASE WHEN $4 AND $5::text IS NOT NULL THEN jsonb_build_object($3::int::text, $5::text) ELSE '{}'::jsonb END)
        ON CONFLICT (folder, filename) DO UPDATE SET favorite_pages = CASE
          WHEN NOT $4 THEN array_remove(viewer_state.favorite_pages, $3::int)
          WHEN $3 = ANY(viewer_state.favorite_pages) THEN viewer_state.favorite_pages
          ELSE array_append(viewer_state.favorite_pages, $3::int) END,
          favorite_page_colors = CASE WHEN $4 THEN viewer_state.favorite_page_colors || EXCLUDED.favorite_page_colors
            ELSE viewer_state.favorite_page_colors - $3::int::text END
        RETURNING favorite_pages AS pages, favorite_page_colors AS colors
      `, [folder, filename, page, favorite, color ?? null]);
      return rows[0];
    });
  }

  async setShowIndicators(folder: string, filename: string, visible: boolean): Promise<void> {
    await bookWrite(this.db, folder, filename, client => client.query(`
      INSERT INTO viewer_state (folder, filename, show_indicators)
      VALUES ($1, $2, $3)
      ON CONFLICT (folder, filename) DO UPDATE SET show_indicators = EXCLUDED.show_indicators
    `, [folder, filename, visible]));
  }

  // A delayed page save and a Robo toggle can arrive in either order.
  async setRoboMinimized(folder: string, filename: string, minimized: boolean): Promise<void> {
    await bookWrite(this.db, folder, filename, client => client.query(`
      INSERT INTO viewer_state (folder, filename, robo_minimized)
      VALUES ($1, $2, $3)
      ON CONFLICT (folder, filename) DO UPDATE SET robo_minimized = EXCLUDED.robo_minimized
    `, [folder, filename, minimized]));
  }

  async setViewerState(folder: string, filename: string, state: ViewerStateRecord): Promise<void> {
    await bookWrite(this.db, folder, filename, client => client.query(`
      INSERT INTO viewer_state (
        folder, filename, page, scale, fit_mode, view_mode, inverted, scroll_top, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, EXTRACT(EPOCH FROM NOW())::BIGINT)
      ON CONFLICT (folder, filename)
      DO UPDATE SET
        page = EXCLUDED.page,
        scale = EXCLUDED.scale,
        fit_mode = EXCLUDED.fit_mode,
        view_mode = EXCLUDED.view_mode,
        inverted = EXCLUDED.inverted,
        scroll_top = EXCLUDED.scroll_top,
        updated_at = EXCLUDED.updated_at
    `, [
      folder,
      filename,
      state.page,
      state.scale,
      state.fitMode,
      state.viewMode,
      state.inverted,
      state.scrollTop,
    ]));
  }

  /**
   * The outline stored for a book, while the book's `books` row still has the size and modified
   * time it had when the outline was stored. A replaced PDF therefore has its outline read again.
   */
  async getBookOutline(folder: string, filename: string): Promise<BookOutlineEntry[] | null> {
    const result = await this.db.query(`
      SELECT o.entries
      FROM book_outlines o
      LEFT JOIN books b ON b.folder = o.folder AND b.filename = o.filename
      WHERE o.folder = $1 AND o.filename = $2
        AND o.source_size IS NOT DISTINCT FROM b.size
        AND o.source_modified_at IS NOT DISTINCT FROM b.modified_at
        AND NOT (${LEGACY_PLACEHOLDER_OUTLINE})
    `, [folder, filename]);
    const row = result.rows[0];
    return row ? parseBookOutlineEntries(row.entries, { allowEmpty: true }) : null;
  }

  /** Stores the outline or a deletion against the book's current size and modified time. */
  async setBookOutline(folder: string, filename: string, entries: BookOutlineEntry[], _driveFileId?: string, generated = false): Promise<void> {
    await this.writeBookOutline(folder, filename, entries, false, !generated);
  }

  async initializeBookOutline(folder: string, filename: string, entries: BookOutlineEntry[]): Promise<boolean> {
    return this.writeBookOutline(folder, filename, entries, true, false);
  }

  async compareBookOutline(folder: string, filename: string, expected: BookOutlineEntry[], entries: BookOutlineEntry[]): Promise<boolean> {
    const result = await this.db.query(`UPDATE book_outlines o SET entries=$4::jsonb, updated_at=NOW(), is_manually_edited=TRUE
      FROM (SELECT 1) AS one LEFT JOIN books b ON b.folder=$1 AND b.filename=$2
      WHERE o.folder=$1 AND o.filename=$2 AND o.entries=$3::jsonb
        AND o.source_size IS NOT DISTINCT FROM b.size AND o.source_modified_at IS NOT DISTINCT FROM b.modified_at
        AND NOT (${LEGACY_PLACEHOLDER_OUTLINE})`, [folder, filename, JSON.stringify(expected), JSON.stringify(entries)]);
    return result.rowCount === 1;
  }

  private async writeBookOutline(folder: string, filename: string, entries: BookOutlineEntry[], onlyIfMissing: boolean, manuallyEdited: boolean): Promise<boolean> {
    const result = await bookWrite(this.db, folder, filename, client => client.query(`
      INSERT INTO book_outlines AS o (folder, filename, entries, source_size, source_modified_at, updated_at, is_manually_edited)
      SELECT $1::text, $2::text, $3::jsonb, b.size, b.modified_at, NOW(), $5::boolean
      FROM (SELECT 1) AS one
      LEFT JOIN books b ON b.folder = $1::text AND b.filename = $2::text
      ON CONFLICT (folder, filename)
      DO UPDATE SET entries = EXCLUDED.entries, source_size = EXCLUDED.source_size,
        source_modified_at = EXCLUDED.source_modified_at, updated_at = EXCLUDED.updated_at,
        is_manually_edited = EXCLUDED.is_manually_edited
      WHERE NOT $4::boolean OR
        (o.source_size, o.source_modified_at)
          IS DISTINCT FROM (EXCLUDED.source_size, EXCLUDED.source_modified_at)
        OR (${LEGACY_PLACEHOLDER_OUTLINE})
    `, [folder, filename, JSON.stringify(entries), onlyIfMissing, manuallyEdited]));
    return result.rowCount === 1;
  }

  async relocateBook(fromFolder: string, filename: string, toFolder: string, file: RenamedPdf): Promise<RenamedPdf> {
    return inTransaction(this.db, (client) => this.relocateBookInTransaction(client, fromFolder, filename, toFolder, file));
  }

  async relocateFolder(fromFolder: string, toFolder: string): Promise<void> {
    await inTransaction(this.db, async (client) => {
      const { rows } = await client.query<{ folder: string; filename: string; size: string; modified_at: string }>(`
        SELECT folder, filename, size, modified_at FROM books
        WHERE folder = $1 OR starts_with(folder, $1 || '/') ORDER BY folder, filename
      `, [fromFolder]);
      for (const { folder, filename, size, modified_at } of rows) {
        const destination = toFolder + folder.slice(fromFolder.length);
        await this.relocateBookInTransaction(client, folder, filename, destination, {
          name: filename, size: Number(size), modifiedAt: modified_at,
        });
      }
      await client.query(`
        INSERT INTO folders (name, color)
        SELECT $2 || substr(name, char_length($1) + 1), color
        FROM folders WHERE name = $1 OR starts_with(name, $1 || '/')
        ON CONFLICT (name) DO UPDATE SET color = EXCLUDED.color
      `, [fromFolder, toFolder]);
      await client.query("DELETE FROM folders WHERE name = $1 OR starts_with(name, $1 || '/')", [fromFolder]);
    });
  }

  private async relocateBookInTransaction(client: PoolClient, fromFolder: string, filename: string, toFolder: string, file: RenamedPdf): Promise<RenamedPdf> {
    const keys = [fromFolder, filename, toFolder, file.name];
    // Match the lock order used by the clip-count triggers.
    await client.query('SELECT lock_book_clip_count($1, $2)', keys.slice(0, 2));
    await client.query('SELECT lock_book_clip_count($1, $2)', keys.slice(2));
    if (fromFolder === toFolder && filename === file.name) return file;
    await retirePath(client, fromFolder, filename, { folder: toFolder, filename: file.name });
    const moved = await client.query(`
      UPDATE books SET folder = $3, filename = $4, title_choseong = $5, size = $6, modified_at = $7,
        clip_count_revision = nextval('book_clip_count_revisions')
      WHERE (folder, filename) = ($1, $2) RETURNING clip_count, clip_count_revision
    `, [...keys, titleChoseong(file.name), file.size, file.modifiedAt]);
    for (const table of ['reading_progress', 'book_tags', 'viewer_state', 'bookmarks', 'book_outlines', 'book_favorites']) {
      await client.query(`UPDATE ${table} SET folder = $3, filename = $4 WHERE (folder, filename) = ($1, $2)`, keys);
    }
    for (const table of ['reading_sessions', 'reading_plans']) {
      await client.query(`UPDATE ${table} SET folder=$3, filename=$4 WHERE (folder,filename)=($1,$2) AND source=''`, keys);
    }
    const fileUrl = (folder: string, name: string) => `/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(name)}`;
    await client.query('UPDATE sticker_placements SET document_id = $2 WHERE document_id = $1', [fileUrl(fromFolder, filename), fileUrl(toFolder, file.name)]);
    await client.query('UPDATE annotations SET document_id = $2 WHERE document_id = $1', [fileUrl(fromFolder, filename), fileUrl(toFolder, file.name)]);
    // The path participates in the manifest generation. Revalidate on the
    // owning volume, with a fresh ticket that no old worker can settle.
    await client.query(`UPDATE reader_pdf_chunk_status s SET source=jsonb_build_array(
      b.folder,b.filename,b.size,b.modified_at,extract(epoch from b.registered_at)),
      job_id=gen_random_uuid(),state=CASE WHEN s.state='failed' THEN 'failed' ELSE 'pending' END,
      pages=NULL,physical_revision=NULL
      FROM books b WHERE s.folder=$1 AND s.filename=$2 AND b.folder=s.folder AND b.filename=s.filename`, keys.slice(2));
    if (filename !== file.name) await forgetBookstoreCache(client, [filename]);
    let row = moved.rows[0];
    if (!row) {
      await client.query(`
        INSERT INTO books (folder, filename, size, modified_at, title_choseong, registered_at)
        VALUES ($1, $2, $3, $4, $5, now())
      `, [toFolder, file.name, file.size, file.modifiedAt, titleChoseong(file.name)]);
      row = (await client.query('SELECT clip_count, clip_count_revision FROM books WHERE (folder, filename) = ($1, $2)', keys.slice(2))).rows[0];
    }
    return { ...file, ...bookClipCountFromRow(row) };
  }

  async purgeFile(folder: string, filename: string): Promise<void> {
    await inTransaction(this.db, client => purgeLibraryRecords(client, folder, filename));
  }

  async purgeFolder(folder: string): Promise<void> {
    await inTransaction(this.db, client => purgeLibraryRecords(client, folder));
  }

  async purgeOrphanTags(): Promise<void> {
    const { rows: [schema] } = await this.db.query<{ drive: string | null }>("SELECT to_regclass('free_drive_book_tags') AS drive");
    await this.db.query(`
      DELETE FROM tags t
      WHERE NOT EXISTS (SELECT 1 FROM book_tags bt WHERE bt.tag_id = t.id)
      ${schema.drive ? 'AND NOT EXISTS (SELECT 1 FROM free_drive_book_tags dt WHERE dt.tag_id = t.id)' : ''}
    `);
  }

  async listBookmarks(folder: string, filename: string): Promise<BookmarkRecord[]> {
    const result = await this.db.query('SELECT id, folder, filename, page_index, page_deleted, x, y, width, height, border_color, fill_color, fill_opacity, comment, image_mime_type, image_path, created_at, updated_at, ocr_status, ocr_text, ocr_source, ocr_error, ocr_updated_at FROM bookmarks WHERE folder = $1 AND filename = $2 ORDER BY page_index, created_at', [folder, filename]);
    return result.rows.map((row) => this.bookmarkFromRow(row));
  }

  async listBookmarkIds(): Promise<string[]> {
    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM bookmarks
      WHERE NOT EXISTS (SELECT FROM books b WHERE (b.folder,b.filename)=(bookmarks.folder,bookmarks.filename) AND NOT b.available)`);
    return rows.map(row => row.id);
  }

  async listAllBookmarks(): Promise<BookmarkRecord[]> {
    const result = await this.db.query('SELECT id, folder, filename, page_index, page_deleted, x, y, width, height, border_color, fill_color, fill_opacity, comment, image_mime_type, image_path, created_at, updated_at, ocr_status, ocr_text, ocr_source, ocr_error, ocr_updated_at FROM bookmarks WHERE NOT EXISTS (SELECT FROM books b WHERE (b.folder,b.filename)=(bookmarks.folder,bookmarks.filename) AND NOT b.available) ORDER BY created_at DESC');
    return result.rows.map((row) => this.bookmarkFromRow(row));
  }

  async createBookmark(folder: string, filename: string, bookmark: CreateBookmarkRequest): Promise<BookmarkRecord> {
    const id = bookmark.operationId?.toLowerCase() ?? randomUUID();
    if (!UUID_PATTERN.test(id)) throw Object.assign(new Error('Invalid clip operation ID.'), { status: 400 });
    const bookDir = path.join(this.bookmarkAssetRoot, id);
    const input = Buffer.from(bookmark.imageBase64.replace(/^data:[^,]+,/, ''), 'base64');
    const output = path.join(bookDir, 'capture.jpg');
    const image = await sharp(input).jpeg({ quality: 90 }).toBuffer();
    const record = await inTransaction(this.db, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
      await checkBookWrite(client, folder, filename);
      const deleted = await client.query('SELECT 1 FROM deleted_bookmark_operations WHERE id = $1', [id]);
      if (deleted.rowCount) throw Object.assign(new Error('This clip was deleted.'), { status: 409 });
      const existing = await client.query('SELECT * FROM bookmarks WHERE id = $1 FOR UPDATE', [id]);
      if (existing.rows[0]) {
        const saved = this.bookmarkFromRow(existing.rows[0]);
        const sameRect = Object.entries(bookmark.rect).every(([key, value]) => saved.rect[key as keyof typeof saved.rect] === value);
        if (saved.folder !== folder || saved.filename !== filename || saved.pageDeleted || saved.pageIndex !== bookmark.pageIndex ||
          !sameRect || saved.borderColor !== bookmark.borderColor || saved.fillColor !== (bookmark.fillColor ?? null) ||
          saved.fillOpacity !== (bookmark.fillOpacity ?? 0.2) || saved.comment !== (bookmark.comment ?? null) ||
          path.dirname(path.resolve(this.bookmarkAssetRoot, existing.rows[0].image_path)) !== path.resolve(bookDir) ||
          !(await fs.promises.readFile(path.resolve(this.bookmarkAssetRoot, existing.rows[0].image_path))).equals(image)) {
          throw Object.assign(new Error('Clip operation ID already used.'), { status: 409 });
        }
        return saved;
      }
      const result = await client.query('INSERT INTO bookmarks (id, folder, filename, page_index, x, y, width, height, border_color, fill_color, fill_opacity, comment, image_mime_type, image_path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *', [id, folder, filename, bookmark.pageIndex, bookmark.rect.x, bookmark.rect.y, bookmark.rect.width, bookmark.rect.height, bookmark.borderColor, bookmark.fillColor ?? null, bookmark.fillOpacity ?? 0.2, bookmark.comment ?? null, 'image/jpeg', `${id}/capture.jpg`]);
      await fs.promises.mkdir(bookDir, { recursive: true });
      const staged = path.join(bookDir, `${randomUUID()}.part`);
      try {
        await fs.promises.writeFile(staged, image, { flag: 'wx' });
        await fs.promises.rename(staged, output);
      } finally { await fs.promises.rm(staged, { force: true }); }
      return this.bookmarkFromRow(result.rows[0]);
    });
    const count = await this.readBookClipCount(folder, filename);
    return count ? { ...record, bookClipCount: count } : record;
  }

  async updateBookmark(id: string, update: UpdateBookmarkRequest, expectedUpdatedAt?: string): Promise<BookmarkRecord | null> {
    if (update.capture) {
      const { rect, previousRect, pageIndex, imageBase64 } = update.capture;
      if (!UUID_PATTERN.test(id)) return null;
      const input = Buffer.from(imageBase64.replace(/^data:[^,]+,/, ''), 'base64');
      const jpeg = await sharp(input, { limitInputPixels: 24_000_000 }).jpeg({ quality: 90 }).toBuffer();
      const imagePath = `${id}/${randomUUID()}.jpg`;
      return inTransaction(this.db, async (client) => {
        const { rows: [old] } = await client.query(
          `SELECT image_path FROM bookmarks WHERE id=$1 AND NOT page_deleted AND page_index=$2
           AND (x,y,width,height)=($3,$4,$5,$6)
           AND ($7::timestamptz IS NULL OR date_trunc('milliseconds', updated_at)=$7::timestamptz) FOR UPDATE`,
          [id, pageIndex, previousRect.x, previousRect.y, previousRect.width, previousRect.height, expectedUpdatedAt ?? null]);
        if (!old) return null;
        // Publish a new URL only after the file exists. Retire the old asset at commit.
        const { rows: [saved] } = await client.query(
          `UPDATE bookmarks SET x=$2,y=$3,width=$4,height=$5,image_path=$6,image_mime_type='image/jpeg',
           ocr_status=NULL,ocr_text=NULL,ocr_source=NULL,ocr_error=NULL,ocr_updated_at=NULL,updated_at=NOW()
           WHERE id=$1 RETURNING *`, [id, rect.x, rect.y, rect.width, rect.height, imagePath]);
        await client.query('INSERT INTO pdf_page_edit_clip_gc(image_path) VALUES ($1) ON CONFLICT DO NOTHING', [old.image_path]);
        await fs.promises.mkdir(path.join(this.bookmarkAssetRoot, id), { recursive: true });
        await fs.promises.writeFile(path.join(this.bookmarkAssetRoot, imagePath), jpeg, { flag: 'wx' });
        return this.bookmarkFromRow(saved);
      });
    }
    const result = await this.db.query(`UPDATE bookmarks SET border_color = COALESCE($2, border_color),
      fill_color = CASE WHEN $3::boolean THEN $4 ELSE fill_color END, fill_opacity = COALESCE($5, fill_opacity),
      comment = CASE WHEN $6::boolean THEN $7 ELSE comment END, updated_at = NOW()
      WHERE id = $1 AND ($8::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $8::timestamptz) RETURNING *`,
    [id, update.borderColor ?? null, update.fillColor !== undefined, update.fillColor ?? null, update.fillOpacity ?? null,
      update.comment !== undefined, update.comment ?? null, expectedUpdatedAt ?? null]);
    return result.rows[0] ? this.bookmarkFromRow(result.rows[0]) : null;
  }

  async deleteBookmark(id: string, expectedUpdatedAt?: string): Promise<BookClipCount | undefined> {
    const result = await inTransaction(this.db, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
      const deleted = await client.query<{ image_path: string; folder: string; filename: string }>(
        `DELETE FROM bookmarks WHERE id = $1 AND ($2::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $2::timestamptz)
          RETURNING image_path, folder, filename`, [id, expectedUpdatedAt ?? null]);
      if (deleted.rowCount) await client.query('INSERT INTO deleted_bookmark_operations (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      if (deleted.rows[0]) await client.query(
        'INSERT INTO pdf_page_edit_clip_gc(image_path) VALUES ($1) ON CONFLICT DO NOTHING', [deleted.rows[0].image_path]);
      return deleted;
    });
    const deleted = result.rows[0];
    if (!deleted) return;

    return this.readBookClipCount(deleted.folder, deleted.filename);
  }

  private async readBookClipCount(folder: string, filename: string): Promise<BookClipCount | undefined> {
    try {
      const result = await this.db.query('SELECT clip_count, clip_count_revision FROM books WHERE folder = $1 AND filename = $2', [folder, filename]);
      return result.rows[0] ? bookClipCountFromRow(result.rows[0]) : undefined;
    } catch {
      // The count hint can be refreshed with book metadata after a committed write.
      return undefined;
    }
  }

  async getBookmark(id: string): Promise<BookmarkRecord | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const result = await this.db.query(`SELECT id, folder, filename, page_index, page_deleted, x, y, width, height, border_color, fill_color, fill_opacity, ${'comment, image_mime_type, image_path, created_at, updated_at, ocr_status, ocr_text, ocr_source, ocr_error, ocr_updated_at'} FROM bookmarks WHERE id = $1`, [id]);
    return result.rows[0] ? this.bookmarkFromRow(result.rows[0]) : null;
  }

  async listBookmarksWithOcrStatus(status: BookmarkOcr['status'], limit: number): Promise<BookmarkRecord[]> {
    const result = await this.db.query(`SELECT id, folder, filename, page_index, x, y, width, height, border_color, fill_color, fill_opacity, ${'comment, image_mime_type, image_path, created_at, updated_at, ocr_status, ocr_text, ocr_source, ocr_error, ocr_updated_at'} FROM bookmarks WHERE ocr_status = $1 AND NOT page_deleted ORDER BY created_at LIMIT $2`, [status, Math.max(1, Math.min(1000, Math.trunc(limit)))]);
    return result.rows.map((row) => this.bookmarkFromRow(row));
  }

  /** Writes the OCR state only; it does not touch updated_at, which tracks user edits. */
  async setBookmarkOcr(id: string, ocr: Omit<BookmarkOcr, 'updatedAt'>, imageUrl?: string, attempt?: string | null): Promise<boolean> {
    if (!UUID_PATTERN.test(id) || !BOOKMARK_OCR_STATUSES.has(ocr.status)) return false;
    // The monotonic millisecond stamp is the attempt ID carried by the worker.
    // A late failure cannot clear the last usable text or finish a newer retry.
    const result = await this.db.query(`UPDATE bookmarks SET ocr_status=$2,
      ocr_text=CASE WHEN $2='done' THEN $3 ELSE COALESCE(ocr_text,$3) END,
      ocr_source=CASE WHEN $2='done' THEN $4 ELSE COALESCE(ocr_source,$4) END,
      ocr_error=$5, ocr_updated_at=GREATEST(date_trunc('milliseconds',clock_timestamp()),
        date_trunc('milliseconds',ocr_updated_at)+interval '1 millisecond')
      WHERE id=$1 AND NOT page_deleted AND ($6::text IS NULL OR image_path=$6)
        AND (NOT $7::boolean OR (ocr_status='pending' AND date_trunc('milliseconds',ocr_updated_at) IS NOT DISTINCT FROM $8::timestamptz))`,
      [id, ocr.status, ocr.text, ocr.source, ocr.error, imageUrl?.replace('/api/bookmark-assets/', '') ?? null,
        attempt !== undefined, attempt ?? null]);
    return (result.rowCount ?? 0) > 0;
  }

  private bookmarkFromRow(row: Record<string, unknown>): BookmarkRecord {
    return { id: String(row.id), folder: String(row.folder), filename: String(row.filename), pageIndex: Number(row.page_index), ...(row.page_deleted ? { pageDeleted: true } : {}), rect: { x: Number(row.x), y: Number(row.y), width: Number(row.width), height: Number(row.height) }, borderColor: String(row.border_color), fillColor: row.fill_color == null ? null : String(row.fill_color), fillOpacity: Number(row.fill_opacity), comment: row.comment == null ? null : String(row.comment), imageMimeType: 'image/jpeg', imageUrl: `/api/bookmark-assets/${String(row.image_path)}`, createdAt: new Date(row.created_at as string | Date).toISOString(), updatedAt: new Date(row.updated_at as string | Date).toISOString(), ocr: bookmarkOcrFromRow(row) };
  }

  async listAnnotations(documentId: string): Promise<Annotation[]> {
    const result = await this.db.query(`SELECT id::text, document_id, page_index, type, geometry, style, created_at, updated_at FROM annotations WHERE document_id = $1
      UNION ALL SELECT id, document_id, page_index, type, geometry, style, created_at, updated_at FROM sticker_placements WHERE document_id = $1
      ORDER BY page_index, created_at`, [documentId]);
    return result.rows.map((row) => this.annotationFromRow(row));
  }

  async annotationDocumentId(id: string): Promise<string | null> {
    const table = id.startsWith('sticker-') ? 'sticker_placements' : 'annotations';
    if (table === 'annotations' && !UUID_PATTERN.test(id)) return null;
    const { rows } = await this.db.query<{ document_id: string }>(`SELECT document_id FROM ${table} WHERE id = $1`, [id]);
    return rows[0]?.document_id ?? null;
  }

  async createAnnotation(annotation: CreateAnnotationRequest): Promise<Annotation> {
    const table = annotation.type === 'sticker' ? 'sticker_placements' : 'annotations';
    if (annotation.type === 'sticker' && !validStickerGeometry(annotation.geometry)) throw new Error('Invalid sticker');
    const match = /^\/api\/folders\/([^/]+)\/files\/([^/?]+)$/.exec(annotation.documentId);
    const result = await inTransaction(this.db, async client => {
      if (match) await checkBookWrite(client, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
      return client.query(`
      INSERT INTO ${table} AS annotations (id, document_id, page_index, type, geometry, style)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      ON CONFLICT (id) DO UPDATE SET geometry = EXCLUDED.geometry, style = EXCLUDED.style, updated_at = NOW()
      WHERE (annotations.document_id, annotations.page_index, annotations.type) = (EXCLUDED.document_id, EXCLUDED.page_index, EXCLUDED.type)
      RETURNING id, document_id, page_index, type, geometry, style, created_at, updated_at
    `, [annotation.id, annotation.documentId, annotation.pageIndex, annotation.type, JSON.stringify(annotation.geometry), JSON.stringify(annotation.style)]);
    });
    if (!result.rows[0]) throw Object.assign(new Error('Annotation ID already used.'), { status: 409 });
    return this.annotationFromRow(result.rows[0]);
  }

  async updateAnnotation(id: string, update: UpdateAnnotationRequest, expectedUpdatedAt?: string): Promise<Annotation | null> {
    const sticker = id.startsWith('sticker-');
    if (sticker && !validStickerGeometry(update.geometry)) return null;
    const result = await this.db.query(`
      UPDATE ${sticker ? 'sticker_placements' : 'annotations'} SET geometry = $2::jsonb, style = $3::jsonb, updated_at = NOW()
      WHERE id = $1 ${sticker ? "AND sticker_id = ($2::jsonb->>'stickerId')" : ''} AND ($4::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $4::timestamptz)
      RETURNING id, document_id, page_index, type, geometry, style, created_at, updated_at
    `, [id, JSON.stringify(update.geometry), JSON.stringify(update.style), expectedUpdatedAt ?? null]);
    return result.rows[0] ? this.annotationFromRow(result.rows[0]) : null;
  }

  async deleteAnnotation(id: string, expectedUpdatedAt?: string): Promise<boolean> {
    const result = await this.db.query(`DELETE FROM ${id.startsWith('sticker-') ? 'sticker_placements' : 'annotations'} WHERE id = $1
      AND ($2::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $2::timestamptz)`, [id, expectedUpdatedAt ?? null]);
    return result.rowCount === 1;
  }

  private annotationFromRow(row: Record<string, unknown>): Annotation {
    return {
      id: String(row.id), documentId: String(row.document_id), pageIndex: Number(row.page_index), type: String(row.type),
      geometry: row.geometry, style: row.style, createdAt: new Date(row.created_at as string | Date).toISOString(), updatedAt: new Date(row.updated_at as string | Date).toISOString(),
    } as Annotation;
  }

  async ensureSchema(): Promise<void> {
    await this.db.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      ${retirementSchema}
      CREATE TABLE IF NOT EXISTS reading_progress (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        page INTEGER NOT NULL DEFAULT 1,
        updated_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT,
        PRIMARY KEY (folder, filename)
      );
      CREATE TABLE IF NOT EXISTS books (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        size BIGINT NOT NULL DEFAULT 0,
        modified_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (folder, filename)
      );
      CREATE INDEX IF NOT EXISTS idx_books_folder ON books (folder);
      ALTER TABLE books ADD COLUMN IF NOT EXISTS title_choseong TEXT;
      ALTER TABLE books ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ;
      ALTER TABLE books ADD COLUMN IF NOT EXISTS available BOOLEAN NOT NULL DEFAULT TRUE;
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT
      );
      -- Existing catalog rows predate registration timestamps. See docs/internals.md.
      DO $$
      BEGIN
        INSERT INTO schema_migrations (id) VALUES ('book-registration-time') ON CONFLICT DO NOTHING;
        IF FOUND THEN
          UPDATE books SET registered_at = modified_at::timestamptz
          WHERE registered_at IS NULL AND modified_at ~ '^[0-9]{4}-'
            AND pg_input_is_valid(modified_at, 'timestamptz');
        END IF;
      END $$;
      CREATE INDEX IF NOT EXISTS idx_books_recent
        ON books (registered_at DESC, folder, filename) WHERE registered_at IS NOT NULL;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'remove-bookmarks-v1') THEN
          EXECUTE format('DROP TABLE IF EXISTS %I.bookmarks', current_schema());
          EXECUTE format('DROP SEQUENCE IF EXISTS %I.bookmarks_id_seq', current_schema());
          INSERT INTO schema_migrations (id) VALUES ('remove-bookmarks-v1');
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS tags (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL DEFAULT '#22c55e'
      );
      ALTER TABLE tags ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '#22c55e';
      ALTER TABLE tags ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT '${DEFAULT_TAG_ICON}';
      CREATE TABLE IF NOT EXISTS folders (
        name TEXT PRIMARY KEY,
        color TEXT NOT NULL DEFAULT '#3b82f6'
      );
      CREATE TABLE IF NOT EXISTS book_tags (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        tag_id BIGINT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (folder, filename, tag_id)
      );
      CREATE INDEX IF NOT EXISTS idx_book_tags_book ON book_tags (folder, filename);
      CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags (tag_id);
      CREATE TABLE IF NOT EXISTS book_favorites (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (folder, filename)
      );
      CREATE TABLE IF NOT EXISTS tag_folders (
        name TEXT PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE tag_folders ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
      ALTER TABLE tag_folders ADD COLUMN IF NOT EXISTS color TEXT;
      ALTER TABLE tag_folders ADD COLUMN IF NOT EXISTS position INTEGER;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tag_folders_id ON tag_folders (id);
      CREATE TABLE IF NOT EXISTS tag_folder_tags (
        folder_name TEXT NOT NULL REFERENCES tag_folders(name) ON DELETE CASCADE,
        tag_id BIGINT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (folder_name, tag_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tag_folder_tags_tag ON tag_folder_tags (tag_id);
      ALTER TABLE tag_folder_tags ADD COLUMN IF NOT EXISTS position INTEGER;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'tag-folder-rename-cascade') THEN
          ALTER TABLE tag_folder_tags DROP CONSTRAINT tag_folder_tags_folder_name_fkey;
          ALTER TABLE tag_folder_tags ADD CONSTRAINT tag_folder_tags_folder_name_fkey
            FOREIGN KEY (folder_name) REFERENCES tag_folders(name) ON UPDATE CASCADE ON DELETE CASCADE;
          INSERT INTO schema_migrations (id) VALUES ('tag-folder-rename-cascade');
        END IF;
      END $$;
      INSERT INTO books (folder, filename)
      SELECT folder, filename FROM book_tags bt
      WHERE NOT EXISTS (SELECT FROM library_retired_paths r WHERE (r.folder,r.filename)=(bt.folder,bt.filename))
      ON CONFLICT (folder, filename) DO NOTHING;
      CREATE TABLE IF NOT EXISTS viewer_state (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        page INTEGER NOT NULL DEFAULT 1,
        scale DOUBLE PRECISION NOT NULL DEFAULT 1,
        fit_mode TEXT NOT NULL DEFAULT 'width',
        view_mode TEXT NOT NULL DEFAULT 'scroll',
        inverted BOOLEAN NOT NULL DEFAULT FALSE,
        scroll_top DOUBLE PRECISION NOT NULL DEFAULT 0,
        updated_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT,
        PRIMARY KEY (folder, filename)
      );
      ALTER TABLE viewer_state ALTER COLUMN scale SET DEFAULT 1;
      ALTER TABLE viewer_state ADD COLUMN IF NOT EXISTS robo_minimized BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE viewer_state ADD COLUMN IF NOT EXISTS show_indicators BOOLEAN NOT NULL DEFAULT TRUE;
      ${favoritePagesSchema}
      ${bookmarkSchema}
      CREATE INDEX IF NOT EXISTS bookmarks_calendar_date ON bookmarks(created_at);
      CREATE INDEX IF NOT EXISTS idx_bookmarks_book_page ON bookmarks (folder, filename, page_index);
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS page_deleted BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS ocr_status TEXT;
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS ocr_text TEXT;
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS ocr_source TEXT;
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS ocr_error TEXT;
      ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS ocr_updated_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_bookmarks_ocr_pending ON bookmarks (created_at) WHERE ocr_status = 'pending';
      ${bookClipCountsSchema}
      ${stickerSchema}
      CREATE TABLE IF NOT EXISTS annotations (
        id UUID PRIMARY KEY,
        document_id TEXT NOT NULL,
        page_index INTEGER NOT NULL CHECK (page_index >= 0),
        type TEXT NOT NULL CHECK (type IN ('highlight', 'text', 'ink', 'rectangle', 'circle', 'line', 'arrow')),
        geometry JSONB NOT NULL,
        style JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_annotations_document_page ON annotations (document_id, page_index, created_at);
      -- Table of contents read once by the viewer. Key (folder, filename): one row per book.
      -- Valid while source_size/source_modified_at equal the books row; removed by purgeFile/purgeFolder.
      CREATE TABLE IF NOT EXISTS book_outlines (
        folder TEXT NOT NULL,
        filename TEXT NOT NULL,
        entries JSONB NOT NULL,
        source_size BIGINT,
        source_modified_at TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (folder, filename)
      );
      ALTER TABLE book_outlines ADD COLUMN IF NOT EXISTS is_manually_edited BOOLEAN;
      ${contentSearchSchema}
      ${bookCommentsSchema}
      ${bookstoreLinksSchema}
      ${registrationScanSchema}
      ${ocrRunSchema}
      ${pageTranslationSchema}
      ${bookIndexSchema}
      ${bookBotSchema}
      ${libraryFileOperationsSchema}
      ${pdfPageEditSchema}
      ${readerSchema}
    `);
    // title_choseong 컬럼이 새로 생겼거나 book_tags에서 보충된 행에 초성 필드를 채운다.
    await this.backfillTitleChoseong();
  }
}

export async function createPostgresMetadataStore(pool: Pool, bookmarkAssetRoot = path.resolve(process.cwd(), 'data', 'bookmarks')): Promise<PostgresMetadataStore> {
  fs.mkdirSync(bookmarkAssetRoot, { recursive: true });
  const store = new PostgresMetadataStore(pool, bookmarkAssetRoot);
  await store.ensureSchema();
  return store;
}
