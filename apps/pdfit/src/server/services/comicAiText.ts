import { createHash, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { aiModelTimeoutMs } from '@pdfit/pdfit/common/protocol/ai-model';
import { AI_MODEL_PRIORITY, AiModelQueue, chatCompletionsUrl, type ComicAiTextSelection } from '@pdfit/pdfit/server';
import type { PostgresSettingsStore } from './settingsStore.js';

type Settings = Pick<PostgresSettingsStore, 'defaultModels' | 'listAiServers'>;
const hash = (secret: string) => createHash('sha256').update(secret).digest();

function validLogitBias(value: unknown): boolean {
  return value === undefined || Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([id, bias]) => /^(0|[1-9][0-9]{0,9})$/.test(id) &&
      typeof bias === 'number' && Number.isFinite(bias) && bias >= -100 && bias <= 100));
}

export function createComicAiText(settings: Settings, apiToken: string | undefined, request: typeof fetch,
  queue = new AiModelQueue()) {
  // docs/study-comics.md#기본-llm
  const router = Router();
  const tokenHash = apiToken ? hash('Bearer ' + apiToken) : null;
  async function resolve(): Promise<ComicAiTextSelection | null> {
    const choice = (await settings.defaultModels()).llm;
    if (!choice) return null;
    const [server] = await settings.listAiServers(undefined, choice.serverId);
    const candidate = server?.llmCandidates.find(model => model.id === choice.modelId);
    return candidate && server ? { ...choice, connectionVersion: server.connectionVersion, model: candidate.name } : null;
  }

  router.post('/chat/completions', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!tokenHash || !timingSafeEqual(tokenHash, hash(req.get('authorization') ?? ''))) {
      res.sendStatus(401);
      return;
    }
    const { selection, request: input } = req.body ?? {};
    if (!Number.isSafeInteger(selection?.serverId) || selection.serverId < 1 || typeof selection.modelId !== 'string' ||
        typeof selection.connectionVersion !== 'string' || typeof selection.model !== 'string' ||
        !Array.isArray(input?.messages) || input.messages.length !== 2 ||
        input.messages[0]?.role !== 'system' || input.messages[1]?.role !== 'user' ||
        input.messages.some((message: { content?: unknown }) => typeof message.content !== 'string') ||
        !validLogitBias(input.logit_bias)) {
      res.sendStatus(400);
      return;
    }
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    try {
      const [server] = await settings.listAiServers(undefined, selection.serverId);
      const model = server?.llmCandidates.find(candidate => candidate.id === selection.modelId);
      if (!server || !model || server.connectionVersion !== selection.connectionVersion || model.name !== selection.model) {
        res.status(409).json({ error: 'The PDFit model connection changed. Retry with the current default LLM.' });
        return;
      }
      const { timeoutMinutes } = await settings.defaultModels();
      await queue.run({ signal: abort.signal, priority: AI_MODEL_PRIORITY.interactive,
        timeoutMs: aiModelTimeoutMs(timeoutMinutes.llm) }, async (signal) => {
        const response = await request(chatCompletionsUrl(server.url), {
          method: 'POST',
          headers: { ...server.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
          // ComicAI submits two text messages. Authentication and destination come from PDFit settings.
          body: JSON.stringify({
            model: model.name, messages: input.messages.map(({ role, content }: { role: string; content: string }) => ({ role, content })),
            response_format: input.response_format, reasoning_effort: input.reasoning_effort, logit_bias: input.logit_bias,
          }),
          signal, redirect: 'error',
        });
        res.status(response.status).type('application/json');
        if (!response.body) res.end();
        else await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res, { signal });
      });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) next(error);
      else res.status(502).json({ error: 'The PDFit model endpoint could not be reached.' });
    } finally { res.off('close', onClose); }
  });

  return { router, resolve };
}
