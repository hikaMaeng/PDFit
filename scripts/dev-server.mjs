// Development server: the production dist layout on this PC, as a guest on another
// installation's database and library. See docs/15-development-server.md.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEV_PORT = 15293;
export const DEV_ORIGIN = 'http://127.0.0.1:' + DEV_PORT;

const repository = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const devRoot = path.join(repository, '.dev');
const envFile = path.join(devRoot, 'dev.env');
const pidFile = path.join(devRoot, 'server.pid');
const entry = path.join(repository, 'apps', 'pdfit', 'dist', 'server', 'index.js');

// The process serves this address only. A different value in dev.env is a mistake, not a choice.
const fixed = {
  SERVER_PORT: String(DEV_PORT),
  PDFIT_STANDALONE_PORT: String(DEV_PORT),
  PDFIT_LISTEN_HOST: '127.0.0.1',
  PDFIT_AUTH_ORIGIN: DEV_ORIGIN,
};
// Settings of the process that owns an installation. A development server never has them.
const ownerOnly = ['PDFIT_MAINTENANCE_PORT', 'PDFIT_MAINTENANCE_SOCKET', 'PDFIT_POSTGRES_ADMIN_PASSWORD_FILE',
  'PDFIT_POSTGRES_SOCKET', 'PDFIT_MIGRATE_BOOK_ROOT', 'PDFIT_LEGACY_DATA_ROOT'];
const inherited = /^(?:PDFIT_|PG|BOOKS_|BOOKMARKS_ROOT$|SERVER_PORT$|MAX_UPLOAD_MB$|POSTGRES_|DOTENV_)/i;

export function devEnvTemplate(root = devRoot) {
  return [
    '# PDFit development server. This file stays on this PC. See docs/15-development-server.md.',
    '# Shared with the installation under test: its library and its PostgreSQL.',
    'BOOKS_ROOT=',
    'BOOKS_ROOT_NAME=',
    'PGHOST=',
    'PGPORT=',
    '# Files of this PC only.',
    'PDFIT_ACCOUNT_DATA=' + path.join(root, 'account-data'),
    'PDFIT_GENERATED_ROOT=' + path.join(root, 'generated'),
    'PDFIT_REQUIRE_OWNER_BOOTSTRAP=1',
    '# Required with a PGHOST that is not this PC.',
    'PDFIT_BACKGROUND_TASKS=off',
    '',
  ].join('\n');
}

/** KEY=VALUE lines. Values are literal: a UNC path keeps its backslashes. */
export function parseEnvFile(text) {
  const values = {};
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) throw new Error('Unreadable line in dev.env: ' + line);
    values[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return values;
}

