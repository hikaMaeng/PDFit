// Every unit test of the shared package and the app. PostgreSQL tests skip here and run in test:integration.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Needs its own empty PostgreSQL cluster in PDFIT_ACCOUNT_PG_FIXTURE.
const manual = new Set(['account-database-isolation.test.mjs']);
const files = ['packages/pdfit/tests', 'apps/pdfit/tests'].flatMap(directory =>
  readdirSync(path.join(repository, directory))
    .filter(name => name.endsWith('.test.mjs') && !manual.has(name))
    .map(name => path.join(directory, name)));
process.exitCode = spawnSync(process.execPath, ['--test', ...files], { cwd: repository, stdio: 'inherit' }).status ?? 1;
