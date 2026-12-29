import type { Pool } from 'pg';
import type { LibrarianCatalog, ShelfBook, ShelfQuery, ShelfSummary, TopicHit } from '@pdfit/librarian/server';

/** An outline that only numbers its entries was never a real table of contents. */
const REAL_OUTLINE = `EXISTS (SELECT 1 FROM jsonb_array_elements(o.entries) WITH ORDINALITY AS item(entry, ordinal)
  WHERE entry->>'title' IS DISTINCT FROM ordinal::text OR entry->>'depth' IS DISTINCT FROM '0')`;
const SAME_BOOK = (alias: string) => `${alias}.folder = b.folder AND ${alias}.filename = b.filename`;
/** Stored outline and page text count only when they were made from the file as it is now. */
const CURRENT = (alias: string) => `${SAME_BOOK(alias)} AND ${alias}.source_size = b.size AND ${alias}.source_modified_at = b.modified_at`;
const OUTLINE_ENTRIES = `COALESCE((SELECT jsonb_array_length(o.entries) FROM book_outlines o WHERE ${CURRENT('o')} AND ${REAL_OUTLINE}), 0)`;
const OCR_PAGES = `(SELECT count(*) FROM book_page_ocr_search s WHERE ${CURRENT('s')})`;
const TAG_NAMES = `COALESCE((SELECT json_agg(t.name ORDER BY t.name) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE ${SAME_BOOK('bt')}), '[]')`;
const BOOK_COLUMNS = `b.folder, b.filename, b.size, b.registered_at, ${TAG_NAMES} AS tags,
  EXISTS (SELECT 1 FROM book_favorites f WHERE ${SAME_BOOK('f')}) AS favorite, r.page, p.pages,
  ${OUTLINE_ENTRIES} AS outline_entries, ${OCR_PAGES} AS ocr_pages`;
/** The viewer saves where it is in viewer_state, which the screen shows too; it does not write reading_progress. */
const BOOK_FROM = `books b
  LEFT JOIN viewer_state r ON ${SAME_BOOK('r')}
  LEFT JOIN reader_page_counts p ON ${SAME_BOOK('p')}`;

type BookRow = { folder: string; filename: string; size: string; registered_at: Date | null; tags: string[]; favorite: boolean;
  page: number | null; pages: number | null; outline_entries: number; ocr_pages: string };

const shelfBook = (row: BookRow): ShelfBook => ({
  folder: row.folder, filename: row.filename, size: Number(row.size), registeredAt: row.registered_at?.toISOString() ?? '',
  tags: row.tags, favorite: row.favorite, ...(row.page !== null && { page: row.page }), ...(row.pages !== null && { pageCount: row.pages }),
  outlineEntries: Number(row.outline_entries), ocrPages: Number(row.ocr_pages),
});

const searchText = (value: string) => value.normalize('NFC').trim().toLowerCase();
/** Prefix search of each word, so that a Korean word matches it with a particle attached. */
function prefixQuery(value: string, operator: '&' | '|') {
  return value.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 16).map(word => `'${word}':*`).join(` ${operator} `);
}
const titleKey = (filename: string) => filename.normalize('NFC').toLowerCase().replace(/\.pdf$/, '').replace(/[\s_\-()[\]{}.,]+/g, '');

