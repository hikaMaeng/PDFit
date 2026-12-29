import { createRequire } from 'node:module';
import { readServerSentData } from '../../common/protocol/server-sent-data.js';
import { aiModelTimeoutMs } from '../../common/protocol/ai-model/index.js';
import { AiModelQueue, type AiModelQueueOptions } from './aiModelQueue.js';
import { AiModelRequestError, modelHttpFailure, modelStreamFailure, modelTransportFailure, safeModelBackend } from './aiModelFailure.js';
import type OutputTokenParameterPolicy from './llm-output-token-parameters.json';

export { AiModelRequestError } from './aiModelFailure.js';

export const AI_MODEL_REQUEST_TIMEOUT_MS = aiModelTimeoutMs();
export { AI_MODEL_PRIORITY } from './aiModelQueue.js';
// A PDF edit can include a million characters, each escaped as six JSON characters.
const MAX_TOOL_CALL_LENGTH = 6 * 1024 * 1024;
const MAX_TOOL_CALLS = 16;
const outputTokenPolicy = createRequire(import.meta.url)('./llm-output-token-parameters.json') as typeof OutputTokenParameterPolicy;
const outputTokenKeys = new Set(outputTokenPolicy.names.map((key) => key.replaceAll('_', '')));
const exactOutputTokenKeys = new Set(outputTokenPolicy.exactNames);
const providerOptions = new Set([
  'options', 'parameters', 'config', 'generationConfig', 'generation_config', 'inferenceConfig', 'inference_config',
  'textGenerationConfig', 'text_generation_config', 'extraBody', 'extra_body',
  'reasoning', 'thinking', 'thinkingConfig', 'thinking_config',
]);

function completionBody(payload: object): string {
  const body = { ...payload, stream: true };
  const settings = new WeakSet<object>([body]);
  return JSON.stringify(body, function (key, value: unknown) {
    if (!settings.has(this)) return value;
    if (exactOutputTokenKeys.has(key) || outputTokenKeys.has(key.replaceAll('_', '').toLowerCase())) {
      throw new AiModelRequestError('request-invalid', `LLM requests may not set ${key}.`, { code: 'OUTPUT_TOKEN_PARAMETER' });
    }
    if (providerOptions.has(key) && value && typeof value === 'object') settings.add(value);
    return value;
  });
}

export type AiChatToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type AiChatCompletion = { content: string; toolCalls: AiChatToolCall[] };
export type AiTokenUsage = { promptTokens?: number; cachedTokens?: number; completionTokens?: number };

const modelQueues = new Map<string, AiModelQueue>();

export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;
  return url.toString();
}

export function aiModelQueueKey(endpoint: string): string {
  const url = new URL(endpoint);
  return url.origin + url.pathname;
}

type ModelOptions = AiModelQueueOptions & {
  headers?: Record<string, string>;
  allowEmptyContent?: boolean;
  concurrency?: number;
  requestQueue?: AiModelQueue;
  request?: typeof fetch;
  onHttpStatus?: (status: number, backend?: string) => void;
  onRelaySession?: (session: string) => void;
  onTotalTokens?: (tokens: number) => void;
  onTokenUsage?: (usage: AiTokenUsage) => void;
  onDelta?: (text: string) => void;
  onReasoning?: () => void;
  onReasoningDelta?: (text: string) => void;
  onToolCallDelta?: (call: AiChatToolCall) => void;
};

type Reasoning = { reasoning_content?: unknown; reasoning?: unknown };
type Completion = {
  usage?: { total_tokens?: unknown; prompt_tokens?: unknown; completion_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown }; prompt_cache_hit_tokens?: unknown; cache_read_input_tokens?: unknown };
  error?: unknown;
  choices?: Array<{
    index?: number;
    delta?: { content?: unknown; tool_calls?: unknown } & Reasoning;
    message?: { content?: unknown; tool_calls?: unknown } & Reasoning;
    finish_reason?: string | null;
  }>;
};

