import { randomUUID } from 'node:crypto';
import { actionCatalog, actionFor, validateActionArgs } from '../common/actions.js';
import { BOT2_PATH, isRecord, type Bot2Artifact, type Bot2Command, type Bot2Context } from '../common/protocol/bot2/index.js';
import type { Bot2Media, Bot2ModelTool, Bot2RouterOptions } from './types.js';

const text = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const object = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name: string, description: string, parameters: Record<string, unknown>): Bot2ModelTool =>
  ({ type: 'function', function: { name, description, parameters } });

const readTools = [
  tool('discover_actions', 'Find available PDFit UI actions and their arguments. Omit query for an overview. Send an exact action ID for its full input schema.', object({ query: text, action: text }, [])),
  tool('execute_action', 'Execute one discovered PDFit action using its exact ID and arguments. Wait for the receipt before declaring success. Use discover_actions for the arguments.',
    object({ action: text, args: { type: 'object', additionalProperties: true } })),
];

const artifactTools = [
  tool('create_quiz', 'Create an interactive multiple-choice quiz with answer explanations.', object({ title: text,
    questions: { type: 'array', minItems: 1, maxItems: 30, items: object({ question: text,
      choices: { type: 'array', minItems: 2, maxItems: 8, items: text }, correctIndex: integer, explanation: text }) } })),
  tool('create_diagram', 'Create an editable node-and-edge concept diagram. Every edge must refer to an existing node ID.', object({ title: text,
    nodes: { type: 'array', minItems: 1, maxItems: 40, items: object({ id: text, label: text }) },
    edges: { type: 'array', maxItems: 100, items: object({ from: text, to: text, label: text }, ['from', 'to']) } })),
];

export function bot2Tools(options: Bot2RouterOptions): Bot2ModelTool[] {
  return [
    ...readTools, ...artifactTools,
    ...(options.searchBook ? [tool('search_book', 'Search the current or specified book by meaning, including stored page and note evidence.',
      object({ query: text, folder: text, filename: text, driveFileId: text }, ['query']))] : []),
    ...(options.searchLibrary ? [tool('search_library', 'Search semantic OCR across the accessible library.', object({ query: text }))] : []),
    ...(options.generateImage ? [tool('generate_image', 'Create a visual explanation or learning image. The image is attached to this conversation.',
      object({ title: text, prompt: text }))] : []),
    ...(options.synthesizeAudio ? [tool('speak', 'Create spoken audio from supplied text and attach it to this conversation.', object({ title: text, text }))] : []),
  ];
}

// The settings API can return actual authentication headers. Never pass those or other credentials to a model.
const sensitiveKey = /^(?:headers?|authorization|proxy-authorization|cookie|set-cookie|(?:api|access|refresh|private|client)[-_]?(?:key|token|secret)|(?:bearer|auth|session)[-_]?token|password|secret|credentials?|token|(?:image)?base64|bytes)$/i;
function safeString(value: string) {
  return value.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|password|secret)=)[^&#\s]+/gi, '$1[redacted]');
}

export function sanitizeData(value: unknown, depth = 0): unknown {
  if (depth > 24) return '[nested data omitted]';
  if (typeof value === 'string') return safeString(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(item => sanitizeData(item, depth + 1));
  if (!isRecord(value)) return null;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !sensitiveKey.test(key))
    .map(([key, item]) => [key, sanitizeData(item, depth + 1)]));
}

// Bound large input materials separately from model output. The model can request a narrower range.
export function modelData(value: unknown): string {
  const safe = JSON.stringify(sanitizeData(value));
  if (safe.length <= 120_000) return safe;
  return JSON.stringify({ status: 'partial', message: 'Result is too large to include in full. Request a narrower range.', preview: safe.slice(0, 100_000) });
}

function discover(args: Record<string, unknown>, context: Bot2Context) {
  const available = actionCatalog.filter(spec => !spec.surfaces || spec.surfaces.includes(context.surface));
  if (typeof args.action === 'string') {
    const found = available.find(spec => spec.id === args.action);
    return found ? { status: 'done', action: found } : { status: 'failed', message: 'Action is unavailable on this surface.' };
  }
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const matches = query ? available.filter(spec => [spec.id, spec.label, spec.description].join(' ').toLowerCase().includes(query)) : available;
  return { status: 'done', actions: matches.map(({ id, label, description, kind }) => ({ id, label, description, kind })),
    message: 'Call discover_actions with an exact action ID to get the full argument schema.' };
}

export type Bot2Invocation = { result: unknown; status: 'done' | 'failed' | 'unknown'; artifact?: Bot2Artifact; media?: Bot2Media } | { command: Bot2Command };
const okay = (result: unknown): Bot2Invocation => ({ result, status: 'done' });
const failed = (message: string): Bot2Invocation => ({ result: { status: 'failed', message }, status: 'failed' });
const nonempty = (value: unknown, max = 64_000): value is string => typeof value === 'string' && !!value.trim() && value.length <= max;