export function createLibrarianCatalog(pool: Pool, listTagFolders: () => Promise<{ name: string; tags: string[] }[]>): LibrarianCatalog {
  async function summary(): Promise<ShelfSummary> {
    const [folders, counts, tagFolders] = await Promise.all([
      pool.query<{ name: string; books: string }>('SELECT folder AS name, count(*) AS books FROM books WHERE available GROUP BY folder ORDER BY folder'),
      pool.query<{ untagged: string; tags: string }>(`SELECT
        (SELECT count(*) FROM books b WHERE b.available AND NOT EXISTS (SELECT 1 FROM book_tags bt WHERE ${SAME_BOOK('bt')})) AS untagged,
        (SELECT count(*) FROM tags) AS tags`),
      listTagFolders(),
    ]);
    const rows = folders.rows.map(row => ({ name: row.name, books: Number(row.books) }));
    return { books: rows.reduce((sum, row) => sum + row.books, 0), untagged: Number(counts.rows[0].untagged), tags: Number(counts.rows[0].tags),
      folders: rows, tagFolders: tagFolders.map(({ name, tags }) => ({ name, tags })) };
  }

  async function withEmbeddings(): Promise<number | null> {
    const { rows: [schema] } = await pool.query<{ ready: boolean }>("SELECT to_regclass('embedding_chunks') IS NOT NULL AS ready");
    if (!schema.ready) return null;
    // A page source key is a JSON array; other scopes store ids that must not be read as JSON.
    const key = `(CASE WHEN s.scope = 'page-ocr' THEN s.refid END)::jsonb`;
    const { rows: [row] } = await pool.query<{ books: string }>(`SELECT count(DISTINCT (b.folder, b.filename)) AS books
      FROM embedding_sources s JOIN embedding_control c ON true
      JOIN books b ON b.available AND b.folder = ${key}->>0 AND b.filename = ${key}->>1
      WHERE s.scope = 'page-ocr' AND EXISTS (SELECT 1 FROM embedding_chunks k WHERE k.profile = c.profile AND k.source = s.id)`);
    return Number(row.books);
  }

  return {
    summary,

    async status() {
      const [base, embedded, missing, files] = await Promise.all([
        summary(),
        withEmbeddings(),
        pool.query<{ without_outline: string; without_ocr: string }>(`SELECT
          count(*) FILTER (WHERE ${OUTLINE_ENTRIES} = 0) AS without_outline,
          count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM book_page_ocr_search s WHERE ${CURRENT('s')})) AS without_ocr
          FROM books b WHERE b.available`),
        pool.query<{ folder: string; filename: string; size: string }>('SELECT folder, filename, size FROM books WHERE available ORDER BY folder, filename'),
      ]);
      const books = files.rows.map(row => ({ folder: row.folder, filename: row.filename, size: Number(row.size) }));
      const groups = (reason: 'size' | 'title', key: (book: (typeof books)[number]) => string) => {
        const map = new Map<string, typeof books>();
        for (const book of books) {
          const value = key(book);
          if (value) map.set(value, [...map.get(value) ?? [], book]);
        }
        return [...map.values()].filter(group => group.length > 1).map(group => ({ reason, books: group }));
      };
      const bySize = groups('size', book => book.size > 0 ? String(book.size) : '');
      const sizeKeys = new Set(bySize.map(group => group.books.map(book => `${book.folder}/${book.filename}`).join('\n')));
      const byTitle = groups('title', book => titleKey(book.filename))
        .filter(group => !sizeKeys.has(group.books.map(book => `${book.folder}/${book.filename}`).join('\n')));
      const duplicates = [...bySize, ...byTitle];
      return { ...base, withoutOutline: Number(missing.rows[0].without_outline), withoutOcr: Number(missing.rows[0].without_ocr), withEmbeddings: embedded,
        duplicateGroups: duplicates.length, duplicates: duplicates.slice(0, 20) };
    },

    async select(query: ShelfQuery) {
      const values: unknown[] = [];
      const value = (item: unknown) => `$${values.push(item)}`;
      const where = ['b.available'];
      if (query.folder !== undefined) where.push(`b.folder = ${value(query.folder)}`);
      if (query.tag !== undefined) where.push(`EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE ${SAME_BOOK('bt')} AND t.name = ${value(query.tag)})`);
      if (query.untagged) where.push(`NOT EXISTS (SELECT 1 FROM book_tags bt WHERE ${SAME_BOOK('bt')})`);
      for (const word of searchText(query.title ?? '').split(/\s+/).filter(Boolean)) where.push(`position(${value(word)} in lower(normalize(b.filename, NFC))) > 0`);
      if (query.reading === 'unread') where.push('COALESCE(r.page, 1) <= 1');
      if (query.reading === 'reading') where.push('r.page > 1 AND (p.pages IS NULL OR r.page < p.pages)');
      if (query.reading === 'finished') where.push('p.pages IS NOT NULL AND r.page >= p.pages');
      if (query.registeredSince !== undefined) where.push(`b.registered_at >= ${value(query.registeredSince)}::date`);
      if (query.without === 'outline') where.push(`${OUTLINE_ENTRIES} = 0`);
      if (query.without === 'ocr') where.push(`NOT EXISTS (SELECT 1 FROM book_page_ocr_search s WHERE ${CURRENT('s')})`);
      const filter = `FROM ${BOOK_FROM} WHERE ${where.join(' AND ')}`;
      const order = query.sort === 'recent' ? 'b.registered_at DESC NULLS LAST, b.folder, b.filename' : 'b.filename, b.folder';
      const [total, rows] = await Promise.all([
        pool.query<{ total: string }>(`SELECT count(*) AS total ${filter}`, [...values]),
        pool.query<BookRow>(`SELECT ${BOOK_COLUMNS} ${filter} ORDER BY ${order}
          OFFSET ${value(query.offset ?? 0)} LIMIT ${value(query.limit ?? 50)}`, values),
      ]);
      return { total: Number(total.rows[0].total), books: rows.rows.map(shelfBook) };
    },

    async card({ folder, filename }) {
      const { rows: [row] } = await pool.query<BookRow>(`SELECT ${BOOK_COLUMNS} FROM ${BOOK_FROM}
        WHERE b.available AND b.folder = $1 AND b.filename = $2`, [folder, filename]);
      if (!row) return null;
      const { rows: outline } = await pool.query<{ title: string; page: number | null }>(`
        SELECT item.entry->>'title' AS title, (item.entry->>'page')::int AS page
        FROM books b JOIN book_outlines o ON ${CURRENT('o')} AND ${REAL_OUTLINE}
        CROSS JOIN LATERAL jsonb_array_elements(o.entries) WITH ORDINALITY AS item(entry, ordinal)
        WHERE b.folder = $1 AND b.filename = $2 ORDER BY item.ordinal LIMIT 150`, [folder, filename]);
      return { ...shelfBook(row), outline };
    },

    async topicHits(queries) {
      const hits: TopicHit[] = [];
      for (const query of queries) {
        const needle = searchText(query);
        if (!needle) continue;
        // Bound concurrency to one search term and keep the source ranking deterministic.
        const tsquery = prefixQuery(query, '&');
        const [titles, tags, outlines, pages] = await Promise.all([
          pool.query<{ folder: string; filename: string }>(`SELECT folder, filename FROM books
            WHERE available AND position($1 in lower(normalize(filename, NFC))) > 0 ORDER BY filename LIMIT 30`, [needle]),
          pool.query<{ folder: string; filename: string; name: string }>(`SELECT b.folder, b.filename, t.name
            FROM tags t JOIN book_tags bt ON bt.tag_id = t.id JOIN books b ON ${SAME_BOOK('bt')}
            WHERE b.available AND position($1 in lower(normalize(t.name, NFC))) > 0 ORDER BY b.filename LIMIT 60`, [needle]),
          pool.query<{ folder: string; filename: string; page: number | null; title: string }>(`
            SELECT folder, filename, page, title FROM (
              SELECT b.folder, b.filename, s.page, s.title, row_number() OVER (PARTITION BY b.folder, b.filename ORDER BY s.page) AS place
              FROM book_outline_search s JOIN book_outlines o USING (folder, filename) JOIN books b ON ${SAME_BOOK('s')}
              WHERE b.available AND o.source_size = b.size AND o.source_modified_at = b.modified_at AND ${REAL_OUTLINE}
                AND position($1 in lower(normalize(s.title, NFC))) > 0
            ) found WHERE place <= 3 LIMIT 90`, [needle]),
          tsquery ? pool.query<{ folder: string; filename: string; page: number; text: string }>(`
            WITH found AS (
              SELECT folder, filename, page_index, body, rank FROM (
                SELECT s.folder, s.filename, s.page_index, s.body, ts_rank(s.terms, q, 32) AS rank,
                  row_number() OVER (PARTITION BY s.folder, s.filename ORDER BY ts_rank(s.terms, q, 32) DESC, s.page_index) AS place
                FROM book_page_ocr_search s JOIN books b ON ${CURRENT('s')}, to_tsquery('pg_catalog.simple', $1) q
                WHERE b.available AND s.terms @@ q
              ) ranked WHERE place <= 3 ORDER BY rank DESC LIMIT 90
            )
            SELECT folder, filename, page_index + 1 AS page,
              left(ts_headline('pg_catalog.simple', normalize(body, NFC), to_tsquery('pg_catalog.simple', $1),
                'StartSel="", StopSel="", MaxFragments=1, MinWords=8, MaxWords=24'), 300) AS text
            FROM found ORDER BY rank DESC`, [tsquery]) : undefined,
        ]);
        hits.push(...titles.rows.map(row => ({ ...row, source: 'title' as const, query, text: row.filename })));
        hits.push(...tags.rows.map(row => ({ folder: row.folder, filename: row.filename, source: 'tag' as const, query, text: row.name })));
        hits.push(...outlines.rows.map(row => ({ folder: row.folder, filename: row.filename, source: 'outline' as const, query,
          ...(row.page && { page: row.page }), text: row.title })));
        if (pages) hits.push(...pages.rows.map(row => ({ ...row, source: 'page' as const, query })));
      }
      return hits;
    },

    async pages({ folder, filename }, wanted, limit) {
      const read = `FROM book_page_ocr_search s JOIN books b ON ${CURRENT('s')}
        WHERE b.available AND b.folder = $1 AND b.filename = $2`;
      const named = wanted.pages.length ? (await pool.query<{ page: number; text: string }>(
        `SELECT s.page_index + 1 AS page, s.body AS text ${read} AND s.page_index = ANY($3::int[]) ORDER BY s.page_index LIMIT $4`,
        [folder, filename, wanted.pages.map(page => page - 1), limit])).rows : [];
      const tsquery = prefixQuery(wanted.terms.join(' '), '|');
      const matched = tsquery && named.length < limit ? (await pool.query<{ page: number; text: string }>(
        `SELECT s.page_index + 1 AS page, s.body AS text ${read} AND s.terms @@ to_tsquery('pg_catalog.simple', $3)
          AND NOT (s.page_index = ANY($4::int[]))
          ORDER BY ts_rank(s.terms, to_tsquery('pg_catalog.simple', $3), 32) DESC, s.page_index LIMIT $5`,
        [folder, filename, tsquery, named.map(page => page.page - 1), limit - named.length])).rows : [];
      return [...named, ...matched].sort((left, right) => left.page - right.page);
    },
  };
}
