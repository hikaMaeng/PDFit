import { pageRevision } from '../ocr/pageRevision.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';
import type { Pool, PoolClient } from 'pg';
import { DEFAULT_TRANSLATION_LANGUAGES, type SavedTranslation, type TranslationBook, type TranslationLanguages } from '../../common/protocol/page-translation/index.js';
import type { PageTranslationStore } from '../../shared/index.js';

export const pageTranslationSchema = `
  CREATE TABLE IF NOT EXISTS book_translation_languages (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'en',
    target TEXT NOT NULL DEFAULT 'ko',
    PRIMARY KEY (folder, filename),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS book_page_translations (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    page INTEGER NOT NULL,
    translation JSONB NOT NULL,
    PRIMARY KEY (folder, filename, page),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
`;

// See docs/api.md#page-translation-local-runtime.
export function createPostgresPageTranslation(db: Pool): PageTranslationStore {
  return {
    async get({ folder, filename, page }) {
      const { rows: [row] } = await db.query<{ source: TranslationLanguages['source'] | null; target: TranslationLanguages['target'] | null; translation: SavedTranslation | null }>(`
        SELECT l.source, l.target, t.translation FROM books b
        LEFT JOIN book_translation_languages l USING (folder, filename)
        LEFT JOIN book_page_translations t ON (t.folder, t.filename, t.page) = (b.folder, b.filename, $3)
        WHERE (b.folder, b.filename) = ($1, $2)
      `, [folder, filename, page]);
      if (!row) return null;
      const languages = row.source && row.target ? { source: row.source, target: row.target } : DEFAULT_TRANSLATION_LANGUAGES;
      return { languages, translation: row.translation };
    },
    async setLanguage({ folder, filename }, { field, language }) {
      const other = DEFAULT_TRANSLATION_LANGUAGES[field === 'source' ? 'target' : 'source'];
      const source = field === 'source' ? language : other;
      const target = field === 'target' ? language : other;
      const column = field === 'source' ? 'source' : 'target';
      const { rows: [row] } = await db.query<TranslationLanguages>(`
        INSERT INTO book_translation_languages (folder, filename, source, target)
        SELECT folder, filename, $3, $4 FROM books WHERE (folder, filename) = ($1, $2)
        ON CONFLICT (folder, filename) DO UPDATE SET ${column} = EXCLUDED.${column}
        RETURNING source, target
      `, [folder, filename, source, target]);
      return row ?? null;
    },
    async setLanguages({ folder, filename }, { source, target }, previous) {
      const { rows: [row] } = await db.query<TranslationLanguages>(`
        INSERT INTO book_translation_languages (folder, filename, source, target)
        SELECT folder, filename, $3, $4 FROM books WHERE (folder, filename) = ($1, $2)
        ON CONFLICT (folder, filename) DO UPDATE SET source = EXCLUDED.source, target = EXCLUDED.target
        WHERE $5::text IS NULL OR (book_translation_languages.source, book_translation_languages.target) = ($5, $6)
        RETURNING source, target
      `, [folder, filename, source, target, previous?.source ?? null, previous?.target ?? null]);
      return row ?? null;
    },
    async save({ folder, filename, page }, translation, expected = null, ocrRevision) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const { rows: [book] } = await client.query(
          'SELECT size,modified_at FROM books WHERE folder=$1 AND filename=$2 AND available FOR SHARE', [folder, filename]);
        if (!book) { await client.query('ROLLBACK'); return false; }
        if (ocrRevision !== undefined) {
          const stamp = thumbnailSourceStamp(Date.parse(book.modified_at), Number(book.size));
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['reader-page', folder, filename, page - 1])]);
          const { rows: [row] } = await client.query(`SELECT payload FROM reader_ocr_pages
            WHERE folder=$1 AND filename=$2 AND page_index=$3 AND stamp=$4 FOR SHARE`, [folder, filename, page - 1, stamp]);
          let record = row?.payload;
          if (!record) {
            const { rows: [indexed] } = await client.query(`SELECT COALESCE(embedding_body,body) AS text FROM book_page_ocr_search
              WHERE folder=$1 AND filename=$2 AND page_index=$3 AND source_size=$4 AND source_modified_at=$5`,
              [folder, filename, page - 1, book.size, book.modified_at]);
            if (indexed) record = { text: indexed.text, source: 'ocr-search-index', pageIndex: page - 1 };
          }
          if (!record || pageRevision(record, stamp) !== ocrRevision) { await client.query('ROLLBACK'); return false; }
        }
        const args = [folder, filename, page, JSON.stringify(translation)];
        const result = expected === null
          ? await client.query(`INSERT INTO book_page_translations (folder,filename,page,translation)
              VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, args)
          : await client.query(`UPDATE book_page_translations SET translation=$4
              WHERE folder=$1 AND filename=$2 AND page=$3 AND translation=$5::jsonb`, [...args, JSON.stringify(expected)]);
        await client.query('COMMIT');
        return result.rowCount === 1;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}

export async function remapPageTranslations(client: PoolClient, { folder, filename }: TranslationBook,
  reset: number | null, firstShifted: number, shift: number) {
  if (reset !== null) {
    await client.query('DELETE FROM book_page_translations WHERE (folder, filename, page) = ($1, $2, $3)', [folder, filename, reset]);
  }
  if (shift !== 0) {
    // Vacate overlapping keys within the same PDF edit transaction.
    await client.query('UPDATE book_page_translations SET page = -page WHERE (folder, filename) = ($1, $2) AND page >= $3',
      [folder, filename, firstShifted]);
    await client.query('UPDATE book_page_translations SET page = -page + $3 WHERE (folder, filename) = ($1, $2) AND page < 0',
      [folder, filename, shift]);
  }
}
