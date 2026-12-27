import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();

function walk(dir) {
  const entries = [];
  for (const name of readdirSync(dir)) {
    const target = path.join(dir, name);
    if (dir === path.join(root, 'apps') && name !== 'pdfit') continue;
    if (dir === path.join(root, 'packages') && !['pdfit', 'pdfit-bot2', 'pdfit-librarian'].includes(name)) continue;
    if (['.git', 'node_modules', 'dist', '.turbo'].includes(name)) continue;
    if (dir === root && ['.tmp', 'data', 'test', '.dev', '.codex'].includes(name)) continue;
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      continue;
    }
    if (stat.isDirectory()) {
      entries.push(...walk(target));
    } else {
      entries.push(target);
    }
  }
  return entries;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const requiredFiles = [
  'README.md',
  'docs/README.md',
  'docs/01-workspace-overview.md',
  'docs/02-architecture-and-boundaries.md',
  'docs/03-build-deploy-and-compose.md',
  'docs/04-runtime-contract.md',
  'docs/05-migration-and-data-contract.md',
  'docs/06-agent-guardrails.md',
  'docs/07-cutover-and-migration.md',
  'docs/08-verification-and-evidence.md',
  'packages/pdfit/README.md',
  'packages/pdfit/docs/overview.md',
  'packages/pdfit/docs/architecture.md',
  'packages/pdfit/docs/api.md',
  'packages/pdfit/docs/usage.md',
  'packages/pdfit/docs/constraints.md',
  'packages/pdfit/docs/internals.md',
  'packages/pdfit/docs/testing.md',
  'packages/pdfit-bot2/README.md',
  'docs/bot2-design.md',
  'packages/pdfit-librarian/README.md',
  'docs/16-library-agent-design.md',
  'apps/pdfit/README.md',
  'apps/pdfit/docs/overview.md',
  'apps/pdfit/docs/architecture.md',
  'apps/pdfit/docs/api.md',
  'apps/pdfit/docs/usage.md',
  'apps/pdfit/docs/constraints.md',
  'apps/pdfit/docs/internals.md',
  'apps/pdfit/docs/testing.md',
];

for (const file of requiredFiles) {
  assert(existsSync(path.join(root, file)), `Missing required file: ${file}`);
}

// See docs/08-verification-and-evidence.md#chrome-실증-테스트.
const standaloneBrowserTools = ['playwright', 'playwright-core', '@playwright/test', 'puppeteer', 'puppeteer-core', 'selenium-webdriver'];
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf-8'));
for (const dependency of standaloneBrowserTools) {
  assert(!Object.keys(lock.packages).some(entry => entry === `node_modules/${dependency}` || entry.endsWith(`/node_modules/${dependency}`)),
    `Use Google Chrome through Browser Use for runtime verification. Remove ${dependency} from the lockfile.`);
}

const imports = spawnSync(process.execPath, ['packages/pdfit/scripts/check-import-boundaries.mjs'], { cwd: root, encoding: 'utf-8' });
assert(imports.status === 0, imports.stderr || imports.stdout || 'PDFit import boundary check failed');
const bot2Imports = spawnSync(process.execPath, ['packages/pdfit-bot2/scripts/check-boundaries.mjs'], { cwd: root, encoding: 'utf-8' });
assert(bot2Imports.status === 0, bot2Imports.stderr || bot2Imports.stdout || 'Bot2 import boundary check failed');
const librarianImports = spawnSync(process.execPath, ['packages/pdfit-librarian/scripts/check-boundaries.mjs'], { cwd: root, encoding: 'utf-8' });
assert(librarianImports.status === 0, librarianImports.stderr || librarianImports.stdout || 'Librarian import boundary check failed');

const workspaces = ['apps/pdfit', 'packages/pdfit', 'packages/pdfit-bot2', 'packages/pdfit-librarian'];
for (const manifest of [JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')), lock.packages['']]) {
  assert(JSON.stringify(manifest.workspaces) === JSON.stringify(workspaces), 'Unexpected npm workspace list');
}
for (const args of [[], ['--profile', 'standalone']]) {
  const compose = spawnSync('docker', ['compose', ...args, 'config', '--format', 'json'], { cwd: root, encoding: 'utf-8' });
  assert(compose.status === 0, 'docker compose config failed');
  const { services } = JSON.parse(compose.stdout);
  assert(Object.keys(services).length === 1 && services.pdfit, 'Compose must run only pdfit');
  const standalone = services.pdfit;
  const port = standalone.ports?.[0];
  assert(standalone.ports?.length === 1 && port.host_ip === '127.0.0.1' && port.target === 15201 && port.protocol === 'tcp',
    'standalone service must publish a single loopback TCP port for PDFit');
  assert(standalone.environment?.BOOKMARKS_ROOT === '/app/data/bookmarks', 'standalone compose config missing local bookmark root');
  assert(standalone.volumes?.some(mount => mount.target === '/app/data/bookmarks' && mount.type === 'bind'),
    'standalone compose config missing local bookmark bind mount');
}

const legacyDistLiteral = 'apps/' + 'legacy/dist';
const browserTestPaths = ['scripts/', 'apps/pdfit/tests/', 'packages/pdfit/tests/', 'packages/pdfit-bot2/tests/', 'packages/pdfit-librarian/tests/'];
const standaloneBrowserImport = /\b(?:from|import|require)\s*\(?\s*['"]?(?:playwright(?:-core)?|puppeteer(?:-core)?|selenium(?:-webdriver)?|@playwright\/test)(?=[.'"/)\s])/;
const standaloneBrowserLaunch = /\b(?:chromium|webkit|firefox)\.launch\s*\(|['"]--headless(?:[='"])/;

for (const file of walk(root)) {
  if (lstatSync(file).size > 2 * 1024 * 1024 || file.includes(`${path.sep}release${path.sep}`)) continue;
  const text = readFileSync(file, 'utf-8');
  const relative = path.relative(root, file).split(path.sep).join('/');
  assert(!text.includes(legacyDistLiteral), `Forbidden legacy dist reference in ${relative}`);
  if (browserTestPaths.some(prefix => relative.startsWith(prefix)) && /\.(?:[cm]?js|[cm]?ts|py|sh)$/.test(relative)) {
    assert(!standaloneBrowserImport.test(text) && !standaloneBrowserLaunch.test(text),
      `Standalone browser runner in ${relative}. Use Google Chrome through Browser Use.`);
  }
}

console.log('verify:repo passed');
