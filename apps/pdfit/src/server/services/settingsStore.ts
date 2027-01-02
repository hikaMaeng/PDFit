import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Pool, type PoolClient } from 'pg';
import { promptDigest, type AccountPolicy, AiModelQueue, aiModelQueueKey, chatCompletionsUrl, EmbeddingStore, type EmbeddingEndpoint } from '@pdfit/pdfit/server';
import { defaultInferencePolicy, parseInferencePolicy, type InferencePolicy, aiModelTimeoutMs, AI_MODEL_DEFAULT_TIMEOUT_MINUTES, AI_MODEL_MAX_TIMEOUT_MINUTES, DEFAULT_AI_MODEL_CONCURRENCY, DEFAULT_AI_MODEL_ROLES, DEFAULT_MEDIA_MODEL_ROLES, legacyMediaModelField, legacyMediaModels, MEDIA_MODEL_ROLES, type AiMediaModel, type AiServerModels, type DefaultAiModelRole, type DefaultMediaModelRole } from '@pdfit/pdfit/common/protocol/ai-model';
import type { DefaultAiModels, EmbeddingModel, LanguageModelCandidate, ModelChoice } from '@pdfit/pdfit/common/protocol/embedding-search';

import type { AiServer, AiServerInput, AiServerPatch } from '@pdfit/pdfit/common/protocol/embedding-search';
export type { AiServer, AiServerInput, AiServerType } from '@pdfit/pdfit/common/protocol/embedding-search';

const concurrencyKey = (role: DefaultAiModelRole) => `default-${role}-concurrency-v1`;
const timeoutKey = (role: DefaultAiModelRole) => `default-${role}-timeout-minutes-v1`;
const DEFAULT_NARRATION_CONCURRENCY = 16;
const concurrencyKeys = DEFAULT_AI_MODEL_ROLES.map(concurrencyKey);
const timeoutKeys = DEFAULT_AI_MODEL_ROLES.map(timeoutKey);

export type ResolvedLlm = AiServer & { candidate: LanguageModelCandidate; requestQueue: AiModelQueue; timeoutMs: number };

export class ActiveModelConflict extends Error {
  constructor(message: string, readonly role?: DefaultAiModelRole) { super(message); }
}

function embeddingIndexSettings({ embeddingConcurrency, matryoshka, ...settings }: EmbeddingModel) {
  // Matryoshka only permits a smaller index dimension. The dimensions drive the index.
  return settings;
}

function legacyMediaFields(candidates: AiMediaModel[]): AiServerModels {
  const voice = candidates.find((candidate) => candidate.role === 'tts')?.voice;
  const models: AiServerModels = { ttsVoice: voice ?? '' };
  for (const role of MEDIA_MODEL_ROLES) {
    models[legacyMediaModelField(role)] = candidates.find((candidate) => candidate.role === role)?.name ?? '';
  }
  return models;
}

function canonicalMediaModels(candidates: AiMediaModel[]): AiMediaModel[] {
  return candidates.map(({ id = randomUUID(), role, name, voice, temperature, quality, useForEdits, durationSeconds }) => ({
    id, role, name: name.trim(),
    ...(role === 'tts' && { voice: voice?.trim() }),
    ...(role === 'ocr' && { temperature }),
    ...(role === 'video' && { durationSeconds }),
    ...((role === 'image' || role === 'imageEdit') && { quality }),
    ...(role === 'imageEdit' && { useForEdits }),
  }));
}

function readMediaModels(models: AiServerModels, stored: AiMediaModel[] | null): AiMediaModel[] {
  const legacy = legacyMediaModels(models);
  const candidates = stored ?? legacy;
  const ocr = stored && !stored.some((model) => model.role === 'ocr') ? legacy.find((model) => model.role === 'ocr') : undefined;
  return (ocr ? [...candidates, ocr] : candidates).map((model, index) => ({
    ...model, id: model.id ?? `legacy-${model.role}-${index}`,
  }));
}