// See docs/api.md#ai-model-requests. A worker owns the slot until the body settles.
export function streamAiCompletion(endpoint: string, payload: object, options: ModelOptions): Promise<string> {
  return queueCompletion(endpoint, options, async (active) => (await readAiCompletion(endpoint, payload, active, false)).content);
}

export function streamAiChatCompletion(endpoint: string, payload: object, options: ModelOptions): Promise<AiChatCompletion> {
  return queueCompletion(endpoint, options, (active) => readAiCompletion(endpoint, payload, active, true));
}

function queueCompletion<T>(endpoint: string, options: ModelOptions,
  read: (active: ModelOptions & { signal: AbortSignal }) => Promise<T>): Promise<T> {
  const work = (signal: AbortSignal) => read({ ...options, signal });
  if (options.requestQueue) return options.requestQueue.run(options, work);
  const key = aiModelQueueKey(endpoint);
  let queue = modelQueues.get(key);
  if (!queue) {
    queue = new AiModelQueue(undefined, () => modelQueues.delete(key));
    modelQueues.set(key, queue);
  }
  if (options.concurrency !== undefined) queue.setLimit(options.concurrency);
  return queue.run(options, work).finally(() => {
    if (queue.idle && modelQueues.get(key) === queue) modelQueues.delete(key);
  });
}

