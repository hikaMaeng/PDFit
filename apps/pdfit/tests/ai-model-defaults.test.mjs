import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { EmbeddingStore } from '@pdfit/pdfit/server';
import { defaultInferencePolicy, chatPreferences, isAiMediaModel } from '@pdfit/pdfit/common/protocol/ai-model';
import { isLanguageModel, parseDefaultAiModelUpdate, parseDefaultAiModels } from '@pdfit/pdfit/common/protocol/embedding-search';
import { PostgresSettingsStore } from '../dist/server/services/settingsStore.js';

const database = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('active embedding credentials rotate in place and removal requires matching consent', { skip: !database }, async t => {
  const schema = 'embedding_defaults_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: database });
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE embedding_control(singleton boolean PRIMARY KEY, model_choice jsonb, profile text,
      selection uuid, generation uuid, blocked_error text, retry_not_before timestamptz);
    INSERT INTO embedding_control VALUES (true, NULL, 'current', gen_random_uuid(), gen_random_uuid(), 'Embedding provider error (401)');
    CREATE TABLE embedding_work(profile text, failed boolean, attempts int, error text, due timestamptz, lease uuid, expires timestamptz, source bigint);
    INSERT INTO embedding_work VALUES ('current',true,1,'Embedding provider error (403)'),
      ('current',true,1,'Bad input'), ('other',true,1,'Embedding provider error (401)');
  `);
  const store = new PostgresSettingsStore(pool);
  await store.ensureSchema();
  const model = { id: 'chosen', name: 'embedding', dimensions: 768, indexDimensions: 768, embeddingConcurrency: 1,
    maxInputTokens: 512, matryoshka: false, revision: '', documentPrefix: '', queryPrefix: '' };
  const id = await store.createAiServer({ name:'local', type:'openai-compat', url:'https://example.invalid/v1',
    embeddingCandidates: [model, { ...model, id: 'other' }] });
  const choice = { serverId: id, modelId: model.id };
  await pool.query('UPDATE embedding_control SET model_choice = $1', [choice]);
  const control = async () => (await pool.query('SELECT * FROM embedding_control')).rows[0];
  const old = await control();
  let wakes = 0;
  for (const headers of [{ Authorization: 'Bearer first' }, { Authorization: 'Bearer next' }, {}]) {
    await store.updateAiServer(id, { headers }, () => wakes++);
    assert.deepEqual((await store.embeddingEndpoint(choice)).headers, headers);
    assert.deepEqual((await control()).model_choice, choice);
  }
  assert.equal(wakes, 3);
  assert.equal((await control()).blocked_error, null);
  assert.notEqual((await control()).generation, old.generation);
  assert.equal((await control()).profile, old.profile);
  const lease = randomUUID();
  await pool.query('UPDATE embedding_work SET lease = $1 WHERE NOT failed', [lease]);
  await new EmbeddingStore(pool).retry(old, { lease }, 'Embedding provider error (401)', undefined, true);
  assert.deepEqual((await pool.query('SELECT error FROM embedding_work WHERE failed ORDER BY error')).rows,
    [{ error: 'Bad input' }, { error: 'Embedding provider error (401)' }]);
  await assert.rejects(store.updateAiServer(id, { url: 'https://other.invalid' }), { role: 'embedding' });
  await assert.rejects(store.updateAiServer(id, { embeddingCandidates: [{ ...model, dimensions: 1024 }] }), { role: 'embedding' });
  const saved = await store.updateAiServer(id, { embeddingCandidates: [model] });
  assert.deepEqual((await control()).model_choice, choice);
  const patch = { expectedVersion: saved.connectionVersion, embeddingCandidates: [] };
  await assert.rejects(store.updateAiServer(id, patch), { role: 'embedding' });
  await assert.rejects(store.updateAiServer(id, { ...patch, removeDefaultEmbeddingId: 'other' }), /changed/);
  await assert.rejects(store.updateAiServer(id, { ...patch, expectedVersion: 'stale', removeDefaultEmbeddingId: model.id }), /changed/);
  assert.deepEqual((await control()).model_choice, choice);
  assert.ok(await store.embeddingEndpoint(choice));
  const removed = await store.updateAiServer(id, { ...patch, removeDefaultEmbeddingId: model.id });
  assert.deepEqual(removed.embeddingCandidates, []);
  const cleared = await control();
  assert.equal(cleared.model_choice, null);
  assert.equal(cleared.profile, null);
  assert.equal(cleared.selection, null);
  assert.equal((await pool.query('SELECT * FROM embedding_work')).rowCount, 3);
});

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
  assert.deepEqual((await settings.defaultModels()).concurrency, { llm: 3, narration: 16, ocr: 3, embedding: 1, tts: 3, image: 1 });
  assert.deepEqual(parseDefaultAiModels(await settings.defaultModels()).timeoutMinutes, { llm: 14, narration: 20, ocr: 14, embedding: 1, tts: 14, image: 20 });
  assert.equal((await settings.listAiServers())[0].ocrConcurrency, undefined);
  await settings.loadConcurrency();
  assert.equal((await settings.resolveLlm()).requestQueue.limit, 3);
  await Promise.all([
    settings.setDefaultLimits('llm', 2, 9),
    settings.setDefaultLimits('narration', 8, 5),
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
  assert.deepEqual((await restarted.defaultModels()).concurrency, { llm: 2, narration: 8, ocr: 4, embedding: 1, tts: 6, image: 1 });
  assert.deepEqual((await restarted.defaultModels()).timeoutMinutes, { llm: 9, narration: 5, ocr: 7, embedding: 2, tts: 3, image: 31 });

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
    assert.equal(await settings.resolveNarration(), null);
    const narration = { serverId: next, modelId: second.llmCandidates[1].id };
    await settings.selectLlm(connection, narration, 'narration');
    assert.deepEqual(parseDefaultAiModels(await restarted.defaultModels()).narration, narration);
    assert.equal(await settings.resolveLlm(), null);
    const endpoint = await restarted.resolveNarration();
    assert.equal(endpoint.model, 'new');
    assert.equal(endpoint.timeoutMs, 300_000);
    assert.equal(endpoint.requestQueue.limit, 8);
    assert.equal(endpoint.requestQueue, restarted.queues.narration);
    assert.deepEqual(endpoint.headers, { 'X-Fixture': 'selected-server' });
    await assert.rejects(settings.deleteAiServer(next), /active model/);
    await assert.rejects(settings.updateAiServer(next, { llmCandidates: [] }), { role: 'narration' });
    await settings.selectLlm(connection, null, 'narration');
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

test('inference settings survive a new store and remember only the previous prompt digest', { skip: !database }, async t => {
  const schema = 'policy_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: database });
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const store = new PostgresSettingsStore(pool);
  await store.ensureSchema();
  assert.deepEqual(await store.inferencePolicy(), defaultInferencePolicy);
  await store.saveInferencePolicy({ ...defaultInferencePolicy, systemPrompt: 'old prompt' });
  const next = { ...defaultInferencePolicy, systemPrompt: 'new prompt', hanBias: -50, modelBias: { m: { '42': -9 } } };
  await store.saveInferencePolicy(next);
  const { previousPrompts, ...policy } = await new PostgresSettingsStore(pool).inferencePolicy();
  assert.deepEqual(policy, next);
  assert.equal(previousPrompts.length, 1);
  assert.match(previousPrompts[0], /^[0-9a-f]{64}$/);
});
