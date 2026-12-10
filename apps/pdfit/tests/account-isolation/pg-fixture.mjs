import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const exec = promisify(execFile);
const database = 'pdfit_isolation_test';

async function docker(args, options = {}) {
  const { stdout } = await exec('docker', args, { windowsHide: true, ...options });
  return stdout.trim();
}

export async function createJournalFixturePool({ pool, connection, database }) {
  const role = 'proof_journal';
  const password = randomBytes(24).toString('hex');
  await pool.query('CREATE ROLE ' + role + ' LOGIN PASSWORD ' + pg.escapeLiteral(password));
  await pool.query('GRANT CONNECT ON DATABASE ' + pg.escapeIdentifier(database) + ' TO ' + role);
  await pool.query('GRANT USAGE ON SCHEMA public TO ' + role);
  await pool.query('GRANT SELECT, INSERT, UPDATE ON public.shared_folder_roots, public.shared_folder_operations, public.shared_folder_changes TO ' + role);
  return new pg.Pool({ ...connection, database, user: role, password, max: 4 });
}

export async function startPostgresFixture() {
  const endpoint = !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST
    ? process.env.DOCKER_HOST
    : await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^(?:unix:\/\/|npipe:\/\/\/\/\.\/|tcp:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+$)/.test(endpoint)) {
    throw new Error('Use a local Docker engine for the isolation fixture.');
  }
  const id = randomUUID();
  const name = 'pdfit-account-proof-' + id;
  const label = 'io.pdfit.account-proof=' + id;
  const password = randomBytes(24).toString('hex');
  let pool;
  async function close() {
    try {
      if (pool) await pool.end();
    } finally {
      const owned = await docker(['ps', '-aq', '--no-trunc', '--filter', 'label=' + label, '--filter', 'name=^/' + name + '$']);
      if (owned) await docker(['rm', '--force', '--volumes', owned]);
    }
  }

  try {
    await docker([
      'run', '--detach', '--name', name, '--label', label,
      '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_PASSWORD',
      '--env', 'POSTGRES_DB=' + database, 'pgvector/pgvector:pg17',
    ], { env: { ...process.env, POSTGRES_PASSWORD: password } });
    const address = await docker(['port', name, '5432/tcp']);
    if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Unexpected PostgreSQL fixture bind.');
    const connection = { host: '127.0.0.1', port: Number(address.split(':')[1]) };
    const connectAdmin = (name = database) => new pg.Pool({
      ...connection, user: 'postgres', password, database: name, connectionTimeoutMillis: 1000,
    });
    pool = connectAdmin();
    let lastError;
    for (let attempt = 0; attempt < 35; attempt += 1) {
      try {
        await pool.query('SELECT 1');
        return { name, label, pool, connection, database, connectAdmin, close };
      } catch (error) {
        lastError = error;
        await delay(500);
      }
    }
    throw new Error('PostgreSQL fixture startup timed out', { cause: lastError });
  } catch (error) {
    await close();
    throw error;
  }
}