function quiz(args: Record<string, unknown>): Bot2Invocation {
  if (!nonempty(args.title, 300) || !Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 30) return failed('Invalid quiz title or questions.');
  const questions = args.questions;
  if (!questions.every(q => isRecord(q) && nonempty(q.question, 4000) && Array.isArray(q.choices) && q.choices.length >= 2 && q.choices.length <= 8 &&
      q.choices.every(c => nonempty(c, 1000)) && Number.isInteger(q.correctIndex) && (q.correctIndex as number) >= 0 && (q.correctIndex as number) < q.choices.length && nonempty(q.explanation, 4000))) {
    return failed('Invalid quiz questions or answers.');
  }
  const artifact: Bot2Artifact = { id: randomUUID(), kind: 'quiz', title: args.title, data: { questions } };
  return { result: { status: 'done', artifactId: artifact.id, questions: questions.length }, status: 'done', artifact };
}

function diagram(args: Record<string, unknown>): Bot2Invocation {
  if (!nonempty(args.title, 300) || !Array.isArray(args.nodes) || args.nodes.length < 1 || args.nodes.length > 40 || !Array.isArray(args.edges) || args.edges.length > 100) return failed('Invalid diagram.');
  const ids = new Set<string>();
  for (const node of args.nodes) {
    if (!isRecord(node) || !nonempty(node.id, 100) || !nonempty(node.label, 300) || ids.has(node.id)) return failed('Invalid or duplicate diagram node.');
    ids.add(node.id);
  }
  if (!args.edges.every(edge => isRecord(edge) && typeof edge.from === 'string' && ids.has(edge.from) && typeof edge.to === 'string' && ids.has(edge.to) &&
    (edge.label === undefined || nonempty(edge.label, 300)))) return failed('Invalid diagram edge.');
  const artifact: Bot2Artifact = { id: randomUUID(), kind: 'diagram', title: args.title, data: { nodes: args.nodes, edges: args.edges } };
  return { result: { status: 'done', artifactId: artifact.id }, status: 'done', artifact };
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const audioTypes = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac']);

export async function invokeBot2Tool(name: string, args: Record<string, unknown>, context: Bot2Context, options: Bot2RouterOptions, signal: AbortSignal): Promise<Bot2Invocation> {
  if (name === 'discover_actions') {
    const result = discover(args, context);
    return result.status === 'failed' ? failed(result.message ?? 'Action is unavailable.') : okay(result);
  }
  if (name === 'execute_action') {
    const spec = typeof args.action === 'string' ? actionFor(args.action) : undefined;
    if (!spec || (spec.surfaces && !spec.surfaces.includes(context.surface)) || !isRecord(args.args) || !validateActionArgs(spec, args.args)) {
      return failed('Unknown action, unsupported surface, or invalid arguments. Discover the action schema first.');
    }
    return { command: { id: randomUUID(), action: spec.id, kind: spec.kind, label: spec.label, args: args.args } };
  }
  if (name === 'create_quiz') return quiz(args);
  if (name === 'create_diagram') return diagram(args);
  if (name === 'search_book' && options.searchBook && nonempty(args.query, 2048)) {
    const book = nonempty(args.folder, 1024) && nonempty(args.filename, 500)
      ? { folder: args.folder, filename: args.filename, ...(nonempty(args.driveFileId, 1024) && { driveFileId: args.driveFileId }) } : context.book;
    return book ? okay(await options.searchBook(book, args.query, signal)) : failed('Select or specify a book first.');
  }
  if (name === 'search_library' && options.searchLibrary && nonempty(args.query, 2048)) return okay(await options.searchLibrary(args.query, signal));
  if (name === 'generate_image' || name === 'speak') {
    const image = name === 'generate_image';
    const generate = image ? options.generateImage : options.synthesizeAudio;
    const input = image ? args.prompt : args.text;
    if (!generate || !nonempty(args.title, 300) || !nonempty(input)) return failed('Media generation is unavailable or its arguments are invalid.');
    const media = await generate(input, signal);
    signal.throwIfAborted();
    const mimeType = media.mimeType.split(';', 1)[0].trim().toLowerCase();
    if (!(image ? imageTypes : audioTypes).has(mimeType) || !Buffer.isBuffer(media.bytes) || media.bytes.length === 0 || media.bytes.length > 64 * 1024 * 1024) return failed('Generated media could not be attached.');
    const id = randomUUID();
    const artifact: Bot2Artifact = { id, kind: image ? 'image' : 'audio', title: args.title, data: { url: `${BOT2_PATH}/assets/${id}`, mimeType } };
    return { result: { status: 'done', artifactId: id, kind: artifact.kind }, status: 'done', artifact, media: { ...media, mimeType } };
  }
  return failed('Unknown tool or invalid arguments.');
}
