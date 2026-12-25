import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { additiveProblems, applyScript } from '../../../scripts/dev-schema.mjs';
import { releaseProblem } from '../../../scripts/verify-release-ready.mjs';

test('dev:schema accepts statements that only add', () => {
  assert.deepEqual(additiveProblems(`
    -- A comment; with a semicolon.
    CREATE TABLE IF NOT EXISTS a (id BIGINT REFERENCES b(id) ON DELETE CASCADE, note TEXT DEFAULT 'drop; table');
    ALTER TABLE a ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'x', ADD COLUMN IF NOT EXISTS n NUMERIC(10, 2);
    CREATE INDEX IF NOT EXISTS i ON a USING gin ((meta->'used')) WHERE n IS NULL`), []);
});

test('dev:schema refuses anything that can change what the deployed server sees', () => {
  for (const sql of [
    'DROP TABLE a', 'CREATE TABLE a (id INT)', 'ALTER TABLE a ADD COLUMN IF NOT EXISTS b INT, DROP COLUMN c',
    'ALTER TABLE a ADD COLUMN IF NOT EXISTS b INT NOT NULL', 'UPDATE a SET b = 1', 'TRUNCATE a',
    'CREATE UNIQUE INDEX IF NOT EXISTS i ON a (b)', 'CREATE TABLE IF NOT EXISTS a AS SELECT 1',
    "DO $$ BEGIN DROP TABLE a; END $$", 'CREATE TABLE IF NOT EXISTS a (id INT); DELETE FROM b', '-- nothing',
  ]) assert.notEqual(additiveProblems(sql).length, 0, sql);
});

test('dev:schema sends the SQL in one transaction with the runtime grants', () => {
  const script = applyScript('C:\\PDFit', 'CREATE TABLE IF NOT EXISTS a (id INT);');
  assert.match(script, /-q -1 -f/);
  assert.match(script, /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES/);
  assert.throws(() => applyScript("C:\\x'; exit", 'x'), /installation folder/);
});

test('a source change needs an acceptance report committed with it or after it', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pdfit-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const commit = (...files) => {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), file + Math.random());
    }
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'c');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const deployed = commit('README.md');
  commit('docs/a.md');
  assert.equal(releaseProblem(root, deployed), null);
  commit('apps/pdfit/src/a.ts');
  assert.match(releaseProblem(root, deployed), /no acceptance report/);
  commit('apps/pdfit/tests/reports/a.md');
  assert.equal(releaseProblem(root, deployed), null);
  commit('packages/pdfit/src/b.ts');
  assert.match(releaseProblem(root, deployed), /no acceptance report/);
  commit('packages/pdfit/src/c.ts', 'apps/pdfit/tests/reports/b.md');
  assert.equal(releaseProblem(root, deployed), null);
  assert.match(releaseProblem(root, ''), /unknown/);
});
