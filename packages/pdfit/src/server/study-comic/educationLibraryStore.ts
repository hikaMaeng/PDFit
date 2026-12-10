import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  ComicAiSet, EducationSet, EducationSetSnapshot, EpisodeDraft, EpisodeGeneration, EpisodeGenerationProgress, PreparedEpisode,
} from '../../common/protocol/study-comic/education.js';
import { episodeFitsSet, titleKey } from './educationLibraryValidation.js';

type GenerationRow = EpisodeGeneration & { setId: string; url: string };
type GenerationUpdate = Pick<EpisodeGeneration, 'status' | 'progress' | 'issue'>;
type Db = Pool | PoolClient;
export class EducationLibraryError extends Error {
  constructor(readonly code: 'invalid' | 'missing' | 'busy' | 'comicai' | 'comicaiConnection' | 'educationLlm') { super(code); }
}

export function createEducationLibraryStore(db: Pool) {
  async function snapshot(id: string, connection: Db = db): Promise<EducationSetSnapshot | null> {
    const { rows: [row] } = await connection.query<EducationSetSnapshot>(`
      SELECT body AS set, revision, COALESCE(
        (SELECT jsonb_agg(body || jsonb_build_object('id', id) ORDER BY position)
          FROM study_education_episodes WHERE set_id=s.id), '[]'::jsonb) AS episodes
      FROM study_education_sets s WHERE id=$1`, [id]);
    return row ?? null;
  }
  async function guard<T>(id: string, work: (connection: PoolClient, current: EducationSetSnapshot) => Promise<T>): Promise<T> {
    const connection = await db.connect();
    try {
      await connection.query('BEGIN');
      const { rowCount } = await connection.query('SELECT id FROM study_education_sets WHERE id=$1 FOR UPDATE', [id]);
      if (!rowCount) throw new EducationLibraryError('missing');
      const current = (await snapshot(id, connection))!;
      const result = await work(connection, current);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
  }
  async function writeEpisode(connection: Db, setId: string, draft: EpisodeDraft, id: string = randomUUID(), update = false) {
    const result = await connection.query(update
      ? 'UPDATE study_education_episodes SET body=$3 WHERE id=$1 AND set_id=$2'
      : 'INSERT INTO study_education_episodes (id,set_id,body) VALUES ($1,$2,$3)', [id, setId, JSON.stringify(draft)]);
    if (!result.rowCount) throw new EducationLibraryError('missing');
    return id;
  }
  async function generation(setId: string, connection: Db = db): Promise<GenerationRow | null> {
    const { rows: [row] } = await connection.query<GenerationRow>(`
      SELECT id, set_id AS "setId", url, requested::float8 AS requested, imported_count::float8 AS count, status, progress, issue
      FROM study_episode_generations WHERE set_id=$1`, [setId]);
    return row ?? null;
  }
  async function putGeneration(connection: Db, row: GenerationRow) {
    await connection.query(`INSERT INTO study_episode_generations (id,set_id,url,requested,status,imported_count,progress,issue)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (set_id) DO UPDATE SET
      id=EXCLUDED.id, url=EXCLUDED.url, requested=EXCLUDED.requested, status=EXCLUDED.status, imported_count=EXCLUDED.imported_count,
      progress=EXCLUDED.progress, issue=EXCLUDED.issue`,
      [row.id, row.setId, row.url, row.requested, row.status, row.count ?? null, row.progress ?? null, row.issue ?? null]);
    return row;
  }
  return {
    async ensureSchema(connection: Db = db) {
      await connection.query(`
        CREATE TABLE IF NOT EXISTS study_education_sets (
          id UUID PRIMARY KEY, revision UUID NOT NULL, body JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS study_education_episodes (
          id UUID PRIMARY KEY, set_id UUID NOT NULL REFERENCES study_education_sets(id) ON DELETE CASCADE,
          position BIGINT GENERATED ALWAYS AS IDENTITY, body JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS study_education_episodes_set ON study_education_episodes(set_id,position);
        CREATE TABLE IF NOT EXISTS study_episode_generations (
          set_id UUID PRIMARY KEY REFERENCES study_education_sets(id) ON DELETE CASCADE,
          id UUID NOT NULL, url TEXT NOT NULL, requested BIGINT NOT NULL, status TEXT NOT NULL, imported_count BIGINT
        );
        ALTER TABLE study_episode_generations ADD COLUMN IF NOT EXISTS progress JSONB;
        ALTER TABLE study_episode_generations ADD COLUMN IF NOT EXISTS issue JSONB;
      `);
    },
    async list(): Promise<ComicAiSet[]> {
      const { rows } = await db.query<ComicAiSet>(`SELECT s.id, s.body->>'name' AS name,
        (SELECT COUNT(*)::int FROM study_education_episodes WHERE set_id=s.id) AS "episodeCount"
        FROM study_education_sets s ORDER BY name,s.id`);
      return rows;
    },
    async hasPreparedEpisodes() {
      const { rows: [row] } = await db.query<{ ready: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM study_education_episodes) AS ready',
      );
      return row.ready;
    },
    snapshot,
    async create(set: EducationSet) {
      const id = randomUUID();
      const revision = randomUUID();
      await db.query('INSERT INTO study_education_sets VALUES ($1,$2,$3)', [id, revision, JSON.stringify(set)]);
      return { id, revision };
    },
    update(id: string, revision: string, set: EducationSet) {
      return guard(id, async (connection, current) => {
        if (current.revision !== revision) throw new EducationLibraryError('busy');
        if (current.episodes.some(episode => !episodeFitsSet(episode, set))) throw new EducationLibraryError('invalid');
        const nextRevision = randomUUID();
        await connection.query('UPDATE study_education_sets SET body=$2, revision=$3 WHERE id=$1', [id, JSON.stringify(set), nextRevision]);
        return { id, revision: nextRevision };
      });
    },
    rename(id: string, revision: string, name: string) {
      return guard(id, async (connection, current) => {
        if (current.revision !== revision) throw new EducationLibraryError('busy');
        const nextRevision = randomUUID();
        await connection.query(`UPDATE study_education_sets SET body=jsonb_set(body, '{name}', to_jsonb($2::text)),
          revision=$3 WHERE id=$1`, [id, name, nextRevision]);
        return { id, revision: nextRevision };
      });
    },
    remove(id: string) {
      return guard(id, async connection => {
        const active = await generation(id, connection);
        if (active?.status === 'queued' || active?.status === 'running') throw new EducationLibraryError('busy');
        await connection.query('DELETE FROM study_education_sets WHERE id=$1', [id]);
      });
    },
    saveEpisode(setId: string, draft: EpisodeDraft, id?: string) {
      return guard(setId, async (connection, current) => {
        if (!episodeFitsSet(draft, current.set) || current.episodes.some(episode => episode.id !== id && titleKey(episode.title) === titleKey(draft.title))) {
          throw new EducationLibraryError('invalid');
        }
        const { outline: _supplied, ...story } = draft;
        const outline = current.episodes.find(episode => episode.id === id)?.outline;
        return writeEpisode(connection, setId, { ...story, ...(outline && { outline }) }, id, id !== undefined);
      });
    },
    removeEpisode(setId: string, id: string) {
      return guard(setId, async connection => {
        const result = await connection.query('DELETE FROM study_education_episodes WHERE id=$1 AND set_id=$2', [id, setId]);
        if (!result.rowCount) throw new EducationLibraryError('missing');
      });
    },
    generation,
    async pendingGenerations() {
      const { rows } = await db.query<{ id: string }>(
        "SELECT set_id AS id FROM study_episode_generations WHERE status IN ('queued','running')",
      );
      return rows;
    },
    changeGeneration(setId: string, work: (stored: GenerationRow | null, snapshot: EducationSetSnapshot) => Promise<GenerationRow>) {
      return guard(setId, async (connection, current) => {
        const next = await work(await generation(setId, connection), current);
        return putGeneration(connection, next);
      });
    },
    finishGeneration(observed: GenerationRow, update: GenerationUpdate, drafts?: PreparedEpisode[], reportSaving = false) {
      const { setId, id } = observed;
      return guard(setId, async (connection, current) => {
        const stored = await generation(setId, connection);
        if (!stored) throw new EducationLibraryError('missing');
        if (stored.id !== id) return stored;
        if (stored.status !== 'queued' && stored.status !== 'running') return stored;
        if (update.status !== 'succeeded') {
          const polling = update.status === 'queued' || update.status === 'running';
          if (polling && (stored.status !== observed.status || stored.progress?.phase === 'saving' ||
              JSON.stringify(stored.progress) !== JSON.stringify(observed.progress) ||
              JSON.stringify(stored.issue) !== JSON.stringify(observed.issue))) return stored;
          return putGeneration(connection, { ...stored, ...update, progress: update.progress ?? stored.progress });
        }
        const progress: EpisodeGenerationProgress = {
          phase: 'saving',
          completed: drafts?.length === stored.requested ? stored.requested : update.progress?.completed,
        };
        if (reportSaving && stored.progress?.phase !== 'saving') {
          return putGeneration(connection, { ...stored, status: 'running', progress, issue: null });
        }
        const titles = new Set(current.episodes.map(episode => titleKey(episode.title)));
        if (!drafts || drafts.length !== stored.requested || drafts.some(draft => {
          const key = titleKey(draft.title);
          if (titles.has(key) || !episodeFitsSet(draft, current.set)) return true;
          titles.add(key);
          return false;
        })) return putGeneration(connection, { ...stored, status: 'failed', progress, issue: { code: 'invalidResults' } });
        for (const { id: _remote, ...draft } of drafts) await writeEpisode(connection, setId, draft);
        return putGeneration(connection, { ...stored, status: 'succeeded', count: drafts.length, progress, issue: null });
      });
    },
  };
}
