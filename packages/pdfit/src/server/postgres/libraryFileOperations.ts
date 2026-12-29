import { forgetBookstoreCache } from './retirement.js';
import { inTransaction } from './transaction.js';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { RenamedPdf } from '../../common/protocol/file-rename/index.js';
import type { LibraryFileOperation, LibraryFileOperationStore, LibraryFileRef } from '../../shared/libraryFileOperations.js';
import { titleChoseong } from '../../shared/choseong.js';
import { LibraryFileOperationError, touches } from '../services/libraryFileOperations.js';

export const libraryFileOperationsSchema = `
  CREATE TABLE IF NOT EXISTS library_file_operations (
    id UUID PRIMARY KEY,
    source_folder TEXT NOT NULL,
    source_filename TEXT NOT NULL,
    destination_folder TEXT,
    destination_filename TEXT,
    size BIGINT NOT NULL,
    modified_at TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error TEXT,
    CHECK ((destination_folder IS NULL) = (destination_filename IS NULL))
  );
  CREATE INDEX IF NOT EXISTS library_file_operations_deleting
    ON library_file_operations (source_folder, source_filename) WHERE destination_folder IS NULL;
  CREATE INDEX IF NOT EXISTS library_file_operations_destination ON library_file_operations (destination_folder, destination_filename);
`;

type Projection = {
  relocate(client: PoolClient, source: LibraryFileRef, folder: string, file: RenamedPdf): Promise<RenamedPdf>;
  purge(client: PoolClient, source: LibraryFileRef): Promise<void>;
};

function fromRow(row: Record<string, unknown>): LibraryFileOperation {
  return {
    id: String(row.id),
    source: { folder: String(row.source_folder), filename: String(row.source_filename) },
    destination: row.destination_folder === null ? null : { folder: String(row.destination_folder), filename: String(row.destination_filename) },
    size: Number(row.size), modifiedAt: String(row.modified_at),
    lastError: typeof row.last_error === 'string' ? row.last_error : undefined,
  };
}

async function list(client: Pool | PoolClient): Promise<LibraryFileOperation[]> {
  const { rows } = await client.query('SELECT * FROM library_file_operations ORDER BY created_at, id');
  return rows.map(fromRow);
}

async function book(client: PoolClient, ref: LibraryFileRef): Promise<RenamedPdf | undefined> {
  const { rows: [row] } = await client.query(`
    SELECT size, modified_at, clip_count, clip_count_revision FROM books WHERE (folder, filename) = ($1, $2)
  `, [ref.folder, ref.filename]);
  return row && {
    name: ref.filename, size: Number(row.size), modifiedAt: row.modified_at,
    clipCount: Number(row.clip_count), clipCountRevision: Number(row.clip_count_revision),
  };
}

const samePath = (left: LibraryFileRef, right: LibraryFileRef) => left.folder === right.folder && left.filename === right.filename;

export function createPostgresLibraryFileOperations(db: Pool, projection: Projection): LibraryFileOperationStore {
  function transaction<T>(work: (client: PoolClient) => Promise<T>) {
    return inTransaction(db, async client => {
      await client.query('LOCK TABLE library_file_operations IN SHARE ROW EXCLUSIVE MODE');
      return work(client);
    });
  }

  return {
    // Hold a session lock across the filesystem operation and its DB settlement.
    // A queued copy that outlived the original must also prove the row still exists.
    async claim(id) {
      const client = await db.connect();
      const key = 'library-file:' + id;
      try {
        const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held', [key]);
        if (!lock.held) { client.release(); return null; }
        const release = async () => {
          try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]); }
          catch { client.release(true); return; }
          client.release();
        };
        if ((await client.query('SELECT 1 FROM library_file_operations WHERE id=$1', [id])).rowCount) return release;
        await release();
        return null;
      } catch (error) { client.release(true); throw error; }
    },
    list: () => list(db),
    async findDestination({ folder, filename }) {
      const { rows: [row] } = await db.query(`
        SELECT * FROM library_file_operations WHERE (destination_folder, destination_filename) = ($1, $2)
      `, [folder, filename]);
      return row ? fromRow(row) : undefined;
    },
    async findForRead({ folder, filename }) {
      const { rows: [row] } = await db.query(`
        SELECT * FROM library_file_operations
        WHERE (destination_folder, destination_filename) = ($1, $2)
          OR ((source_folder, source_filename) = ($1, $2) AND destination_folder IS NULL)
      `, [folder, filename]);
      return row ? fromRow(row) : undefined;
    },
    enqueue: (source, destination) => transaction(async (client) => {
      const pending = await list(client);
      const repeated = pending.find((operation) => samePath(operation.source, source) && (
        destination ? operation.destination && samePath(operation.destination, destination) : operation.destination === null));
      if (repeated) return { operation: repeated, file: destination ? await book(client, destination) : undefined };
      if (pending.some((operation) => touches(operation, source) || (destination && touches(operation, destination)))) {
        throw new LibraryFileOperationError(409, 'A pending file operation is using this path.');
      }
      const current = await book(client, source);
      if (!current) {
        if (!destination) return { operation: null };
        throw new LibraryFileOperationError(404, 'The source PDF is not indexed.');
      }
      if (destination && samePath(source, destination)) return { operation: null, file: current };
      if (destination && await book(client, destination)) throw new LibraryFileOperationError(409, 'Destination file already exists.');

      const operation = { id: randomUUID(), source, destination, size: current.size, modifiedAt: current.modifiedAt };
      await client.query(`
        INSERT INTO library_file_operations (id, source_folder, source_filename, destination_folder, destination_filename, size, modified_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [operation.id, source.folder, source.filename, destination?.folder, destination?.filename, operation.size, operation.modifiedAt]);
      if (destination) {
        const file = await projection.relocate(client, source, destination.folder, { ...current, name: destination.filename });
        return { operation, file };
      }
      // Registration only hides the book. Keep its dependent rows until disk
      // confirms deletion, including across worker failures and process restarts.
      await client.query('UPDATE books SET available=false WHERE (folder,filename)=($1,$2)', [source.folder, source.filename]);
      return { operation };
    }),
    finish: (operation, outcome) => transaction(async (client) => {
      const result = await client.query('DELETE FROM library_file_operations WHERE id = $1', [operation.id]);
      if (!result.rowCount) return;
      const source = operation.source;
      if (outcome.status === 'applied') {
        if (!operation.destination) await projection.purge(client, source);
        else await forgetBookstoreCache(client, [source.filename]);
        return;
      }
      if (operation.destination) {
        const current = await book(client, operation.destination);
        if (!current) throw new Error('The pending destination row is missing.');
        const metadata = outcome.status === 'source-changed' ? outcome : current;
        await projection.relocate(client, operation.destination, source.folder, {
          name: source.filename, size: metadata.size, modifiedAt: metadata.modifiedAt,
        });
      } else if (outcome.status === 'source-changed') {
        await client.query(`
          INSERT INTO books (folder, filename, size, modified_at, title_choseong) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (folder, filename) DO UPDATE SET available=true, size = EXCLUDED.size, modified_at = EXCLUDED.modified_at
        `, [source.folder, source.filename, outcome.size, outcome.modifiedAt, titleChoseong(source.filename)]);
      }
    }),
    fail: async (id, message) => { await db.query('UPDATE library_file_operations SET last_error = $2 WHERE id = $1', [id, message.slice(0, 1000)]); },
  };
}
