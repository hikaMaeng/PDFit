import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ChildProcess } from 'node:child_process';
import type { Pool } from 'pg';

export interface LegacyRestoreOptions {
  archivePath: string;
  sha256: string;
  connection: { host?: string; port?: number; user?: string; password?: string };
  postgresBin?: string;
  beforeActivate?: (target: { database: string; accountId: string; owner: string }) => Promise<void>;
}

const migrationTable = 'pdfit_migration.legacy_archive';

function processStatus(child: ChildProcess, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error(name + ' could not start')));
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(name + ' failed (exit ' + code + ')')));
  });
}

function postgresEnvironment(options: LegacyRestoreOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('PG')) env[key] = value;
  }
  const { host, port, user, password } = options.connection;
  if (host) env.PGHOST = host;
  if (port) env.PGPORT = String(port);
  if (user) env.PGUSER = user;
  if (password) env.PGPASSWORD = password;
  return env;
}

async function archiveWasRestored(pool: Pool, digest: string): Promise<boolean> {
  const marker = await pool.query<{ marker: string | null }>('SELECT to_regclass($1) AS marker', [migrationTable]);
  if (!marker.rows[0].marker) return false;
  const existing = await pool.query<{ sha256: string }>('SELECT sha256 FROM ' + migrationTable);
  if (existing.rows.length !== 1 || existing.rows[0].sha256 !== digest) {
    throw new Error('Account already contains a different legacy snapshot');
  }
  return true;
}

export async function restoreLegacyArchive(pool: Pool, database: string, options: LegacyRestoreOptions): Promise<void> {
  if (!/^pdfit_a_[0-9a-f]{40}$/.test(database) || !/^[0-9a-f]{64}$/.test(options.sha256)) {
    throw new Error('Invalid legacy migration destination or archive fingerprint');
  }
  if (await archiveWasRestored(pool, options.sha256)) return;
  const nonempty = await pool.query<{ nonempty: boolean }>(
    `SELECT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
      OR EXISTS (SELECT FROM pg_namespace WHERE nspname = 'pdfit_migration') AS nonempty`,
  );
  if (nonempty.rows[0].nonempty) throw new Error('Legacy restore requires a new account database');

  const identity = await pool.query<{ system_id: string }>('SELECT system_identifier::text AS system_id FROM pg_control_system()');
  const systemId = identity.rows[0].system_id;
  if (!/^[0-9]+$/.test(systemId)) throw new Error('Invalid account database cluster identity');

  const archivePath = path.resolve(options.archivePath);
  if (!(await lstat(archivePath)).isFile()) throw new Error('Legacy archive must be a regular file');
  const archive = await open(archivePath, 'r');

  try {
    const hash = createHash('sha256');
    for await (const chunk of archive.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
    if (hash.digest('hex') !== options.sha256) throw new Error('Legacy archive fingerprint does not match');

    const binary = (name: string) => options.postgresBin ? path.join(options.postgresBin, name) : name;
    const dump = spawn(binary('pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', '--file=-'], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const sql = spawn(binary('psql'), [
      '--no-psqlrc', '--no-password', '--set=ON_ERROR_STOP=1', '--single-transaction',
      '--dbname=' + database, '--file=-',
    ], { env: postgresEnvironment(options), stdio: ['pipe', 'ignore', 'ignore'] });
    const dumpStatus = processStatus(dump, 'pg_restore');
    const sqlStatus = processStatus(sql, 'psql');
    const guard = "DO $$ BEGIN IF current_database() <> '" + database +
      "' OR (SELECT system_identifier::text FROM pg_control_system()) <> '" + systemId +
      "' THEN RAISE EXCEPTION 'Unexpected restore destination'; END IF; END $$;\n";
    sql.stdin.write(guard);
    const restoreHash = createHash('sha256');
    const verifyArchive = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        restoreHash.update(chunk);
        done(null, chunk);
      },
    });
    const input = pipeline(archive.createReadStream({ start: 0, autoClose: false }), verifyArchive, dump.stdin);
    const output = pipeline(dump.stdout, sql.stdin, { end: false });
    const transfers = Promise.all([input, output, dumpStatus]);
    try {
      // Hold psql's input until pg_restore has completed, so a partial script cannot commit.
      await Promise.race([transfers, sqlStatus.then(() => { throw new Error('Legacy restore closed early'); })]);
      if (restoreHash.digest('hex') !== options.sha256) throw new Error('Legacy archive changed while restoring');
      sql.stdin.end("\nCREATE SCHEMA pdfit_migration;\nCREATE TABLE " + migrationTable +
        " (sha256 text PRIMARY KEY);\nINSERT INTO " + migrationTable + " VALUES ('" + options.sha256 + "');\n");
      await sqlStatus;
    } catch (error) {
      dump.kill();
      sql.kill();
      await Promise.allSettled([transfers, sqlStatus]);
      throw error;
    }
    if (!await archiveWasRestored(pool, options.sha256)) throw new Error('Legacy restore marker is missing');
  } finally {
    await archive.close();
  }
}
