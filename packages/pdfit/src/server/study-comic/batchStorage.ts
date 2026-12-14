import type { Pool, PoolClient } from 'pg';
import type { StudyBatch } from '../../common/protocol/study-comic/index.js';

const read = 'SELECT body FROM study_comic_batch WHERE singleton';
const handoffListeners = new WeakMap<Pool, () => void>();

export function onStudyBatchHandoff(db: Pool, wake: () => void) {
  handoffListeners.set(db, wake);
}

export function wakeStudyBatchAfterHandoff(db: Pool) {
  handoffListeners.get(db)?.();
}

// Both standalone queue updates and job admission must acquire the same lock
// before reading the batch. Job admission already holds the section lock.
export async function updateStudyBatch<T extends StudyBatch | null>(connection: PoolClient,
  edit: (current: StudyBatch | null, connection: PoolClient) => T | Promise<T>): Promise<T> {
  await connection.query('LOCK TABLE study_comic_batch IN SHARE ROW EXCLUSIVE MODE');
  const current = (await connection.query<{ body: StudyBatch }>(read)).rows[0]?.body ?? null;
  const before = JSON.stringify(current);
  const batch = await edit(current, connection);
  if (batch && before !== JSON.stringify(batch)) {
    if (current && current.id !== batch.id) {
      await connection.query('INSERT INTO study_comic_batch_history(id, body) VALUES ($1, $2::jsonb)', [current.id, before]);
    }
    batch.updatedAt = Date.now();
    await connection.query(`INSERT INTO study_comic_batch(singleton, body) VALUES (true,$1::jsonb)
      ON CONFLICT(singleton) DO UPDATE SET body = EXCLUDED.body`, [JSON.stringify(batch)]);
  }
  return batch;
}

export function batchStorage(db: Pool) {
  return {
    async get(): Promise<StudyBatch | null> {
      return (await db.query<{ body: StudyBatch }>(read)).rows[0]?.body ?? null;
    },
    async update<T extends StudyBatch | null>(edit: (current: StudyBatch | null, connection: PoolClient) => T | Promise<T>): Promise<T> {
      const connection = await db.connect();
      try {
        await connection.query('BEGIN');
        const batch = await updateStudyBatch(connection, edit);
        await connection.query('COMMIT');
        return batch;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
