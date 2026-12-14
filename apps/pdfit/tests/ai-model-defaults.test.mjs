import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { chatPreferences, isAiMediaModel } from '@pdfit/pdfit/common/protocol/ai-model';
import { isLanguageModel, parseDefaultAiModelUpdate, parseDefaultAiModels } from '@pdfit/pdfit/common/protocol/embedding-search';
import { PostgresSettingsStore } from '../dist/server/services/settingsStore.js';

const database = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('default model settings accept whole-minute limits alongside or independently of concurrency', () => {
  assert.deepEqual(parseDefaultAiModelUpdate({ role: 'ocr', concurrency: 4, timeoutMinutes: 7 }),
    { role: 'ocr', concurrency: 4, timeoutMinutes: 7 });
  assert.deepEqual(parseDefaultAiModelUpdate({ role: 'tts', timeoutMinutes: 1 }), { role: 'tts', timeoutMinutes: 1 });
  for (const timeoutMinutes of [null, '5', 0, 1.5, 35_792]) {
    assert.equal(parseDefaultAiModelUpdate({ role: 'ocr', concurrency: 4, timeoutMinutes }), null);
  }
  assert.equal(parseDefaultAiModelUpdate({ role: 'ocr', choice: null, timeoutMinutes: 4 }), null);
});

test('per-model preferences reject invalid settings and keep the reasoning reserve local', () => {
  const model = { name: 'chat', temperature: 0, reasoning: true, reasoningReserve: 2048, contextTokens: 16384 };
  assert.ok(isLanguageModel(model));
  assert.ok(isLanguageModel({ name: 'legacy' }));
  assert.deepEqual(chatPreferences(model), { temperature: 0, reasoning_effort: 'medium' });
  assert.deepEqual(chatPreferences({ reasoning: false }), { reasoning_effort: 'none' });
  assert.deepEqual(chatPreferences({}), {});
  for (const change of [{ temperature: 2.1 }, { contextTokens: 15000 }, { reasoningReserve: 0 },
    { reasoningReserve: 14000 }, { reasoning: false }, { reasoning: 'yes' }]) {
    assert.equal(isLanguageModel({ ...model, ...change }), false);
  }
  assert.ok(isAiMediaModel({ name: 'art', role: 'imageEdit', quality: 'high', useForEdits: true }));
  assert.equal(isAiMediaModel({ name: 'art', role: 'image', useForEdits: true }), false);
  assert.equal(isAiMediaModel({ name: 'video', role: 'video', durationSeconds: -1 }), false);
  assert.equal(isAiMediaModel({ name: 'ocr', role: 'ocr', temperature: 4 }), false);
});