export function candidatesWithIds<T extends { id?: string }>(candidates: T[] | undefined): string {
  return JSON.stringify((candidates ?? []).map((candidate) => ({ ...candidate, id: candidate.id || randomUUID() })));
}

export class PostgresSettingsStore {
  readonly queues = {
    llm: new AiModelQueue(),
    narration: new AiModelQueue(),
    embedding: new AiModelQueue(),
    ocr: new AiModelQueue(),
    tts: new AiModelQueue(),
    image: new AiModelQueue(),
  };
  private limitsWrites: Promise<unknown> = Promise.resolve();

  constructor(private readonly pool: Pool) {}

  async inferencePolicy(db: Pool | PoolClient = this.pool): Promise<AccountPolicy> {
    const { rows } = await db.query<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'inference-policy-v1'" + (db === this.pool ? '' : ' FOR UPDATE'));
    if (!rows.length) return defaultInferencePolicy;
    const stored = JSON.parse(rows[0].value);
    const policy = parseInferencePolicy(stored);
    if (!policy) throw new Error('Invalid stored inference policy');
    return { ...policy, previousPrompts: stored.previousPrompts ?? [] };
  }

  async saveInferencePolicy(policy: InferencePolicy) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("INSERT INTO app_settings(key, value) VALUES ('inference-policy-v1', $1) ON CONFLICT DO NOTHING",
        [JSON.stringify(defaultInferencePolicy)]);
      const previous = await this.inferencePolicy(db);
      const digests = new Set(previous.previousPrompts);
      if (previous.systemPrompt && previous.systemPrompt !== policy.systemPrompt) digests.add(promptDigest(previous.systemPrompt));
      await db.query("UPDATE app_settings SET value = $1, updated_at = EXTRACT(EPOCH FROM NOW())::BIGINT WHERE key = 'inference-policy-v1'",
        [JSON.stringify({ ...policy, previousPrompts: [...digests] })]);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
  }

  async loadConcurrency() {
    const { concurrency } = await this.defaultModels();
    for (const role of DEFAULT_AI_MODEL_ROLES) this.queues[role].setLimit(concurrency[role]);
  }

  setDefaultLimits(role: DefaultAiModelRole, concurrency: number | undefined, timeoutMinutes: number | undefined): Promise<void> {
    const values = new Map<string, string>();
    if (concurrency !== undefined) values.set(concurrencyKey(role), String(concurrency));
    if (timeoutMinutes !== undefined) values.set(timeoutKey(role), String(timeoutMinutes));
    const write = this.limitsWrites.then(async () => {
      await this.pool.query(`INSERT INTO app_settings(key, value) SELECT * FROM unnest($1::text[], $2::text[])
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [[...values.keys()], [...values.values()]]);
      if (concurrency !== undefined) this.queues[role].setLimit(concurrency);
    });
    this.limitsWrites = write.catch(() => undefined);
    return write;
  }

  async ensureSchema(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_servers (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'openai-compat',
        url TEXT NOT NULL,
        headers JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT,
        updated_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT
      )
    `);
    await this.pool.query(`
      ALTER TABLE ai_servers ADD COLUMN IF NOT EXISTS ocr_concurrency INTEGER NOT NULL DEFAULT 1
        CHECK (ocr_concurrency > 0)
    `);
    await this.pool.query('ALTER TABLE ai_servers ADD COLUMN IF NOT EXISTS bot_context_tokens INTEGER');
    await this.pool.query(`
      ALTER TABLE ai_servers ADD COLUMN IF NOT EXISTS request_timeout_minutes INTEGER NOT NULL DEFAULT ${AI_MODEL_DEFAULT_TIMEOUT_MINUTES}
        CHECK (request_timeout_minutes BETWEEN 1 AND ${AI_MODEL_MAX_TIMEOUT_MINUTES})
    `);
    await this.pool.query(`ALTER TABLE ai_servers ADD COLUMN IF NOT EXISTS llm_candidates JSONB,
      ADD COLUMN IF NOT EXISTS embedding_candidates JSONB NOT NULL DEFAULT '[]',
      ADD COLUMN IF NOT EXISTS media_candidates JSONB,
      ADD COLUMN IF NOT EXISTS connection_version UUID NOT NULL DEFAULT gen_random_uuid()`);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_server_models (
        id BIGSERIAL PRIMARY KEY,
        server_id BIGINT NOT NULL REFERENCES ai_servers(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        model_name TEXT NOT NULL DEFAULT '',
        UNIQUE(server_id, role)
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW())::BIGINT
      )
    `);
    await this.pool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.pro_settings') IS NOT NULL THEN
          INSERT INTO app_settings (key, value, updated_at)
          SELECT key, value, updated_at FROM pro_settings
          ON CONFLICT (key) DO NOTHING;
        END IF;
      END $$;
    `);
    await this.migrateDefaults();
  }

  private async migrateDefaults() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE app_settings IN SHARE ROW EXCLUSIVE MODE');
      const { rows } = await client.query<{ key: string; value: string }>(
        "SELECT key, value FROM app_settings WHERE key IN ('default-ocr-v1','default-tts-v1','default-image-v1','default-llm-v1','default-narration-v1') OR key = ANY($1)",
        [[...concurrencyKeys, ...timeoutKeys]]);
      const settings = new Map(rows.map(({ key, value }) => [key, value]));
      const servers = await this.listAiServers(client);
      for (const role of DEFAULT_MEDIA_MODEL_ROLES) {
        const key = `default-${role}-v1`;
        if (settings.has(key)) continue;
        const server = role === 'image' ? undefined : servers.find((entry) => entry.mediaCandidates.some((model) => model.role === role));
        const modelId = server?.mediaCandidates.find((model) => model.role === role)?.id;
        const choice = server && modelId ? { serverId: server.id, modelId }
          : role === 'ocr' ? await this.migrateLlmOcr(client, servers, settings.get('default-llm-v1')) : null;
        const value = JSON.stringify(choice);
        await client.query('INSERT INTO app_settings(key, value) VALUES ($1, $2)', [key, value]);
        settings.set(key, value);
      }
      if (concurrencyKeys.some((key) => !settings.has(key))) {
        const { rows: legacy } = await client.query<{ url: string; ocr_concurrency: number }>(
          'SELECT url, ocr_concurrency FROM ai_servers');
        const llmStored = settings.get('default-llm-v1');
        const llm: ModelChoice | null = llmStored === undefined ? null : JSON.parse(llmStored);
        const ocr: ModelChoice | null = JSON.parse(settings.get('default-ocr-v1') ?? 'null');
        const tts: ModelChoice | null = JSON.parse(settings.get('default-tts-v1') ?? 'null');
        const chosen = {
          llm: llmStored === undefined ? servers.find((server) => server.llmCandidates.length) : servers.find((server) => server.id === llm?.serverId),
          ocr: servers.find((server) => server.id === ocr?.serverId),
        };
        for (const [index, role] of DEFAULT_AI_MODEL_ROLES.entries()) {
          const key = concurrencyKeys[index];
          if (settings.has(key)) continue;
          let limit = role === 'narration' ? DEFAULT_NARRATION_CONCURRENCY : DEFAULT_AI_MODEL_CONCURRENCY;
          if (role === 'tts' && tts) limit = 3;
          if (role === 'llm' || role === 'ocr') {
            const server = chosen[role];
            if (server && URL.canParse(server.url)) {
              const endpoint = aiModelQueueKey(chatCompletionsUrl(server.url));
              limit = legacy.reduce<number | undefined>((minimum, row) => {
                if (!URL.canParse(row.url) || aiModelQueueKey(chatCompletionsUrl(row.url)) !== endpoint) return minimum;
                return Math.min(minimum ?? row.ocr_concurrency, row.ocr_concurrency);
              }, undefined) ?? limit;
            }
          }
          await client.query('INSERT INTO app_settings(key, value) VALUES ($1, $2)', [key, String(limit)]);
        }
      }
      for (const role of DEFAULT_AI_MODEL_ROLES) {
        const key = timeoutKey(role);
        if (settings.has(key)) continue;
        const stored = settings.get(`default-${role}-v1`);
        const choice: ModelChoice | null = stored === undefined ? null : JSON.parse(stored);
        const server = role === 'llm' && stored === undefined
          ? servers.find((entry) => entry.llmCandidates.length)
          : servers.find((entry) => entry.id === choice?.serverId);
        // Embeddings previously had 20- and 30-second limits. Use the shortest whole minute.
        const minutes = role === 'embedding' ? 1 : server?.requestTimeoutMinutes ?? AI_MODEL_DEFAULT_TIMEOUT_MINUTES;
        await client.query('INSERT INTO app_settings(key, value) VALUES ($1, $2)', [key, String(minutes)]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  private async migrateLlmOcr(client: PoolClient, servers: AiServer[], stored?: string): Promise<ModelChoice | null> {
    // Older PDFit versions sent OCR to the LLM when no vision model was registered.
    const choice: ModelChoice | null = stored === undefined ? null : JSON.parse(stored);
    const server = stored === undefined ? servers.find((entry) => entry.llmCandidates.length)
      : servers.find((entry) => entry.id === choice?.serverId);
    const model = stored === undefined ? server?.llmCandidates[0]
      : server?.llmCandidates.find((candidate) => candidate.id === choice?.modelId);
    if (!server || !model) return null;
    const modelId = randomUUID();
    const candidate: AiMediaModel = { id: modelId, role: 'ocr', name: model.name };
    await client.query('UPDATE ai_servers SET media_candidates = $1 WHERE id = $2',
      [JSON.stringify([...server.mediaCandidates, candidate]), server.id]);
    return { serverId: server.id, modelId };
  }

  async listAiServers(db: Pool | PoolClient = this.pool, id?: number): Promise<AiServer[]> {
    const servers = await db.query(`
      SELECT s.*, COALESCE((SELECT jsonb_object_agg(role, model_name) FROM ai_server_models WHERE server_id = s.id), '{}') AS models
      FROM ai_servers s WHERE ($1::bigint IS NULL OR s.id = $1) ORDER BY s.id
    `, [id ?? null]);
    return servers.rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      type: row.type,
      url: row.url,
      headers: row.headers ?? {},
      models: row.models,
      llmCandidates: row.llm_candidates ?? (row.models.llm?.trim() ? [{ id: `legacy-${row.id}`, name: row.models.llm }] : []),
      embeddingCandidates: row.embedding_candidates,
      mediaCandidates: readMediaModels(row.models, row.media_candidates),
      connectionVersion: row.connection_version,
      requestTimeoutMinutes: row.request_timeout_minutes,
      botContextTokens: row.bot_context_tokens,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    }));
  }

  async createAiServer(input: AiServerInput): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const media = input.mediaCandidates && canonicalMediaModels(input.mediaCandidates);
      const models = media ? { ...input.models, ...legacyMediaFields(media) } : input.models;
      const inserted = await client.query(
        `
          INSERT INTO ai_servers (name, type, url, headers, request_timeout_minutes, bot_context_tokens, llm_candidates, embedding_candidates, media_candidates)
          VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)
          RETURNING id
        `,
        [input.name, input.type, input.url, JSON.stringify(input.headers ?? {}),
          input.requestTimeoutMinutes ?? AI_MODEL_DEFAULT_TIMEOUT_MINUTES, input.botContextTokens ?? null,
          input.llmCandidates ? candidatesWithIds(input.llmCandidates) : null, candidatesWithIds(input.embeddingCandidates),
          media ? JSON.stringify(media) : null],
      );
      const id = Number(inserted.rows[0].id);

      for (const [role, modelName] of Object.entries(models ?? {})) {
        if (!modelName) {
          continue;
        }
        await client.query(
          `
            INSERT INTO ai_server_models (server_id, role, model_name)
            VALUES ($1, $2, $3)
            ON CONFLICT (server_id, role) DO UPDATE SET model_name = EXCLUDED.model_name
          `,
          [id, role, modelName],
        );
      }

      await client.query('COMMIT');
      return id;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateAiServer(id: number, input: AiServerPatch, onEmbeddingHeadersChanged?: () => void): Promise<AiServer | false> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const defaults = await this.lockDefaults(client);
      const [before] = await this.listAiServers(client, id);
      if (!before) {
        await client.query('ROLLBACK');
        return false;
      }

      if (input.expectedVersion !== undefined && before.connectionVersion !== input.expectedVersion) {
        throw new ActiveModelConflict('Server settings changed. Reopen the editor.');
      }
      let models = input.models;
      let media = input.mediaCandidates && canonicalMediaModels(input.mediaCandidates);
      if (!media && models) {
        // Older clients may still edit the single model per role.
        const changedRoles = MEDIA_MODEL_ROLES.filter((role) => {
          const field = legacyMediaModelField(role);
          return (models?.[field] !== undefined && models[field] !== (before.models[field] ?? ''))
            || (role === 'tts' && models?.ttsVoice !== undefined && models.ttsVoice !== (before.models.ttsVoice ?? ''));
        });
        if (changedRoles.length > 0) {
          const replacements = legacyMediaModels({ ...before.models, ...models });
          media = before.mediaCandidates.filter((model) => !changedRoles.includes(model.role));
          for (const role of changedRoles) {
            const replacement = replacements.find((model) => model.role === role);
            if (replacement) {
              const [previous, ...others] = before.mediaCandidates.filter((model) => model.role === role);
              media.push({ ...replacement, id: previous?.id ?? randomUUID() }, ...others);
            }
          }
        }
      }
      if (media) models = { ...models, ...legacyMediaFields(media) };

      const fields: string[] = [];
      const values: unknown[] = [];
      if (input.name !== undefined) {
        fields.push(`name = $${fields.length + 1}`);
        values.push(input.name);
      }
      if (input.type !== undefined) {
        fields.push(`type = $${fields.length + 1}`);
        values.push(input.type);
      }
      if (input.url !== undefined) {
        fields.push(`url = $${fields.length + 1}`);
        values.push(input.url);
      }
      if (input.headers !== undefined) {
        fields.push(`headers = $${fields.length + 1}::jsonb`);
        values.push(JSON.stringify(input.headers));
      }
      if (input.requestTimeoutMinutes !== undefined) {
        fields.push(`request_timeout_minutes = $${fields.length + 1}`);
        values.push(input.requestTimeoutMinutes);
      }
      if (input.botContextTokens !== undefined) {
        fields.push(`bot_context_tokens = $${fields.length + 1}`);
        values.push(input.botContextTokens);
      }
      if (input.llmCandidates !== undefined) {
        fields.push(`llm_candidates = $${fields.length + 1}::jsonb`);
        values.push(candidatesWithIds(input.llmCandidates));
      }
      if (input.embeddingCandidates !== undefined) {
        fields.push(`embedding_candidates = $${fields.length + 1}::jsonb`);
        values.push(candidatesWithIds(input.embeddingCandidates));
      }

      if (media) {
        fields.push(`media_candidates = $${fields.length + 1}::jsonb`);
        values.push(JSON.stringify(media));
      }

      if (fields.length > 0) {
        values.push(id);
        await client.query(
          `UPDATE ai_servers SET ${fields.join(', ')}, connection_version = gen_random_uuid(),
            updated_at = EXTRACT(EPOCH FROM NOW())::BIGINT WHERE id = $${values.length}`,
          values,
        );
      }

      if (models) {
        for (const [role, modelName] of Object.entries(models)) {
          await client.query(
            `
              INSERT INTO ai_server_models (server_id, role, model_name)
              VALUES ($1, $2, $3)
              ON CONFLICT (server_id, role) DO UPDATE SET model_name = EXCLUDED.model_name
            `,
            [id, role, modelName ?? ''],
          );
        }
      }

      const [after] = await this.listAiServers(client, id);
      for (const role of ['llm', 'narration'] as const) {
        const choice = defaults[role];
        if (choice?.serverId === id && !after.llmCandidates.some(candidate => candidate.id === choice.modelId)) {
          throw new ActiveModelConflict('Choose another default LLM or clear the selection', role);
        }
      }
      let headersChanged = false;
      if (input.removeDefaultEmbeddingId !== undefined) {
        if (!input.expectedVersion || defaults.embedding?.serverId !== id || defaults.embedding.modelId !== input.removeDefaultEmbeddingId
          || !before.embeddingCandidates.some(candidate => candidate.id === input.removeDefaultEmbeddingId)
          || after.embeddingCandidates.some(candidate => candidate.id === input.removeDefaultEmbeddingId)) {
          throw new ActiveModelConflict('Default embedding selection changed. Reopen the editor.');
        }
        await EmbeddingStore.deactivate(client);
      } else if (defaults.embedding?.serverId === id) {
        const oldModel = before.embeddingCandidates.find((candidate) => candidate.id === defaults.embedding?.modelId);
        const newModel = after.embeddingCandidates.find((candidate) => candidate.id === defaults.embedding?.modelId);
        if (!oldModel || !newModel || before.url !== after.url || before.type !== after.type
          || !isDeepStrictEqual(embeddingIndexSettings(oldModel), embeddingIndexSettings(newModel))) {
          throw new ActiveModelConflict('Choose another default embedding model or clear the selection', 'embedding');
        }
        headersChanged = !isDeepStrictEqual(before.headers, after.headers);
        if (headersChanged) await EmbeddingStore.headersChanged(client);
      }
      for (const role of DEFAULT_MEDIA_MODEL_ROLES) {
        const choice = defaults[role];
        if (choice?.serverId === id && !after.mediaCandidates.some((model) => model.role === role && model.id === choice.modelId)) {
          throw new ActiveModelConflict('Choose another default model or clear the selection', role);
        }
      }
      await client.query('COMMIT');
      if (headersChanged) onEmbeddingHeadersChanged?.();
      return after;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteAiServer(id: number): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const defaults = await this.lockDefaults(client);
      if (DEFAULT_AI_MODEL_ROLES.some(role => defaults[role]?.serverId === id)) throw new ActiveModelConflict('Clear the active model selections first');
      const result = await client.query('DELETE FROM ai_servers WHERE id = $1', [id]);
      await client.query('COMMIT');
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async lockDefaults(client: PoolClient): Promise<DefaultAiModels> {
    await client.query('SELECT singleton FROM embedding_control WHERE singleton FOR UPDATE');
    return this.defaultModels(client);
  }

  async defaultModels(db: Pool | PoolClient = this.pool): Promise<DefaultAiModels> {
    const { rows: [row] } = await db.query<DefaultAiModels>(`
      SELECT llm.value::jsonb AS llm, llm.key IS NOT NULL AS "llmExplicit", c.model_choice AS embedding,
        narration.value::jsonb AS narration, ocr.value::jsonb AS ocr, tts.value::jsonb AS tts, image.value::jsonb AS image,
        (SELECT jsonb_object_agg(split_part(key, '-', 2), value::int) FROM app_settings WHERE key = ANY($1)) AS concurrency,
        (SELECT jsonb_object_agg(split_part(key, '-', 2), value::int) FROM app_settings WHERE key = ANY($2)) AS "timeoutMinutes"
      FROM embedding_control c
      LEFT JOIN app_settings llm ON llm.key = 'default-llm-v1'
      LEFT JOIN app_settings narration ON narration.key = 'default-narration-v1'
      LEFT JOIN app_settings ocr ON ocr.key = 'default-ocr-v1'
      LEFT JOIN app_settings tts ON tts.key = 'default-tts-v1'
      LEFT JOIN app_settings image ON image.key = 'default-image-v1'
      WHERE c.singleton
    `, [concurrencyKeys, timeoutKeys]);
    // Accounts opened before the new limits have been seeded still use the same defaults.
    row.concurrency.narration ??= DEFAULT_NARRATION_CONCURRENCY;
    row.timeoutMinutes.narration ??= AI_MODEL_DEFAULT_TIMEOUT_MINUTES;
    return row;
  }

  async selectMedia(client: PoolClient, role: DefaultMediaModelRole, choice: ModelChoice | null): Promise<void> {
    if (choice && !await this.mediaEndpoint(role, choice, client)) {
      throw new ActiveModelConflict('Model candidate no longer exists', role);
    }
    await client.query(`INSERT INTO app_settings(key, value) VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [`default-${role}-v1`, JSON.stringify(choice)]);
  }

  private async mediaEndpoint(role: DefaultMediaModelRole, choice: ModelChoice, db: Pool | PoolClient = this.pool) {
    const [server] = await this.listAiServers(db, choice.serverId);
    const model = server?.mediaCandidates.find((candidate) => candidate.role === role && candidate.id === choice.modelId);
    return model ? { server, model } : null;
  }

  async resolveMedia(role: DefaultMediaModelRole) {
    const settings = await this.defaultModels();
    const choice = settings[role];
    const endpoint = choice && await this.mediaEndpoint(role, choice);
    if (!endpoint) return null;
    const { server, model } = endpoint;
    // APIBond also accepts a model override in the headers. The default owns model selection.
    const headers = Object.fromEntries(Object.entries(server.headers).filter(([name]) => name.toLowerCase() !== 'x-apibond-model'));
    return { server, model, headers, requestQueue: this.queues[role], timeoutMs: aiModelTimeoutMs(settings.timeoutMinutes[role]) };
  }

  async selectLlm(client: PoolClient, choice: ModelChoice | null, role: 'llm' | 'narration' = 'llm'): Promise<void> {
    if (choice && !(await this.listAiServers(client, choice.serverId))[0]?.llmCandidates.some((model) => model.id === choice.modelId)) {
      throw new ActiveModelConflict('LLM candidate no longer exists');
    }
    await client.query(`INSERT INTO app_settings(key, value) VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [`default-${role}-v1`, JSON.stringify(choice)]);
  }

  async embeddingEndpoint(choice: ModelChoice, db: Pool | PoolClient = this.pool): Promise<(EmbeddingEndpoint & { version: string }) | null> {
    const [server] = await this.listAiServers(db, choice.serverId);
    const model = server?.embeddingCandidates.find((candidate) => candidate.id === choice.modelId);
    if (!server || !model) return null;
    const { timeoutMinutes } = await this.defaultModels(db);
    return { model, baseUrl: server.url, headers: server.headers, version: server.connectionVersion,
      requestQueue: this.queues.embedding, timeoutMs: aiModelTimeoutMs(timeoutMinutes.embedding) };
  }

  async resolveNarration() {
    const { narration, timeoutMinutes } = await this.defaultModels();
    if (!narration) return null;
    const [server] = await this.listAiServers(this.pool, narration.serverId);
    const candidate = server?.llmCandidates.find(entry => entry.id === narration.modelId);
    if (!candidate) throw new ActiveModelConflict('Narration model no longer exists', 'narration');
    const headers = Object.fromEntries(Object.entries(server.headers).filter(([name]) => name.toLowerCase() !== 'x-apibond-model'));
    return { baseUrl: server.url, model: candidate.name, headers, preferences: candidate,
      requestQueue: this.queues.narration, timeoutMs: aiModelTimeoutMs(timeoutMinutes.narration) };
  }

  async resolveLlm(provided?: AiServer[]): Promise<ResolvedLlm | null> {
    const [settings, servers] = await Promise.all([this.defaultModels(), provided ?? this.listAiServers()]);
    const server = settings.llmExplicit ? servers.find((candidate) => candidate.id === settings.llm?.serverId)
      : servers.find((candidate) => candidate.llmCandidates.length > 0);
    const model = settings.llmExplicit ? server?.llmCandidates.find((candidate) => candidate.id === settings.llm?.modelId)
      : server?.llmCandidates[0];
    return server && model ? { ...server, candidate: model,
      botContextTokens: model.contextTokens === undefined ? server.botContextTokens : model.contextTokens,
      requestQueue: this.queues.llm, timeoutMs: aiModelTimeoutMs(settings.timeoutMinutes.llm),
      models: { ...server.models, llm: model.name } } : null;
  }
}