function inside(parent, target) {
  const relative = path.relative(parent, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Every reason this configuration must not start. Empty when it is safe. */
export function devEnvironmentProblems(values, root = devRoot) {
  const problems = [];
  for (const name of ['BOOKS_ROOT', 'PGHOST', 'PGPORT', 'PDFIT_ACCOUNT_DATA', 'PDFIT_GENERATED_ROOT']) {
    if (!values[name]) problems.push(name + ' is required.');
  }
  for (const name of ownerOnly) {
    if (values[name]) problems.push(name + ' belongs to the installation that owns the database. Remove it.');
  }
  for (const [name, value] of Object.entries(fixed)) {
    if (values[name] !== undefined && values[name] !== value) problems.push(name + ' must be ' + value + ' or absent.');
  }
  const remote = !!values.PGHOST && !['127.0.0.1', '::1', 'localhost'].includes(values.PGHOST);
  if (remote && values.PDFIT_BACKGROUND_TASKS !== 'off') {
    problems.push('PGHOST is another machine, so PDFIT_BACKGROUND_TASKS=off is required.');
  }
  if (remote && values.PDFIT_COMICAI_API_TOKEN) {
    problems.push('PDFIT_COMICAI_API_TOKEN must not be set next to a shared database.');
  }
  for (const name of ['PDFIT_ACCOUNT_DATA', 'PDFIT_GENERATED_ROOT']) {
    if (values[name] && !inside(root, path.resolve(root, values[name]))) problems.push(name + ' must be a folder inside ' + root + '.');
  }
  return problems;
}

/** The environment of the server process: this shell without PDFit settings, then dev.env, then the fixed address. */
export function devEnvironment(values, base = process.env, root = devRoot) {
  const env = {};
  for (const [name, value] of Object.entries(base)) if (!inherited.test(name)) env[name] = value;
  Object.assign(env, values, fixed);
  for (const name of ['PDFIT_ACCOUNT_DATA', 'PDFIT_GENERATED_ROOT']) env[name] = path.resolve(root, values[name]);
  // dotenv would otherwise read a .env beside the working directory.
  env.DOTENV_CONFIG_PATH = envFile;
  return env;
}

function fail(message) {
  console.error('[dev] ' + message);
  process.exit(1);
}

function commandLine(pid) {
  try {
    return process.platform === 'win32'
      ? execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' })
      : execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' });
  } catch { return ''; }
}

function runningServer() {
  if (!existsSync(pidFile)) return null;
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  // A recycled process id must never be signalled.
  const ours = Number.isSafeInteger(pid) && pid > 0
    && commandLine(pid).replaceAll('\\', '/').includes(entry.replaceAll('\\', '/'));
  if (!ours) rmSync(pidFile, { force: true });
  return ours ? pid : null;
}

function stop() {
  const pid = runningServer();
  if (!pid) { console.log('[dev] No development server is running.'); return; }
  process.kill(pid);
  rmSync(pidFile, { force: true });
  console.log('[dev] Stopped the development server (pid ' + pid + ').');
}

function portFree() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(DEV_PORT, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

function git(...args) {
  return execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
}

function build() {
  const turbo = path.join(repository, 'node_modules', 'turbo', 'bin', 'turbo');
  if (!existsSync(turbo)) fail('Dependencies are missing. Run npm ci first.');
  const result = spawnSync(process.execPath, [turbo, 'run', 'build', '--filter=@pdfit/pdfit', '--filter=@pdfit/bot2', '--filter=@pdfit/librarian', '--filter=pdfit'],
    { cwd: repository, stdio: 'inherit' });
  if (result.status !== 0) fail('Build failed. Nothing was started.');
}

async function main(args) {
  const unknown = args.filter(arg => !['--no-build', '--stop', '--check'].includes(arg));
  if (unknown.length) fail('Usage: npm run dev [-- --no-build | --check | --stop]');
  if (args.includes('--stop')) { stop(); return; }

  mkdirSync(devRoot, { recursive: true });
  if (!existsSync(envFile)) {
    writeFileSync(envFile, devEnvTemplate(), { flag: 'wx' });
    fail('Created ' + envFile + '. Fill in the library and database address, then run again.');
  }
  const values = parseEnvFile(readFileSync(envFile, 'utf8'));
  const problems = devEnvironmentProblems(values);
  if (problems.length) fail('Refusing to start:\n  - ' + problems.join('\n  - '));
  const env = devEnvironment(values);
  // The file holds the keys of the shared database. This script checks that it exists and never opens it.
  const runtimeFile = path.join(env.PDFIT_ACCOUNT_DATA, 'config', 'runtime.json');
  if (!existsSync(runtimeFile)) fail('Missing ' + runtimeFile + '. It is placed by hand and never committed.');

  const dirty = git('status', '--porcelain').split('\n').filter(Boolean).length;
  const release = JSON.parse(readFileSync(path.join(repository, 'apps', 'pdfit', 'package.json'), 'utf8'));
  console.log('[dev] PDFit ' + release.version + ' at ' + git('rev-parse', 'HEAD') + ' (' + git('rev-parse', '--abbrev-ref', 'HEAD') + ')'
    + (dirty ? ', ' + dirty + ' uncommitted paths' : ', clean'));
  console.log('[dev] database ' + env.PGHOST + ':' + env.PGPORT + ', library ' + env.BOOKS_ROOT
    + ', background tasks ' + (env.PDFIT_BACKGROUND_TASKS === 'off' ? 'off' : 'on'));
  if (args.includes('--check')) { console.log('[dev] Configuration accepted. Nothing was started.'); return; }

  if (runningServer()) fail('A development server is already running. Stop it with: npm run dev -- --stop');
  if (!await portFree()) fail('Port ' + DEV_PORT + ' is in use by another program.');
  if (!args.includes('--no-build')) build();
  if (!existsSync(entry)) fail('Missing ' + entry + '. Run without --no-build.');
  console.log('[dev] serving the build of ' + statSync(entry).mtime.toISOString());

  // The working directory has no .env, and relative paths never resolve into the checkout.
  const server = spawn(process.execPath, [entry], { cwd: devRoot, env, stdio: 'inherit' });
  writeFileSync(pidFile, String(server.pid));
  let closed = false;
  server.once('exit', (code, signal) => {
    closed = true;
    rmSync(pidFile, { force: true });
    process.exitCode = code ?? (signal ? 1 : 0);
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.once(signal, () => { server.kill(); });

  for (let attempt = 0; attempt < 120 && !closed; attempt++) {
    const healthy = await fetch(DEV_ORIGIN + '/health').then(response => response.ok, () => false);
    if (healthy) { console.log('[dev] ready at ' + DEV_ORIGIN); return; }
    await delay(500);
  }
  if (!closed) {
    server.kill();
    fail('The server did not answer ' + DEV_ORIGIN + '/health within a minute.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
