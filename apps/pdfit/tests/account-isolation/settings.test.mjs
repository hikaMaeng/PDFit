import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../../dist/server/accounts/index.js';
import { initializeAccountSchema } from '../../dist/server/runtime/accountSchema.js';
import { PostgresSettingsStore } from '../../dist/server/services/settingsStore.js';
import { createMcpSettings } from '../../dist/server/services/mcpSettings.js';
import { startPostgresFixture } from './pg-fixture.mjs';

test('identical AI and MCP IDs resolve only inside the authenticated account database', async t => {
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
