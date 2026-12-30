import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { defaultInferencePolicy, type InferencePolicy } from '../../common/protocol/ai-model/index.js';
import { AiModelRequestError } from './aiModelFailure.js';
import { koreanTokenBias } from './koreanTokenBias.js';
import type OutputTokenParameterPolicy from './llm-output-token-parameters.json';

const outputTokenPolicy = createRequire(import.meta.url)('./llm-output-token-parameters.json') as typeof OutputTokenParameterPolicy;
const outputTokenKeys = new Set(outputTokenPolicy.names.map((key) => key.replaceAll('_', '')));
const exactOutputTokenKeys = new Set(outputTokenPolicy.exactNames);
const providerOptions = new Set([
  'options', 'parameters', 'config', 'generationConfig', 'generation_config', 'inferenceConfig', 'inference_config',
  'textGenerationConfig', 'text_generation_config', 'extraBody', 'extra_body',
  'reasoning', 'thinking', 'thinkingConfig', 'thinking_config',
]);

function completionBody(body: object): string {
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

export type ChatContext = {
  kind: 'chat' | 'translation' | 'ocr' | 'vision' | 'summary' | 'tags' | 'comic' | 'robo' | 'selection';
  language?: string;
  question?: string;
};
type Context = ChatContext | { kind: 'speech' | 'image' | 'embedding'; language?: never; question?: never };
export type AccountPolicy = InferencePolicy & { previousPrompts?: string[] };
const policies = new WeakMap<typeof fetch, { read: () => Promise<AccountPolicy>; transport: typeof fetch }>();
const events = channel('pdfit.inference.policy');

// The transport is unique per account. Never put an account's settings in process-wide defaults.
export function withInferencePolicy(transport: typeof fetch, read: () => Promise<AccountPolicy>): typeof fetch {
  const scoped: typeof fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (/\/(?:chat\/completions|completions|responses|embeddings|audio\/(?:speech|transcriptions)|images\/(?:generations|edits))\/?$/i.test(path)) {
      return Promise.reject(new Error('Inference must use sendInference'));
    }
    return transport(input, init);
  };
  policies.set(scoped, { read, transport });
  return scoped;
}

export function promptDigest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

type Message = { role?: string; content?: unknown };
type ChatBody = {
  model?: string; messages?: Message[]; temperature?: number; reasoning_effort?: string;
  logit_bias?: Record<string, number>; chat_template_kwargs?: { enable_thinking?: boolean };
};

export async function sendInference(request: typeof fetch, url: string | URL, context: Context,
  init: Omit<RequestInit, 'body'> & { body: object }) {
  const account = policies.get(request);
  const policy: AccountPolicy = account ? await account.read() : defaultInferencePolicy;
  const { body, ...options } = init;
  const kind = context?.kind ?? 'chat';
  let encoded: BodyInit;
  let prompt = 'off';
  let bias = 'off';
  let tokens = 0;
  if (context && (context.kind === 'image' || context.kind === 'speech' || context.kind === 'embedding')) {
    if ('messages' in body) throw new Error('Chat messages require a chat context');
    encoded = body instanceof FormData || body instanceof ArrayBuffer ? body : JSON.stringify(body);
  } else {
    const chat: ChatBody = { ...body };
    const messages = chat.messages;
    if (policy.systemPrompt && Array.isArray(messages)) {
      const first = messages[0];
      if (first?.role === 'system' && first.content === policy.systemPrompt) prompt = 'present';
      else {
        const old = first?.role === 'system' && typeof first.content === 'string' &&
          policy.previousPrompts?.includes(promptDigest(first.content));
        chat.messages = [{ role: 'system', content: policy.systemPrompt }, ...messages.slice(old ? 1 : 0)];
        prompt = old ? 'replaced' : 'inserted';
      }
    }
    if (policy.temperature !== null) chat.temperature = policy.temperature;
    if (policy.reasoning !== null) {
      chat.reasoning_effort = policy.reasoning ? 'medium' : 'none';
      if (chat.chat_template_kwargs?.enable_thinking !== undefined) {
        chat.chat_template_kwargs = { ...chat.chat_template_kwargs, enable_thinking: policy.reasoning };
      }
    }
    const model = chat.model ?? '';
    const language = context?.language ?? (/\p{Script=Hangul}/u.test(context?.question ?? '') ? 'ko' : '');
    const korean = /^ko(?:[-_]|$)/i.test(language) && !['ocr', 'vision', 'selection'].includes(kind);
    const preset = korean && policy.suppressHan ? await koreanTokenBias(model, policy.hanBias) : undefined;
    // ComicAI can submit the entire built-in -80 table. Its copy must not keep
    // suppression enabled after the account turns it off or changes the language.
    if (kind === 'comic' && !preset && chat.logit_bias) {
      const incoming = chat.logit_bias;
      const builtIn = await koreanTokenBias(model, defaultInferencePolicy.hanBias);
      if (builtIn && Object.keys(builtIn).every(id => incoming[id] === builtIn[id])) {
        const extras = Object.entries(incoming).filter(([id]) => !Object.hasOwn(builtIn, id));
        if (extras.length) chat.logit_bias = Object.fromEntries(extras);
        else delete chat.logit_bias;
      }
    }
    const custom = Object.hasOwn(policy.modelBias, model) ? policy.modelBias[model] : undefined;
    if (preset || custom) {
      chat.logit_bias = preset && !custom && !chat.logit_bias ? preset : { ...chat.logit_bias, ...preset, ...custom };
      bias = preset ? 'korean' : 'custom';
    } else if (chat.logit_bias) bias = 'caller';
    if (events.hasSubscribers && chat.logit_bias) tokens = Object.keys(chat.logit_bias).length;
    encoded = completionBody(chat);
  }
  options.signal?.throwIfAborted();
  if (events.hasSubscribers) events.publish({ kind, prompt, bias, tokens });
  const dispatch = account?.transport ?? request;
  return dispatch(url, { ...options, body: encoded });
}