async function readAiCompletion(endpoint: string, payload: object, {
  headers: configuredHeaders, signal, request = fetch, allowEmptyContent, onTotalTokens, onTokenUsage, onDelta, onHttpStatus, onRelaySession, onReasoning, onReasoningDelta, onToolCallDelta,
}: ModelOptions & { signal: AbortSignal }, allowToolCalls: boolean): Promise<AiChatCompletion> {
  let content = '';
  let sawReasoning = false;
  const readUsage = (frame: Completion) => {
    const total = frame.usage?.total_tokens;
    if (typeof total === 'number' && Number.isSafeInteger(total) && total > 0) onTotalTokens?.(total);
    if (!frame.usage || !onTokenUsage) return;
    const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const promptTokens = count(frame.usage.prompt_tokens);
    const completionTokens = count(frame.usage.completion_tokens);
    const candidate = count(frame.usage.prompt_tokens_details?.cached_tokens) ?? count(frame.usage.prompt_cache_hit_tokens) ?? count(frame.usage.cache_read_input_tokens);
    const cachedTokens = candidate !== undefined && (promptTokens === undefined || candidate <= promptTokens) ? candidate : undefined;
    onTokenUsage({ ...(promptTokens !== undefined && { promptTokens }), ...(cachedTokens !== undefined && { cachedTokens }),
      ...(completionTokens !== undefined && { completionTokens }) });
  };
  let finishReason: string | null = null;
  const calls = new Map<number, AiChatToolCall>();
  let argumentSize = 0;
  const invalidToolCall = () => new Error('AI model returned an invalid tool call');
  const keepToolCalls = (value: unknown, streaming: boolean) => {
    if (!allowToolCalls || value == null) return;
    if (!Array.isArray(value) || value.length > MAX_TOOL_CALLS) throw invalidToolCall();
    for (const [position, item] of value.entries()) {
      const index = streaming ? item?.index ?? (value.length === 1 ? 0 : position) : position;
      if (!item || !Number.isInteger(index) || index < 0 || index >= MAX_TOOL_CALLS ||
          (item.type != null && item.type !== 'function')) throw invalidToolCall();
      const call = calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
      for (const field of [item.id, item.function?.name, item.function?.arguments]) {
        if (field != null && (typeof field !== 'string' || field.includes('\0'))) throw invalidToolCall();
      }
      call.id += item.id ?? '';
      call.function.name += item.function?.name ?? '';
      argumentSize += item.function?.arguments?.length ?? 0;
      if (argumentSize > MAX_TOOL_CALL_LENGTH * 2) throw invalidToolCall();
      call.function.arguments += item.function?.arguments ?? '';
      if (call.id.length > 256 || call.function.name.length > 128 || call.function.arguments.length > MAX_TOOL_CALL_LENGTH) {
        throw invalidToolCall();
      }
      calls.set(index, call);
      onToolCallDelta?.(call);
    }
  };
  const keep = (text: unknown) => {
    if (typeof text !== 'string') return;
    const clean = text.replaceAll('\0', '');
    content += clean;
    if (clean) onDelta?.(clean);
  };
  const keepReasoning = (value: Reasoning | undefined) => {
    const text = value?.reasoning_content || value?.reasoning;
    if (!text) return;
    if (!sawReasoning && !content) { sawReasoning = true; onReasoning?.(); }
    if (typeof text !== 'string' || !onReasoningDelta) return;
    const clean = text.replaceAll('\0', '');
    if (clean) onReasoningDelta(clean);
  };

  const headers = Object.fromEntries(Object.entries(configuredHeaders ?? {}).filter(([name]) =>
    !/^(accept|content-type)$/i.test(name)));
  let backend: string | undefined;
  let httpStatus: number | undefined;
  try {
    const response = await request(endpoint, {
      method: 'POST', headers: { ...headers, Accept: 'text/event-stream, application/json', 'Content-Type': 'application/json' },
      body: completionBody(payload), signal,
    });
    backend = safeModelBackend(response.headers.get('x-apibond-backend'));
    httpStatus = response.status;
    onHttpStatus?.(httpStatus, backend);
    if (!response.ok) throw await modelHttpFailure(response, backend);
    const relaySession = response.headers.get('x-apibond-session-id');
    if (relaySession && /^[a-z0-9][a-z0-9._:-]{0,255}$/i.test(relaySession)) onRelaySession?.(relaySession);
    if (/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      if (!response.body) throw new Error('AI model returned no stream');
      let done = false;
      for await (const data of readServerSentData(response.body, signal)) {
        if (data.trim() === '[DONE]') { done = true; break; }
        if (!data.trim()) continue;
        const frame = JSON.parse(data) as Completion | null;
        if (!frame || frame.error) throw modelStreamFailure(frame?.error, httpStatus, backend);
        readUsage(frame);
        const choice = frame.choices?.find((item) => (item.index ?? 0) === 0);
        keepReasoning(choice?.delta);
        keep(choice?.delta?.content);
        keepToolCalls(choice?.delta?.tool_calls, true);
        if (choice?.finish_reason) finishReason = choice.finish_reason;
      }
      if (!done && !finishReason) {
        throw new AiModelRequestError('transient-transport', 'AI stream ended before completion', {
          backend, httpStatus: response.status, code: 'STREAM_INTERRUPTED',
        });
      }
    } else {
      // Some compatible endpoints answer a streaming request with a complete JSON body.
      const frame = await response.json() as Completion | null;
      const choice = frame?.choices?.[0];
      if (!frame || frame.error || !choice?.message) throw new Error('AI model returned no message');
      readUsage(frame);
      keepReasoning(choice.message);
      keep(choice.message.content);
      keepToolCalls(choice.message.tool_calls, false);
      finishReason = choice.finish_reason ?? null;
      if (typeof choice.message.content !== 'string' && !calls.size && !(allowEmptyContent && finishReason === 'stop' && choice.message.content == null)) {
        throw new Error('AI model returned no message');
      }
    }
    signal.throwIfAborted();
    if (finishReason === 'length') {
      throw new AiModelRequestError('output-limit', 'AI model did not finish normally (length).', { backend, httpStatus, code: 'OUTPUT_LIMIT' });
    }
    if (finishReason && finishReason !== 'stop' && !(allowToolCalls && finishReason === 'tool_calls' && calls.size)) {
      throw new Error(`AI model did not finish normally (${finishReason}).`);
    }
    const toolCalls = Array.from(calls).sort(([left], [right]) => left - right).map(([, call]) => call);
    if (toolCalls.some(({ id, function: fn }) => !id.trim() || !fn.name.trim()) ||
        new Set(toolCalls.map(({ id }) => id)).size !== toolCalls.length) throw invalidToolCall();
    return { content, toolCalls };
  } catch (error) {
    signal.throwIfAborted();
    throw modelTransportFailure(error, httpStatus, backend) ?? error;
  }
}
