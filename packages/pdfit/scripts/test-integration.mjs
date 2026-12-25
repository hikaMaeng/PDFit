import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';

const exec = promisify(execFile);
const image = 'pgvector/pgvector:pg17';
const database = 'pdfit_integration';
const runId = randomUUID();
const container = `pdfit-integration-${runId}`;
const label = `io.pdfit.integration-run=${runId}`;

async function docker(args, options = {}) {
  const { stdout } = await exec('docker', args, { windowsHide: true, ...options });
  return stdout.trim();
}

async function discoverTests(directoryUrl, variable) {
  const directory = fileURLToPath(new URL(directoryUrl, import.meta.url));
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.test.mjs')) continue;
    const file = join(directory, entry.name);
    const source = await readFile(file, 'utf8');
    if (!source.includes(variable)) continue;
    if (/connect\s*:\s*async\s*\(\s*\)\s*=>\s*client\b/.test(source) && /await\s+\w+\.connect\(/.test(source)) {
      throw new Error('Use schemaPool(t) instead of returning a borrowed client from connect(): ' + file);
    }
    files.push(file);
  }
  if (files.length === 0) throw new Error(`No tests reference ${variable} in ${directory}`);
  return files.sort();
}

async function initializeDatabase(connectionString, signal) {
  let lastError;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    signal.throwIfAborted();
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 1000, query_timeout: 5000 });
    try {
      await client.connect();
    } catch (error) {
      lastError = error;
      await client.end();
      await delay(500, undefined, { signal });
      continue;
    }

    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
      await client.query('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public');
      const { rows: [settings] } = await client.query(`
        SELECT current_setting('server_version') AS version, datcollate AS collation
        FROM pg_database WHERE datname = current_database()
      `);
      console.log(`[test:integration] PostgreSQL ${settings.version} (${settings.collation})`);
      return;
    } finally {
      await client.end();
    }
  }
  throw new Error('The temporary PostgreSQL server did not become ready', { cause: lastError });
}

async function runTests(files, connectionString, signal) {
  process.env.PDFIT_TEST_DATABASE_URL = connectionString;
  process.env.FREE_DRIVE_TEST_DATABASE_URL = connectionString;
  delete process.env.PDFIT_TEST_STORE_MODULE;

  console.log(`[test:integration] Running PostgreSQL tests in ${files.length} files`);
  const tests = run({ files, concurrency: 1, signal });
  let summary;
  tests.on('test:summary', (result) => {
    if (!result.file) summary = result;
  });
  for await (const output of tests.compose(new spec())) {
    process.stdout.write(output);
  }
  signal.throwIfAborted();

  const counts = summary?.counts;
  if (!summary?.success || !counts?.tests || counts.failed || counts.cancelled || counts.skipped || counts.todo) {
    throw new Error('The PostgreSQL suite must run and pass every test');
  }
}

const controller = new AbortController();
const interrupts = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
if (process.platform === 'win32') interrupts.SIGBREAK = 149;
let interrupted = false;
const handlers = Object.entries(interrupts).map(([signal, code]) => {
  const handler = () => {
    interrupted = true;
    process.exitCode = code;
    controller.abort(new Error(`Received ${signal}`));
  };
  process.on(signal, handler);
  return [signal, handler];
});

let startupAttempted = false;
try {
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 10)) {
    throw new Error('The integration runner requires Node.js 22.10 or later');
  }
  const bot2Files = await discoverTests('../../pdfit-bot2/tests/', 'PDFIT_TEST_DATABASE_URL');
  const librarianFiles = await discoverTests('../../pdfit-librarian/tests/', 'PDFIT_TEST_DATABASE_URL');
  const files = process.argv.includes('--bot2') ? bot2Files : process.argv.includes('--librarian') ? librarianFiles : [
    ...await discoverTests('../tests/', 'PDFIT_TEST_DATABASE_URL'),
    ...await discoverTests('../../../apps/pdfit/tests/', 'FREE_DRIVE_TEST_DATABASE_URL'),
    ...bot2Files,
    ...librarianFiles,
  ];
  const endpoint = !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST
    ? process.env.DOCKER_HOST
    : await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^(?:unix:\/\/|npipe:\/\/\/\/\.\/|tcp:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+$)/.test(endpoint)) {
    throw new Error('Use a local Docker engine for the loopback PostgreSQL integration tests');
  }
  controller.signal.throwIfAborted();
  const password = randomBytes(24).toString('hex');
  startupAttempted = true;
  await docker([
    'run', '--detach', '--name', container, '--label', label,
    '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_PASSWORD',
    '--env', 'POSTGRES_INITDB_ARGS=--locale=C.UTF-8',
    '--env', `POSTGRES_DB=${database}`,
    image,
  ], { env: { ...process.env, POSTGRES_PASSWORD: password } });
  controller.signal.throwIfAborted();

  const address = await docker(['port', container, '5432/tcp']);
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Docker did not publish a loopback PostgreSQL port');
  const connectionString = `postgresql://postgres:${password}@${address}/${database}?sslmode=disable`;
  await initializeDatabase(connectionString, controller.signal);
  await runTests(files, connectionString, controller.signal);
} catch (error) {
  if (!interrupted) process.exitCode = 1;
  console.error('[test:integration]', error);
} finally {
  try {
    if (startupAttempted) {
      const ids = await docker(['ps', '--all', '--quiet', '--no-trunc', '--filter', `label=${label}`]);
      if (ids) await docker(['rm', '--force', '--volumes', ...ids.split(/\s+/)]);
    }
  } catch (error) {
    if (!interrupted) process.exitCode = 1;
    console.error(`[test:integration] Could not remove ${container}`, error);
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}
