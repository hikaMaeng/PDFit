import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { ComicBook, ComicRecord, ComicStoryboard } from '../../common/protocol/study-comic/index.js';
import { createComicAiLinks } from './comicAiLinks.js';
import { createStudyComicJobs } from './jobs.js';

type Stored = ComicRecord & { source: string; publishedSource: string | null };
type Publication = { storyboard: ComicStoryboard; images: Buffer[] };

export function createStudyComicStore(db: Pool) {
  const key = (book: ComicBook) => [book.folder, book.filename, book.key] as const;
  async function save(book: ComicBook, previous: string | null, source: string, draft: ComicStoryboard, publication?: Publication | null, connection: Pool | PoolClient = db) {
    const revision = randomUUID();
    const values = [...key(book), revision, source, JSON.stringify(draft)];
    const result = previous
        ? await connection.query(`
          WITH saved AS (
            UPDATE study_comics SET revision = $4, source = $5, draft = $6,
              published = CASE WHEN $10 THEN $8::jsonb ELSE published END,
              images = CASE WHEN $10 THEN $9::bytea[] ELSE images END,
              assembled_images = CASE WHEN $10 THEN NULL ELSE assembled_images END,
              published_source = CASE WHEN NOT $10 THEN published_source WHEN $8::jsonb IS NOT NULL THEN $5 END,
              published_revision = CASE WHEN NOT $10 THEN published_revision WHEN $8::jsonb IS NOT NULL THEN $4::uuid END
              WHERE (folder, filename, section_key, revision) = ($1, $2, $3, $7)
              RETURNING folder, filename, section_key
          ), cleared AS (
            DELETE FROM study_comic_pages p USING saved s
              WHERE $10 AND (p.folder, p.filename, p.section_key) = (s.folder, s.filename, s.section_key)
          )
          SELECT 1 FROM saved`,
          [...values, previous, publication && JSON.stringify(publication.storyboard), publication?.images, publication !== undefined])
        : await connection.query(`INSERT INTO study_comics (folder, filename, section_key, revision, source, draft, published, images, published_source, published_revision)
            VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, CASE WHEN $7::jsonb IS NULL THEN NULL ELSE $5 END,
              CASE WHEN $7::jsonb IS NULL THEN NULL ELSE $4::uuid END) ON CONFLICT DO NOTHING`,
          [...values, publication && JSON.stringify(publication.storyboard), publication?.images]);
    return result.rowCount === 1 ? revision : null;
  }
  const jobs = createStudyComicJobs(db, save);
  const comicAiLinks = createComicAiLinks(db);
  return {
    save,
    jobs,
    comicAiLinks,
    batchPool: db,
    async ensureSchema() {
      await db.query(`
        CREATE TABLE IF NOT EXISTS study_comic_batch (
          singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
          body JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS study_comic_batch_history (
          id UUID PRIMARY KEY, finished_at TIMESTAMPTZ NOT NULL DEFAULT now(), body JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS study_comics (
          folder TEXT NOT NULL, filename TEXT NOT NULL, section_key TEXT NOT NULL,
          source TEXT NOT NULL, revision UUID NOT NULL, draft JSONB NOT NULL,
          published JSONB, published_source TEXT, images BYTEA[],
          PRIMARY KEY (folder, filename, section_key),
          FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
        );
        ALTER TABLE study_comics ADD COLUMN IF NOT EXISTS published_revision UUID;
        ALTER TABLE study_comics ADD COLUMN IF NOT EXISTS assembled_images BYTEA[];
        UPDATE study_comics SET published_revision=revision WHERE published IS NOT NULL AND published_revision IS NULL;
        CREATE TABLE IF NOT EXISTS study_comic_pages (
          folder TEXT NOT NULL, filename TEXT NOT NULL, section_key TEXT NOT NULL,
          page INTEGER NOT NULL CHECK (page > 0), png BYTEA NOT NULL,
          PRIMARY KEY (folder, filename, section_key, page),
          FOREIGN KEY (folder, filename, section_key)
            REFERENCES study_comics (folder, filename, section_key) ON UPDATE CASCADE ON DELETE CASCADE
        )`);
      await jobs.ensureSchema();
      await comicAiLinks.ensureSchema();
    },
    async get(book: ComicBook, connection: Pool | PoolClient = db): Promise<Stored | null> {
      const { rows } = await connection.query<Stored>(`SELECT revision, source, draft, published, published_source AS "publishedSource",
        published_revision AS "imageRevision"
        FROM study_comics WHERE (folder, filename, section_key) = ($1, $2, $3)`, [...key(book)]);
      return rows[0] ?? null;
    },
    async outlineSections({ folder, filename }: Omit<ComicBook, 'key'>, comicAiUrl: string) {
      const { rows } = await db.query<{ section_key: string; published: boolean }>(`
        WITH latest_jobs AS (
          SELECT DISTINCT ON (section_key) section_key, url, kind FROM study_comicai_jobs
          WHERE folder = $1 AND filename = $2 ORDER BY section_key, job_order DESC
        )
        SELECT section_key, published IS NOT NULL AS published FROM study_comics
        WHERE folder = $1 AND filename = $2
        UNION ALL
        SELECT section_key, false AS published FROM latest_jobs WHERE url = $3 AND kind = 'production'`,
        [folder, filename, comicAiUrl || null]);
      const published: string[] = [];
      const existing = new Set<string>();
      for (const row of rows) {
        existing.add(row.section_key);
        if (row.published) published.push(row.section_key);
      }
      return { published, existing: [...existing] };
    },
    async image(book: ComicBook, revision: string, panel: number): Promise<Buffer | null> {
      const { rows } = await db.query<{ image: Buffer | null }>(`SELECT images[$5] AS image FROM study_comics
        WHERE (folder, filename, section_key) = ($1, $2, $3) AND (published_revision=$4 OR revision=$4)`, [...key(book), revision, panel + 1]);
      return rows[0]?.image ?? null;
    },
    async assembledPage(book: ComicBook, revision: string, page: number): Promise<Buffer | null> {
      if (page > 0x7fff_ffff) return null; // The page column and old array subscripts are int4.
      const { rows } = await db.query<{ image: Buffer | null }>(`
        SELECT COALESCE(p.png, c.assembled_images[$5]) AS image
        FROM study_comics c
        LEFT JOIN study_comic_pages p ON (p.folder, p.filename, p.section_key, p.page) = (c.folder, c.filename, c.section_key, $5)
        WHERE (c.folder, c.filename, c.section_key, c.published_revision) = ($1, $2, $3, $4)`, [...key(book), revision, page]);
      return rows[0]?.image ?? null;
    },
    async saveAssembledPage(book: ComicBook, page: number, png: Buffer, connection: PoolClient) {
      await connection.query(`INSERT INTO study_comic_pages(folder, filename, section_key, page, png)
        VALUES($1, $2, $3, $4, $5)`, [...key(book), page, png]);
    },
    async remove(book: ComicBook, revision: string, connection: Pool | PoolClient = db) {
      const result = await connection.query(`DELETE FROM study_comics WHERE (folder, filename, section_key, revision) = ($1, $2, $3, $4)`,
        [...key(book), revision]);
      return result.rowCount === 1;
    },
  };
}

export type StudyComicStore = ReturnType<typeof createStudyComicStore>;
