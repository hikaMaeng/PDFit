import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ActiveModelConflict, type AiServerInput, type PostgresSettingsStore } from '../services/settingsStore.js';
import { createAiProgressResponse, type EmbeddingService } from '@pdfit/pdfit/server';
import { INFERENCE_POLICY_ROUTE, parseInferencePolicy, AI_MODEL_MAX_TIMEOUT_MINUTES, isAiMediaModel, isAiModelTimeoutMinutes, MEDIA_MODEL_LIMIT, MEDIA_MODEL_TEXT_LIMIT } from '@pdfit/pdfit/common/protocol/ai-model';
import { translateDisplayTexts, type DisplayTranslationLanguage } from '../services/displayTranslation.js';
import { BOOK_BOT_MAX_CONTEXT_TOKENS, BOOK_BOT_MIN_CONTEXT_TOKENS, isBookBotContextTokens } from '@pdfit/pdfit/common/protocol/book-bot';
import { DEFAULT_AI_MODELS_ROUTE, EMBEDDING_TABLES_ROUTE, type AiServerSaved, isLanguageModel, isEmbeddingModel, parseDefaultAiModelUpdate } from '@pdfit/pdfit/common/protocol/embedding-search';

const DISPLAY_TRANSLATION_LANGUAGES = new Set<DisplayTranslationLanguage>(['en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja']);

function validBotContextTokens(value: unknown) {
  return value == null || isBookBotContextTokens(value);
}

const contextTokensError = `botContextTokens must be null or an integer from ${BOOK_BOT_MIN_CONTEXT_TOKENS} to ${BOOK_BOT_MAX_CONTEXT_TOKENS}.`;
const requestTimeoutError = `requestTimeoutMinutes must be an integer from 1 to ${AI_MODEL_MAX_TIMEOUT_MINUTES}.`;

function validSpecializedModels(models: unknown): boolean {
  if (models === undefined) return true;
  if (!models || typeof models !== 'object' || Array.isArray(models)) return false;
  const mediaApi = (models as Record<string, unknown>).mediaApi;
  if (mediaApi !== undefined && mediaApi !== '' && mediaApi !== 'apibond') return false;
  return ['vision', 'tts', 'ttsVoice', 'image', 'imageEdit', 'video'].every((key) => {
    const value = (models as Record<string, unknown>)[key];
    return value === undefined || (typeof value === 'string' && value.length <= MEDIA_MODEL_TEXT_LIMIT && !value.includes('\0'));
  });
}

function validCandidates(input: Partial<AiServerInput>): boolean {
  return ([input.llmCandidates, input.embeddingCandidates] as const).every((list) => list === undefined || (
    Array.isArray(list) && list.length <= 64 && new Set(list.flatMap((model) => model?.id ? [model.id] : [])).size
      === list.filter((model) => model?.id).length
  )) && (input.llmCandidates === undefined || input.llmCandidates.every(isLanguageModel))
    && (input.embeddingCandidates === undefined || input.embeddingCandidates.every(isEmbeddingModel))
    && (input.mediaCandidates === undefined || (Array.isArray(input.mediaCandidates)
      && input.mediaCandidates.length <= MEDIA_MODEL_LIMIT && input.mediaCandidates.every(isAiMediaModel)
      && input.mediaCandidates.filter(model => model.useForEdits).length <= 1
      && new Set(input.mediaCandidates.flatMap((model) => model.id ? [model.id] : [])).size
        === input.mediaCandidates.filter((model) => model.id).length));
}

/** The app appends the operation path, so a pasted chat completions endpoint is stored as its base URL. */
function aiServerBaseUrl(url: string): string {
  return url.trim().replace(/\/chat\/completions\/?$/i, '');
}

