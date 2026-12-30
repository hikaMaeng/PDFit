import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../../dist/server/accounts/index.js';
import { initializeAccountSchema } from '../../dist/server/runtime/accountSchema.js';
import { PostgresSettingsStore } from '../../dist/server/services/settingsStore.js';
import { createMcpSettings } from '../../dist/server/services/mcpSettings.js';
import { startPostgresFixture } from './pg-fixture.mjs';

test('retiring study tables preserves isolated AI and MCP settings for accounts with identical IDs', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-settings-'));
  let pg, registry;
  t.after(async () => {
    try { await registry?.close(); }
    finally {
      try { await pg?.close(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  });
  pg = await startPostgresFixture();
  t.diagnostic(pg.name);
  const secret = randomBytes(48).toString('hex');
  const provisioner = createAccountDatabaseProvisioner({
    admin: pg.pool, connectAdmin: pg.connectAdmin, secret,
    initializeAccount: (pool, id) => initializeAccountSchema(pool, path.join(root, id, 'assets')),
  });
  await provisioner.initialize();
  registry = createAccountScopeRegistry({ control: pg.pool, connection: pg.connection, secret, accountsRoot: root });

  async function setup(id, limit) {
    await provisioner.provision(id);
    const { pool } = await registry.get(id);
    const settings = new PostgresSettingsStore(pool);
    const mcp = createMcpSettings(pool, () => true, () => assert.fail('no network'));
    assert.deepEqual(await settings.listAiServers(), []);
    assert.equal(await settings.resolveLlm(), null);
    assert.deepEqual(await mcp.list(), []);
    const url = 'https://' + id + '.example.test';
    const serverId = await settings.createAiServer({
      type: 'openai-compat', name: 'same', url, headers: { Authorization: 'Bearer ' + id },
      llmCandidates: [{ id: 'chat', name: id + '-llm' }],
      mediaCandidates: [{ id: 'scan', role: 'ocr', name: id + '-ocr' }],
    });
    await settings.setDefaultLimits('llm', limit, limit + 1);
    const client = await pool.connect();
    try {
      await settings.selectLlm(client, { serverId, modelId: 'chat' });
      await settings.selectMedia(client, 'ocr', { serverId, modelId: 'scan' });
    } finally { client.release(); }
    assert.ok(await mcp.save({ id: 'same', revision: id, name: 'same', token: id, url, enabled: true, tools: [], selected: [] }));
    return { pool, settings, mcp, serverId };
  }

  const a = await setup('alpha', 2);
  const b = await setup('beta', 4);
  const cleanup = await readFile(new URL('../../../../scripts/migrations/remove-study-comics.sql', import.meta.url), 'utf8');
  await assert.rejects(pg.pool.query(cleanup), /Expected a PDFit account database/);
  const db = pg.connectAdmin((await a.pool.query('SELECT current_database() AS db')).rows[0].db);
  try {
    const tables = ['study_comics', 'study_comic_pages', 'study_comic_jobs', 'study_comic_tasks',
      'study_comicai_jobs', 'study_comic_batch', 'study_comic_batch_history', 'study_education',
      'study_characters', 'study_character_photos', 'study_education_sets', 'study_education_episodes',
      'study_episode_generations'];
    const remaining = async () => (await db.query(
      'SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename=ANY($2)', ['public', tables])).rowCount;
    assert.equal(await remaining(), 0);
    for (const name of tables) await db.query('CREATE TABLE public.' + name + ' (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY)');
    await db.query('ALTER TABLE study_comic_tasks ADD COLUMN job bigint REFERENCES study_comic_jobs(id)');
    await db.query('CREATE VIEW dependent_view AS SELECT id FROM study_comics');
    await assert.rejects(db.query(cleanup), { code: '2BP01' });
    assert.equal(await remaining(), tables.length);
    await db.query('DROP VIEW dependent_view');
    await db.query(cleanup);
    await db.query(cleanup);
    assert.equal(await remaining(), 0);
    assert.equal((await db.query("SELECT to_regclass('public.study_comic_tasks_id_seq') AS seq")).rows[0].seq, null);
    await db.query('SELECT 1 FROM books LIMIT 1');
  } finally { await db.end(); }
  assert.equal(a.serverId, b.serverId);
  assert.notEqual(a.settings.queues.llm, b.settings.queues.llm);
  for (const [account, id, limit] of [[a, 'alpha', 2], [b, 'beta', 4]]) {
    const reopened = new PostgresSettingsStore(account.pool);
    await reopened.loadConcurrency();
    const chat = await reopened.resolveLlm();
    assert.equal(chat.url, 'https://' + id + '.example.test');
    assert.equal(chat.headers.Authorization, 'Bearer ' + id);
    assert.equal(chat.models.llm, id + '-llm');
    assert.equal(chat.requestQueue.limit, limit);
    assert.equal(chat.timeoutMs, (limit + 1) * 60000);
    assert.equal((await reopened.resolveMedia('ocr')).model.name, id + '-ocr');
    assert.equal((await account.mcp.get('same')).token, id);
  }
  await a.settings.setDefaultLimits('llm', 6, 7);
  await a.settings.updateAiServer(a.serverId, { headers: { Authorization: 'new' } });
  assert.ok(await a.mcp.save(null, await a.mcp.get('same')));
  const unchanged = await b.settings.resolveLlm();
  assert.equal(unchanged.requestQueue.limit, 4);
  assert.equal(unchanged.timeoutMs, 300000);
  assert.equal(unchanged.headers.Authorization, 'Bearer beta');
  assert.equal((await b.mcp.get('same')).token, 'beta');
});
