import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { ComicBook, ComicError, ComicJob, ComicSection, ComicStoryboard, EducationSettings } from '../../common/protocol/study-comic/index.js';
import { ComicFailure } from './source.js';

export type ComicJobInput = {
  book: ComicBook;
  section: ComicSection;
  version: string;
  source: string;
  revision: string | null;
  language: string;
  settings: EducationSettings | null;
};
type Stage = 'script' | 'images';
type ClaimedJob = ComicJobInput & { id: string; done: number; total: number; images: Buffer[] };
type Publication = { storyboard: ComicStoryboard; images: Buffer[] };

const columns = `id, filename AS "bookTitle", section, phase, running, script_skipped AS "scriptSkipped", done, total, error`;
const active = `phase IN ('script','images')`;
const workerLock = { script: 51893521, images: 51893522 };

export function createStudyComicJobs(db: Pool, save: (book: ComicBook, previous: string | null, source: string,
  draft: ComicStoryboard, publication?: Publication, connection?: PoolClient) => Promise<string | null>) {
  async function transaction<T>(client: PoolClient, work: () => Promise<T>) {
    await client.query('BEGIN');
    try {
      const result = await work();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  async function guard<T>(book: ComicBook, work: (client: PoolClient) => Promise<T>) {
    const client = await db.connect();
    try {
      return await transaction(client, async () => {
        const key = [book.folder, book.filename, book.key];
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7519))', [JSON.stringify(key)]);
        const result = await client.query(`SELECT 1 FROM study_comic_jobs WHERE folder=$1 AND filename=$2 AND section_key=$3 AND ${active}`, key);
        if (result.rowCount) throw new ComicFailure('busy');
        return work(client);
      });
    } finally { client.release(); }
  }

  async function lockActive(client: PoolClient, id: string, stage: Stage) {
    const row = await client.query('SELECT 1 FROM study_comic_jobs WHERE id=$1 AND phase=$2 AND running FOR UPDATE', [id, stage]);
    return row.rowCount === 1;
  }

  return {
    async ensureSchema() {
      await db.query(`
        CREATE TABLE IF NOT EXISTS study_comic_jobs (
          id UUID PRIMARY KEY, folder TEXT NOT NULL, filename TEXT NOT NULL, section_key TEXT NOT NULL,
          section JSONB NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, revision UUID,
          language TEXT NOT NULL, settings JSONB, phase TEXT NOT NULL, running BOOLEAN NOT NULL DEFAULT FALSE,
          script_skipped BOOLEAN NOT NULL, done INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
          error TEXT, images BYTEA[] NOT NULL DEFAULT '{}', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS study_comic_jobs_one_active_section
          ON study_comic_jobs(folder, filename, section_key) WHERE ${active};
        CREATE INDEX IF NOT EXISTS study_comic_jobs_ready
          ON study_comic_jobs(phase, updated_at, id) WHERE ${active};
        CREATE INDEX IF NOT EXISTS study_comic_jobs_latest
          ON study_comic_jobs(folder, filename, section_key, created_at DESC);
      `);
    },

    guard,

    async latest({ folder, filename, key }: ComicBook) {
      const { rows } = await db.query<ComicJob>(`SELECT ${columns} FROM study_comic_jobs
        WHERE folder=$1 AND filename=$2 AND section_key=$3 ORDER BY created_at DESC, id DESC LIMIT 1`, [folder, filename, key]);
      return rows[0] ?? null;
    },

    async list(ids: string[], includeActive = false) {
      const { rows } = await db.query<ComicJob>(`SELECT ${columns} FROM study_comic_jobs
        WHERE id=ANY($1::uuid[]) OR ($2 AND ${active}) ORDER BY created_at, id`, [ids, includeActive]);
      return rows;
    },

    enqueue(input: ComicJobInput, edited?: ComicStoryboard) {
      const { book, section, version, source, revision, language, settings } = input;
      return guard(book, async (client) => {
        const current = await client.query<{ revision: string }>('SELECT revision FROM study_comics WHERE folder=$1 AND filename=$2 AND section_key=$3',
          [book.folder, book.filename, book.key]);
        if ((current.rows[0]?.revision ?? null) !== revision) throw new ComicFailure('changed');
        const prepared = edited ? await save(book, revision, source, edited, undefined, client) : revision;
        if (edited && !prepared) throw new ComicFailure('changed');
        const { rows } = await client.query<ComicJob>(`INSERT INTO study_comic_jobs
          (id,folder,filename,section_key,section,version,source,revision,language,settings,phase,script_skipped,total)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${columns}`,
        [randomUUID(), book.folder, book.filename, book.key, section, version, source, prepared, language, settings,
          edited ? 'images' : 'script', Boolean(edited), edited?.panels.length ?? 0]);
        return rows[0];
      });
    },

    async cancel(id: string) {
      const { rows } = await db.query<ComicJob>(`UPDATE study_comic_jobs SET phase='cancelled', running=FALSE,
        settings=NULL, images='{}', updated_at=now() WHERE id=$1 AND ${active} RETURNING ${columns}`, [id]);
      return rows[0] ?? null;
    },

    async run(stage: Stage, handle: (job: ClaimedJob, client: PoolClient) => Promise<void>): Promise<'busy' | 'idle' | 'worked'> {
      const client = await db.connect();
      let locked = false;
      let reusable = true;
      const disconnect = () => { reusable = false; };
      client.on('error', disconnect);
      try {
        const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [workerLock[stage]]);
        locked = rows[0].locked;
        if (!locked) return 'busy';
        // A previous process lost its connection. An image request with no response may have been accepted upstream.
        if (stage === 'script') await client.query("UPDATE study_comic_jobs SET running=FALSE WHERE phase='script' AND running");
        else await client.query("UPDATE study_comic_jobs SET phase='failed', running=FALSE, error='image', images='{}', updated_at=now() WHERE phase='images' AND running");
        const { rows: pending } = await client.query<Omit<ClaimedJob, 'book'> & { folder: string; filename: string; key: string }>(
          `UPDATE study_comic_jobs SET running=TRUE WHERE id = (
            SELECT id FROM study_comic_jobs WHERE phase=$1 AND NOT running ORDER BY updated_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id,folder,filename,section_key AS key,section,version,source,revision,language,settings,done,total,images`, [stage]);
        const row = pending[0];
        if (!row) return 'idle';
        const { folder, filename, key, ...job } = row;
        await handle({ ...job, book: { folder, filename, key } }, client);
        return 'worked';
      } catch (error) {
        reusable = false;
        throw error;
      } finally {
        try {
          if (locked && reusable) await client.query('SELECT pg_advisory_unlock($1)', [workerLock[stage]]);
        } catch { reusable = false; }
        client.removeListener('error', disconnect);
        client.release(!reusable);
      }
    },

    finishScript(client: PoolClient, job: ClaimedJob, draft: ComicStoryboard) {
      return transaction(client, async () => {
        if (!await lockActive(client, job.id, 'script')) return;
        const revision = await save(job.book, job.revision, job.source, draft, undefined, client);
        if (!revision) throw new ComicFailure('changed');
        await client.query(`UPDATE study_comic_jobs SET phase='images', running=FALSE, settings=NULL, revision=$2,
          total=$3, updated_at=now() WHERE id=$1`, [job.id, revision, draft.panels.length]);
      });
    },

    finishImage(client: PoolClient, job: ClaimedJob, draft: ComicStoryboard, image: Buffer) {
      return transaction(client, async () => {
        if (!await lockActive(client, job.id, 'images')) return;
        if (job.done + 1 < job.total) {
          await client.query(`UPDATE study_comic_jobs SET running=FALSE, images=array_append(images,$2::bytea),
            done=done+1, updated_at=now() WHERE id=$1`, [job.id, image]);
          return;
        }
        const revision = await save(job.book, job.revision, job.source, draft, { storyboard: draft, images: [...job.images, image] }, client);
        if (!revision) throw new ComicFailure('changed');
        await client.query("UPDATE study_comic_jobs SET phase='done', running=FALSE, done=total, images='{}', updated_at=now() WHERE id=$1", [job.id]);
      });
    },

    async fail(client: PoolClient, id: string, stage: Stage, error: ComicError) {
      await client.query(`UPDATE study_comic_jobs SET phase='failed', running=FALSE, error=$3, images='{}', settings=NULL,
        updated_at=now() WHERE id=$1 AND phase=$2 AND running`, [id, stage, error]);
    },

    async clearHistory({ folder, filename, key }: ComicBook, client: PoolClient) {
      await client.query(`DELETE FROM study_comic_jobs WHERE folder=$1 AND filename=$2 AND section_key=$3 AND NOT (${active})`, [folder, filename, key]);
    },
  };
}
