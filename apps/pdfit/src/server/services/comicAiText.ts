import { sendInference } from '@pdfit/pdfit/server';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { validTokenBias, aiModelTimeoutMs, chatPreferences, type ChatSettings } from '@pdfit/pdfit/common/protocol/ai-model';
import { AI_MODEL_PRIORITY, AiModelQueue, chatCompletionsUrl, type ComicAiTextSelection } from '@pdfit/pdfit/server';
import type { PostgresSettingsStore } from './settingsStore.js';

type Settings = Pick<PostgresSettingsStore, 'defaultModels' | 'listAiServers'>;
type TextInput = {
  messages: readonly { role: string; content: string }[];
  response_format?: { type?: unknown };
  reasoning_effort?: unknown;
  logit_bias?: unknown;
  chat_template_kwargs?: unknown;
};

function positiveSafeInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validRecoveryScene(scene: unknown): boolean {
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return false;
  const { page, action, dialogue } = scene as Record<string, unknown>;
  return positiveSafeInteger(page) && typeof action === 'string' && action.trim().length > 0 && Array.isArray(dialogue);
}

const causalAssignments = new Set([
  'objectives', 'episode_match', 'visuals', 'scenario_outline', 'draft_scene_group', 'critique', 'revise_scene_group', 'revise_scene_leaf', 'revision',
]);

function allowsThinkingDisabled(model: string, input: TextInput): boolean {
  const kwargs = input.chat_template_kwargs;
  const format = input.response_format?.type;
  if (!kwargs || typeof kwargs !== 'object' || Array.isArray(kwargs) || Object.keys(kwargs).length !== 1 ||
      !Object.hasOwn(kwargs, 'enable_thinking') || (kwargs as { enable_thinking?: unknown }).enable_thinking !== false ||
      !['qwen4-35b', 'qwen4-35b-a3b'].includes(model.toLowerCase()) || input.reasoning_effort !== 'none' ||
      (format !== 'json_schema' && format !== 'json_object')) return false;

  let context: unknown;
  try { context = JSON.parse(input.messages[1].content); } catch { return false; }
  if (!context || typeof context !== 'object' || Array.isArray(context)) return false;
  const { assignment, verificationScope, language, recoveryScope, completeStory, firstScene, scenes, lessonPlan, timeoutRecovery } =
    context as Record<string, unknown>;
  const locale = typeof language === 'string' ? language.split('-', 1)[0] : '';
  if (locale.length !== 2 || !/^[kK][oO]/.test(locale)) return false;
  if (assignment === 'lesson_review' || assignment === 'volume_review') return timeoutRecovery === true;
  if (typeof assignment === 'string' && causalAssignments.has(assignment) &&
      lessonPlan && typeof lessonPlan === 'object' && !Array.isArray(lessonPlan) &&
      'causal' in lessonPlan && lessonPlan.causal === true) return true;
  if (assignment === 'verify_scene_leaf') {
    return verificationScope === 'facts' || verificationScope === 'continuity';
  }
  return assignment === 'revise_scene_group' && recoveryScope === 'timed_out_revision' && completeStory === true &&
    positiveSafeInteger(firstScene) && Array.isArray(scenes) && scenes.length >= 1 && scenes.length <= 2 &&
    scenes.every(validRecoveryScene);
}

export function comicAiChatBody(model: string, input: TextInput, preferences?: ChatSettings) {
  return {
    model, messages: input.messages.map(({ role, content }) => ({ role, content })),
    response_format: input.response_format, reasoning_effort: input.reasoning_effort, logit_bias: input.logit_bias,
    ...chatPreferences(preferences),
    ...(preferences?.reasoning !== true && allowsThinkingDisabled(model, input) && { chat_template_kwargs: { enable_thinking: false } }),
  };
}

export function createComicAiText(settings: Settings, request: typeof fetch,
  queue = new AiModelQueue()) {
  // docs/study-comics.md#기본-llm
  const router = Router();
  async function resolve(): Promise<ComicAiTextSelection | null> {
    const choice = (await settings.defaultModels()).llm;
    if (!choice) return null;
    const [server] = await settings.listAiServers(undefined, choice.serverId);
    const candidate = server?.llmCandidates.find(model => model.id === choice.modelId);
    return candidate && server ? { ...choice, connectionVersion: server.connectionVersion, model: candidate.name } : null;
  }

  router.post('/chat/completions', async (req, res, next) => {
    const { selection, request: input } = req.body ?? {};
    if (!Number.isSafeInteger(selection?.serverId) || selection.serverId < 1 || typeof selection.modelId !== 'string' ||
        typeof selection.connectionVersion !== 'string' || typeof selection.model !== 'string' ||
        !Array.isArray(input?.messages) || input.messages.length !== 2 ||
        input.messages[0]?.role !== 'system' || input.messages[1]?.role !== 'user' ||
        input.messages.some((message: { content?: unknown }) => typeof message.content !== 'string') ||
        (input.logit_bias !== undefined && !validTokenBias(input.logit_bias))) {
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
        let language: string | undefined;
        try {
          const data = JSON.parse(input.messages[1].content);
          if (typeof data?.language === 'string') language = data.language;
        } catch { /* Plain text carries no target language. */ }
        const response = await sendInference(request, chatCompletionsUrl(server.url), { kind: 'comic', language }, {
          method: 'POST',
          headers: { ...server.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
          // ComicAI submits two text messages. Authentication and destination come from PDFit settings.
          body: comicAiChatBody(model.name, input, model),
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