test('media defaults survive upgrade, switch across servers, and prevent deleting active candidates', { skip: !database }, async (t) => {
  const schema = `media_defaults_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: database });
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query('CREATE TABLE embedding_control(singleton boolean PRIMARY KEY, model_choice jsonb); INSERT INTO embedding_control VALUES (true, NULL)');
  const settings = new PostgresSettingsStore(pool);
  await settings.ensureSchema();
  const old = await settings.createAiServer({
    name: 'Existing', url: 'http://first.test/v1', type: 'openai-compat',
    requestTimeoutMinutes: 14,
    models: { llm: 'legacy-llm', tts: 'legacy-tts', ttsVoice: 'old-voice' },
  });
  await pool.query("UPDATE ai_servers SET ocr_concurrency = 5 WHERE id = $1", [old]);
  const alias = await settings.createAiServer({ name: 'Alias', url: 'http://first.test/v1/', type: 'openai-compat' });
  await pool.query("UPDATE ai_servers SET ocr_concurrency = 3 WHERE id = $1", [alias]);
  await pool.query("DELETE FROM app_settings WHERE key IN ('default-ocr-v1', 'default-tts-v1', 'default-image-v1') OR key LIKE 'default-%-concurrency-v1' OR key LIKE 'default-%-timeout-minutes-v1'");
  await settings.ensureSchema();
  assert.equal((await settings.resolveMedia('ocr')).model.name, 'legacy-llm');
  assert.equal((await settings.resolveMedia('tts')).model.voice, 'old-voice');
  assert.equal(await settings.resolveMedia('image'), null);
  assert.deepEqual((await settings.defaultModels()).concurrency, { llm: 3, ocr: 3, embedding: 1, tts: 3, image: 1 });
  assert.deepEqual(parseDefaultAiModels(await settings.defaultModels()).timeoutMinutes, { llm: 14, ocr: 14, embedding: 1, tts: 14, image: 20 });
  assert.equal((await settings.listAiServers())[0].ocrConcurrency, undefined);
  await settings.loadConcurrency();
  assert.equal((await settings.resolveLlm()).requestQueue.limit, 3);
  await Promise.all([
    settings.setDefaultLimits('llm', 2, 9),
    settings.setDefaultLimits('ocr', 4, 7),
    settings.setDefaultLimits('tts', 6, 3),
    settings.setDefaultLimits('image', undefined, 31),
    settings.setDefaultLimits('embedding', undefined, 2),
  ]);
  assert.equal((await settings.resolveMedia('ocr')).requestQueue.limit, 4);
  assert.equal((await settings.resolveLlm()).requestQueue.limit, 2);
  assert.equal((await settings.resolveLlm()).timeoutMs, 540_000);
  await settings.ensureSchema();
  const restarted = new PostgresSettingsStore(pool);
  await restarted.loadConcurrency();
  assert.equal((await restarted.resolveMedia('tts')).requestQueue.limit, 6);
  assert.deepEqual((await restarted.defaultModels()).concurrency, { llm: 2, ocr: 4, embedding: 1, tts: 6, image: 1 });
  assert.deepEqual((await restarted.defaultModels()).timeoutMinutes, { llm: 9, ocr: 7, embedding: 2, tts: 3, image: 31 });

  const next = await settings.createAiServer({
    name: 'New', url: 'http://second.test/v1', type: 'openai-compat',
    headers: { 'X-ApiBond-Model': 'old-override', 'X-Fixture': 'selected-server' },
    embeddingCandidates: [{ id: 'embedding', name: 'new-embedding', dimensions: 4, indexDimensions: 4,
      embeddingConcurrency: 1, maxInputTokens: 512, matryoshka: false, revision: '', documentPrefix: '', queryPrefix: '' }],
    mediaCandidates: [{ id: 'ocr', role: 'ocr', name: 'new-ocr' }, { id: 'tts', role: 'tts', name: 'new-tts' },
      { id: 'image', role: 'image', name: 'new-image' }],
  });
  const [registered] = await settings.listAiServers(undefined, next);
  const first = await settings.updateAiServer(next, { expectedVersion: registered.connectionVersion,
    botContextTokens: 212992, llmCandidates: [{ name: 'old' }, { name: 'new', contextTokens: 65536, temperature: 0.4,
      reasoning: true, reasoningReserve: 4000 }] });
  await assert.rejects(settings.updateAiServer(next, { expectedVersion: registered.connectionVersion, name: 'stale' }), /changed/);
  const second = await settings.updateAiServer(next, { name: 'fresh', expectedVersion: first.connectionVersion });
  assert.deepEqual(first.llmCandidates, second.llmCandidates);
  const connection = await pool.connect();
  try {
    for (const [index, tokens] of [212992, 65536].entries()) {
      await settings.selectLlm(connection, { serverId: next, modelId: second.llmCandidates[index].id });
      const selected = await settings.resolveLlm();
      assert.equal(selected.botContextTokens, tokens);
      assert.deepEqual(selected.candidate, second.llmCandidates[index]);
    }
    await settings.selectLlm(connection, null);
  } finally { connection.release(); }
  const embedding = await settings.embeddingEndpoint({ serverId: next, modelId: registered.embeddingCandidates[0].id });
  assert.equal(embedding.timeoutMs, 120_000);
  async function select(role, choice) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await settings.lockDefaults(client);
      await settings.selectMedia(client, role, choice);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  await assert.rejects(select('ocr', { serverId: next, modelId: 'tts' }), { role: 'ocr' });
  for (const role of ['ocr', 'tts', 'image']) {
    await select(role, { serverId: next, modelId: role });
    const selected = await settings.resolveMedia(role);
    assert.equal(selected.server.id, next);
    assert.equal(selected.model.name, `new-${role}`);
    assert.deepEqual(selected.headers, { 'X-Fixture': 'selected-server' });
    assert.equal(selected.requestQueue, settings.queues[role]);
    assert.equal(selected.timeoutMs, { ocr: 420_000, tts: 180_000, image: 1_860_000 }[role]);
  }
  await assert.rejects(settings.deleteAiServer(next), /active model/);
  await assert.rejects(settings.updateAiServer(next, { mediaCandidates: [] }), { role: 'ocr' });
  for (const role of ['ocr', 'tts', 'image']) await select(role, null);
  await settings.ensureSchema();
  for (const role of ['ocr', 'tts', 'image']) assert.equal(await settings.resolveMedia(role), null);
  assert.equal(await settings.deleteAiServer(next), true);
  assert.equal((await settings.listAiServers())[0].id, old);
});
