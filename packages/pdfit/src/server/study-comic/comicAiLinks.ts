import type { Pool, PoolClient } from 'pg';
import type { ComicBook, ComicSection } from '../../common/protocol/study-comic/index.js';

export type ComicAiLink = {
  kind: 'production' | 'episode';
  setName?: string | null;
  id: string;
  folder: string;
  filename: string;
  key: string;
  section: ComicSection;
  url: string;
  language: string;
  revision: string | null;
  source: string;
  imported: boolean;
  publishedRevision?: string | null;
};

const columns = 'id, folder, filename, section_key AS key, section, url, language, revision, source, imported, kind, set_name AS "setName", published_revision AS "publishedRevision"';

export function createComicAiLinks(db: Pool) {
  return {
    async ensureSchema() {
      await db.query(
        'CREATE TABLE IF NOT EXISTS study_comicai_jobs (' +
        'id UUID PRIMARY KEY, folder TEXT NOT NULL, filename TEXT NOT NULL, section_key TEXT NOT NULL, ' +
        'section JSONB NOT NULL, url TEXT NOT NULL, language TEXT NOT NULL, revision UUID, source TEXT NOT NULL, ' +
        'imported BOOLEAN NOT NULL DEFAULT FALSE, job_order BIGINT GENERATED ALWAYS AS IDENTITY, ' +
        'FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE); ' +
        "ALTER TABLE study_comicai_jobs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'episode'; " +
        'ALTER TABLE study_comicai_jobs ADD COLUMN IF NOT EXISTS set_name TEXT; ' +
        'ALTER TABLE study_comicai_jobs ADD COLUMN IF NOT EXISTS published_revision UUID; ' +
        'CREATE INDEX IF NOT EXISTS study_comicai_jobs_book ON study_comicai_jobs(folder, filename, section_key, job_order DESC)',
      );
    },
    async add(link: Omit<ComicAiLink, 'imported'>, connection: PoolClient) {
      const { rows } = await connection.query<ComicAiLink>(
        'INSERT INTO study_comicai_jobs(id, folder, filename, section_key, section, url, language, revision, source, kind, set_name) ' +
        'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ' + columns,
        [link.id, link.folder, link.filename, link.key, link.section, link.url, link.language, link.revision, link.source, link.kind, link.setName],
      );
      return rows[0]!;
    },
    async latest(book: ComicBook, connection: PoolClient | Pool = db) {
      const { rows } = await connection.query<ComicAiLink>(
        'SELECT ' + columns + ' FROM study_comicai_jobs WHERE (folder, filename, section_key) = ($1,$2,$3) ' +
        'ORDER BY job_order DESC LIMIT 1', [book.folder, book.filename, book.key],
      );
      return rows[0] ?? null;
    },
    async list(url: string, ids: string[], includeLatest: boolean) {
      if (!includeLatest && !ids.length) return [];
      // Newer jobs on any endpoint, including imported jobs, supersede older ones.
      // Compare against the maximum so all jobs tied for latest remain eligible.
      const query = includeLatest
        ? `SELECT ${columns} FROM (
             SELECT *, max(job_order) OVER (PARTITION BY folder, filename, section_key) AS latest
             FROM study_comicai_jobs
           ) j WHERE url=$1 AND (id=ANY($2::uuid[]) OR (NOT imported AND job_order=latest))`
        : `SELECT ${columns} FROM study_comicai_jobs WHERE url=$1 AND id=ANY($2::uuid[])`;
      const { rows } = await db.query<ComicAiLink>(`${query} ORDER BY job_order DESC LIMIT 100`, [url, ids]);
      return rows;
    },
    async byId(id: string, connection: PoolClient | Pool = db) {
      const { rows } = await connection.query<ComicAiLink>('SELECT ' + columns + ' FROM study_comicai_jobs WHERE id=$1', [id]);
      return rows[0] ?? null;
    },
    async imported(id: string, connection: PoolClient, revision: string) {
      await connection.query('UPDATE study_comicai_jobs SET imported=TRUE, published_revision=$2 WHERE id=$1', [id, revision]);
    },
    async clear(book: ComicBook, connection: PoolClient) {
      await connection.query('DELETE FROM study_comicai_jobs WHERE (folder, filename, section_key) = ($1,$2,$3)',
        [book.folder, book.filename, book.key]);
    },
  };
}
