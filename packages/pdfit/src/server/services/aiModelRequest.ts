import { createRequire } from 'node:module';
import { readServerSentData } from '../../common/protocol/server-sent-data.js';
import { aiModelTimeoutMs, type AiModelProgress } from '../../common/protocol/ai-model/index.js';
import { AiModelRequestError, modelHttpFailure, modelStreamFailure, modelTransportFailure, safeModelBackend } from './aiModelFailure.js';
import type OutputTokenParameterPolicy from './llm-output-token-parameters.json';

export { AiModelRequestError } from './aiModelFailure.js';

export const AI_MODEL_REQUEST_TIMEOUT_MS = aiModelTimeoutMs();
export const AI_MODEL_PRIORITY = { background: 0, interactive: 1, foreground: 2 } as const;
const MAX_COMPLETION_LENGTH = 256 * 1024;
const MAX_TOOL_CALL_LENGTH = 32 * 1024;
const MAX_TOOL_CALLS = 16;
const outputTokenPolicy = createRequire(import.meta.url)('./llm-output-token-parameters.json') as typeof OutputTokenParameterPolicy;
const outputTokenKeys = new Set(outputTokenPolicy.names.map((key) => key.replaceAll('_', '')));
const exactOutputTokenKeys = new Set(outputTokenPolicy.exactNames);
const providerOptions = new Set([
  'options', 'parameters', 'config', 'generationConfig', 'generation_config', 'inferenceConfig', 'inference_config',
  'textGenerationConfig', 'text_generation_config', 'extraBody', 'extra_body',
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

type QueueStats = { active: number; pending: number; limit: number };
type QueueEntry = { priority: number; start(stats: QueueStats): Promise<void> };
type ModelQueue = { limit: number; active: number; pending: QueueEntry[] };
const modelQueues = new Map<string, ModelQueue>();

function pumpModelQueue(key: string, queue: ModelQueue) {
  while (queue.active < queue.limit) {
    const entry = queue.pending.shift();
    if (!entry) break;
    queue.active += 1;
    void entry.start({ active: queue.active, pending: queue.pending.length, limit: queue.limit }).finally(() => {
      queue.active -= 1;
      pumpModelQueue(key, queue);
    });
  }
  if (queue.active === 0 && queue.pending.length === 0 && modelQueues.get(key) === queue) modelQueues.delete(key);
}

export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;
  return url.toString();
}

export function aiModelQueueKey(endpoint: string): string {
  const url = new URL(endpoint);
  return url.origin + url.pathname;
}

type ModelOptions = {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  queueSignal?: AbortSignal;
  allowEmptyContent?: boolean;
  concurrency?: number;
  priority?: number;
  timeoutMs?: number | (() => number);
  onQueued?: (stats: QueueStats) => void;
  onStarted?: (stats: QueueStats) => void;
  onProgress?: (phase: AiModelProgress) => void;
  request?: typeof fetch;
  onHttpStatus?: (status: number, backend?: string) => void;
  onDelta?: (text: string) => void;
  onReasoning?: () => void;
  onReasoningDelta?: (text: string) => void;
  onToolCallDelta?: (call: AiChatToolCall) => void;
};

type Reasoning = { reasoning_content?: unknown; reasoning?: unknown };
type Completion = {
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

async function queueCompletion<T>(endpoint: string, options: ModelOptions,
  read: (active: ModelOptions & { signal: AbortSignal }) => Promise<T>): Promise<T> {
  const { concurrency, queueSignal, priority = AI_MODEL_PRIORITY.background, onQueued, onStarted } = options;
  const waitingSignal = queueSignal ?? options.signal;
  waitingSignal?.throwIfAborted();
  const key = aiModelQueueKey(endpoint);
  const queue = modelQueues.get(key) ?? { limit: 1, active: 0, pending: [] };
  if (concurrency !== undefined && Number.isSafeInteger(concurrency) && concurrency > 0) queue.limit = concurrency;
  modelQueues.set(key, queue);
  return new Promise((resolve, reject) => {
    const entry: QueueEntry = {
      priority,
      async start(stats) {
        waitingSignal?.removeEventListener('abort', abortWaiting);
        try {
          const timeoutMs = typeof options.timeoutMs === 'function' ? options.timeoutMs() : options.timeoutMs ?? AI_MODEL_REQUEST_TIMEOUT_MS;
          const deadline = AbortSignal.timeout(timeoutMs);
          const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
          onStarted?.(stats);
          options.onProgress?.('running');
          signal.throwIfAborted();
          resolve(await read({ ...options, signal }));
        } catch (error) { reject(error); }
      },
    };
    function abortWaiting() {
      const index = queue.pending.indexOf(entry);
      if (index < 0) return;
      queue.pending.splice(index, 1);
      reject(waitingSignal?.reason);
      pumpModelQueue(key, queue);
    }
    const firstLower = queue.pending.findIndex((pending) => pending.priority < priority);
    const position = firstLower < 0 ? queue.pending.length : firstLower;
    queue.pending.splice(position, 0, entry);
    waitingSignal?.addEventListener('abort', abortWaiting, { once: true });
    try {
      onQueued?.({ active: queue.active, pending: queue.pending.length, limit: queue.limit });
      if (queue.active + position >= queue.limit) options.onProgress?.('queued');
    }
    catch (error) {
      waitingSignal?.removeEventListener('abort', abortWaiting);
      const index = queue.pending.indexOf(entry);
      if (index >= 0) queue.pending.splice(index, 1);
      reject(error);
    }
    pumpModelQueue(key, queue);
  });
}

async function readAiCompletion(endpoint: string, payload: object, {
  headers: configuredHeaders, signal, request = fetch, allowEmptyContent, onDelta, onHttpStatus, onReasoning, onReasoningDelta, onToolCallDelta,
}: ModelOptions & { signal: AbortSignal }, allowToolCalls: boolean): Promise<AiChatCompletion> {
  let content = '';
  let reasoningLength = 0;
  let sawReasoning = false;
  let finishReason: string | null = null;
  const calls = new Map<number, AiChatToolCall>();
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
    if (content.length + clean.length > MAX_COMPLETION_LENGTH) throw new Error('AI response exceeds the size limit');
    content += clean;
    if (clean) onDelta?.(clean);
  };
  const keepReasoning = (value: Reasoning | undefined) => {
    const text = value?.reasoning_content || value?.reasoning;
    if (!text) return;
    if (!sawReasoning && !content) { sawReasoning = true; onReasoning?.(); }
    if (typeof text !== 'string' || !onReasoningDelta) return;
    const clean = text.replaceAll('\0', '');
    reasoningLength += clean.length;
    if (reasoningLength > MAX_COMPLETION_LENGTH) throw new Error('AI reasoning exceeds the size limit');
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
    if (/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      if (!response.body) throw new Error('AI model returned no stream');
      let done = false;
      for await (const data of readServerSentData(response.body)) {
        if (data.trim() === '[DONE]') { done = true; break; }
        if (!data.trim()) continue;
        const frame = JSON.parse(data) as Completion | null;
        if (!frame || frame.error) throw modelStreamFailure(frame?.error, httpStatus, backend);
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
      if (frame?.error || !choice?.message) throw new Error('AI model returned no message');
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