export function createSettingsRouter(
  store: PostgresSettingsStore, embedding: EmbeddingService, request?: typeof fetch,
): Router {
  const router = Router();

  router.get(INFERENCE_POLICY_ROUTE, async (_req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(parseInferencePolicy(await store.inferencePolicy())); }
    catch (error) { next(error); }
  });

  router.put(INFERENCE_POLICY_ROUTE, async (req, res, next) => {
    const policy = parseInferencePolicy(req.body);
    if (!policy) { res.sendStatus(400); return; }
    try { await store.saveInferencePolicy(policy); res.json(policy); }
    catch (error) { next(error); }
  });

  router.get(DEFAULT_AI_MODELS_ROUTE, async (_req, res, next) => {
    try { res.json(await store.defaultModels()); } catch (error) { next(error); }
  });

  router.patch(DEFAULT_AI_MODELS_ROUTE, async (req, res, next) => {
    const update = parseDefaultAiModelUpdate(req.body);
    if (!update) { res.sendStatus(400); return; }
    const { role: modelRole, choice: selected, concurrency, timeoutMinutes } = update;
    try {
      if (selected === undefined) {
        await store.setDefaultLimits(modelRole, concurrency, timeoutMinutes);
      } else if (modelRole !== 'embedding') {
        await embedding.store.transaction(async (client) => {
          await store.lockDefaults(client);
          if (modelRole === 'llm' || modelRole === 'narration') await store.selectLlm(client, selected, modelRole);
          else await store.selectMedia(client, modelRole, selected);
        });
      } else {
        const token = randomUUID();
        const endpoint = await embedding.store.transaction(async (client) => {
          await store.lockDefaults(client);
          const candidate = selected ? await store.embeddingEndpoint(selected, client) : null;
          if (selected && !candidate) throw new ActiveModelConflict('Embedding candidate no longer exists');
          await client.query('UPDATE embedding_control SET selection = $1 WHERE singleton', [token]);
          return candidate;
        });
        if (endpoint) {
          try {
            const input = ['PDFit index check', 'PDFit search check'].slice(0, endpoint.model.embeddingConcurrency);
            await embedding.client.embed(endpoint, input);
          } catch { res.status(502).json({ error: 'Embedding model check failed' }); return; }
        }
        await embedding.store.transaction(async (client) => {
          const { rows: [{ selection }] } = await client.query('SELECT selection FROM embedding_control WHERE singleton FOR UPDATE');
          const current = selected ? await store.embeddingEndpoint(selected, client) : null;
          if (selection !== token || (selected && (!current || current.version !== endpoint?.version))) {
            throw new ActiveModelConflict('Model settings changed during verification');
          }
          await embedding.store.activate(client, selected, current);
        });
        embedding.wake();
      }
      res.json(await store.defaultModels());
    } catch (error) {
      if (error instanceof ActiveModelConflict) { res.status(409).json({ error: error.message }); return; }
      next(error);
    }
  });

  router.get(EMBEDDING_TABLES_ROUTE, async (_req, res, next) => {
    try { res.json(await embedding.store.listTables()); } catch (error) { next(error); }
  });

  router.get('/ai-servers', async (_req: Request, res: Response) => {
    try {
      res.json(await store.listAiServers());
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  router.post('/ai-servers', async (req: Request, res: Response) => {
    const input = (req.body ?? {}) as Partial<AiServerInput>;
    const { name, type, url, headers = {}, models = {}, requestTimeoutMinutes, botContextTokens } = input;

    if (!name || typeof url !== 'string' || !url) {
      res.status(400).json({ error: 'name and url are required.' });
      return;
    }
    if (requestTimeoutMinutes !== undefined && !isAiModelTimeoutMinutes(requestTimeoutMinutes)) {
      res.status(400).json({ error: requestTimeoutError });
      return;
    }
    if (!validBotContextTokens(botContextTokens)) { res.status(400).json({ error: contextTokensError }); return; }
    if (!validCandidates(input)) { res.status(400).json({ error: 'Invalid model candidates' }); return; }
    if (!validSpecializedModels(models)) { res.status(400).json({ error: 'Invalid speech or media model settings' }); return; }

    try {
      const id = await store.createAiServer({
        name,
        type: type ?? 'openai-compat',
        url: aiServerBaseUrl(url),
        headers,
        models,
        requestTimeoutMinutes,
        botContextTokens,
        llmCandidates: input.llmCandidates,
        embeddingCandidates: input.embeddingCandidates,
        mediaCandidates: input.mediaCandidates,
      });
      const [server] = await store.listAiServers(undefined, id);
      res.status(201).json({ id, server } satisfies AiServerSaved);
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  router.patch('/ai-servers/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      res.status(400).json({ error: 'invalid server id' });
      return;
    }

    const patch = req.body ?? {};
    if (patch.url !== undefined && (typeof patch.url !== 'string' || !patch.url)) {
      res.status(400).json({ error: 'Invalid server URL.' }); return;
    }
    if (patch.url !== undefined) patch.url = aiServerBaseUrl(patch.url);
    if (patch.requestTimeoutMinutes !== undefined && !isAiModelTimeoutMinutes(patch.requestTimeoutMinutes)) {
      res.status(400).json({ error: requestTimeoutError });
      return;
    }
    if (!validBotContextTokens(patch.botContextTokens)) { res.status(400).json({ error: contextTokensError }); return; }
    if (!validCandidates(patch)) { res.status(400).json({ error: 'Invalid model candidates' }); return; }
    if (!validSpecializedModels(patch.models)) { res.status(400).json({ error: 'Invalid speech or media model settings' }); return; }
    try {
      const updated = await store.updateAiServer(id, patch, () => embedding.wake());
      if (!updated) {
        res.status(404).json({ error: 'server not found' });
        return;
      }
      res.json({ ok: true, id, server: updated } satisfies AiServerSaved & { ok: true });
    } catch (error) {
      if (error instanceof ActiveModelConflict) {
        res.status(409).json({ error: error.message, role: error.role });
        return;
      }
      res.status(500).json({ error: String(error) });
    }
  });

  router.delete('/ai-servers/:id', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      res.status(400).json({ error: 'invalid server id' });
      return;
    }

    try {
      const deleted = await store.deleteAiServer(id);
      if (!deleted) {
        res.status(404).json({ error: 'server not found' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      res.status(error instanceof ActiveModelConflict ? 409 : 500).json({ error: String(error) });
    }
  });

  router.post('/translations', async (req: Request, res: Response) => {
    const { texts, language } = req.body as { texts?: unknown; language?: unknown };
    if (!Array.isArray(texts) || texts.length < 1 || texts.length > 50 || texts.some((text) => typeof text !== 'string' || text.length > 200)) {
      res.status(400).json({ error: 'texts must contain 1-50 strings of at most 200 characters.' });
      return;
    }
    if (typeof language !== 'string' || !DISPLAY_TRANSLATION_LANGUAGES.has(language as DisplayTranslationLanguage)) {
      res.status(400).json({ error: 'unsupported target language.' });
      return;
    }

    const progress = createAiProgressResponse(req, res);
    try {
      const server = await store.resolveLlm();
      if (!server) {
        res.status(503).json({ error: 'Configure an AI server with an LLM model to translate display names.' });
        return;
      }
      const translations = await translateDisplayTexts(
        server, texts as string[], language as DisplayTranslationLanguage, progress.report, request,
      );
      progress.send(200, { translations });
    } catch (error) {
      progress.send(502, { error: String(error) });
    }
  });

  return router;
}
