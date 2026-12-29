import { requestsOutlineChange } from './directOperations.js';
import { randomUUID } from 'node:crypto';
import { commentIdPattern, actionCatalog, actionFor, isActionAvailable, validateActionArgs, validateActionContext } from '../common/actions.js';
import { BOT2_PATH, isRecord, type Bot2Artifact, type Bot2Command, type Bot2Context } from '../common/protocol/bot2/index.js';
import type { Bot2Media, Bot2ModelTool, Bot2RouterOptions } from './types.js';

const text = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const object = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name: string, description: string, parameters: Record<string, unknown>): Bot2ModelTool =>
  ({ type: 'function', function: { name, description, parameters } });

const readTools = [
  tool('discover_actions', 'Find additional PDFit UI actions by short Korean/English keywords or exact ID. Results include complete argument schemas. Use a directly exposed pdfit_ tool whenever available.', object({ query: text, action: text, offset: integer }, [])),
  tool('execute_action', 'Execute a PDFit UI action by exact ID and arguments. Use a directly exposed pdfit_ tool whenever available; otherwise get its schema from discover_actions only once.',
    object({ action: text, args: { type: 'object', additionalProperties: true } })),
];

const artifactTools = [
  tool('create_quiz', 'Show an interactive multiple-choice quiz in this chat only; it is not saved to the book. To put a quiz in book comments use comments.create with quiz.', object({ title: text,
    questions: { type: 'array', minItems: 1, maxItems: 30, items: object({ question: text,
      choices: { type: 'array', minItems: 2, maxItems: 8, items: text }, correctIndex: integer, explanation: text }) } })),
  tool('create_diagram', 'Create a node-and-edge diagram. To save it on a comment, pass its artifactId as diagramId, never an attachment number. Every edge must refer to an existing node ID.', object({ title: text,
    nodes: { type: 'array', minItems: 1, maxItems: 40, items: object({ id: text, label: text }) },
    edges: { type: 'array', maxItems: 100, items: object({ from: text, to: text, label: text }, ['from', 'to']) } })),
];

// Keep the tools and their order stable across turns on the same surface. Changes to the
// question or viewer data must not invalidate the provider's shared tool/system prefix.
const commonDirect = ['library.search', 'library.list_folders', 'library.list_books', 'library.open_book', 'library.book_content',
  'library.find_content', 'ocr.read', 'ocr.read_pages', 'ocr.status', 'ocr.coverage', 'comments.list'];
const viewerDirect = ['viewer.state', 'viewer.outline', 'outline.align', 'viewer.navigate', 'viewer.highlight_text', 'viewer.speech_control', 'translation.generate', 'viewer.open', 'viewer.configure',
  'viewer.read_image', 'ocr.scan_page', 'ocr.scan_document', 'ocr.text_layer', 'comments.create', 'comments.attach_diagram', 'viewer.robo',
  'calendar.month', 'calendar.books', 'calendar.count', 'calendar.plan', 'calendar.delete_plan'];
const libraryDirect = ['library.navigate', 'library.recent', 'settings.model_defaults'];
const directName = (id: string) => `pdfit_${id.replaceAll('.', '__')}`;
const directId = (name: string) => name.startsWith('pdfit_') ? name.slice(6).replaceAll('__', '.') : undefined;
const availableActions = (context: Bot2Context) => actionCatalog.filter(spec => isActionAvailable(spec, context));
export function actionInvocation(name: string, args: Record<string, unknown>) {
  if (name === 'execute_action' && typeof args.action === 'string' && isRecord(args.args)) return { id: args.action, args: args.args };
  const id = directId(name);
  return id ? { id, args } : undefined;
}

export function bot2Tools(options: Bot2RouterOptions, context?: Bot2Context): Bot2ModelTool[] {
  const viewerTools = context?.viewer?.access === 'free-drive'
    ? viewerDirect.map(id => id === 'comments.create' ? 'drive.comment_create' : id) : viewerDirect;
  const direct = context ? [...commonDirect, ...(context.surface === 'viewer' ? viewerTools : libraryDirect)]
    .flatMap(id => {
      const spec = actionFor(id);
      if (!spec || !isActionAvailable(spec, context)) return [];
      return [tool(directName(id), `${spec.label}. ${spec.description}${id === 'viewer.outline' ? ' Returns total/linked counts and up to 25 entries by default; use offset and limit for further rows.' : ''}`, spec.parameters)];
    }) : [];
  return [
    ...readTools, ...artifactTools,
    ...(options.searchBook ? [tool('search_book', 'Search the current or specified book by meaning, including stored page and note evidence.',
      object({ query: text, folder: text, filename: text, driveFileId: text }, ['query']))] : []),
    ...(options.searchLibrary ? [tool('search_library', 'Search semantic OCR across the accessible library.', object({ query: text }))] : []),
    ...(options.searchWeb ? [tool('search_web', 'Search DuckDuckGo for general knowledge and current facts. Use short public keywords from the latest question in the ORIGINAL language. Never translate. Returns titles, URLs and snippets.',
      object({ query: { ...text, maxLength: 256, description: 'Space-separated keywords copied from the question. Keep Korean queries in Korean. Omit particles and punctuation.' } }))] : []),
    ...(options.generateImage ? [tool('generate_image', 'Create a visual explanation or learning image. The image is attached to this conversation.',
      object({ title: text, prompt: text }))] : []),
    ...(options.synthesizeAudio ? [tool('speak', 'Create spoken audio from supplied text and attach it to this conversation.', object({ title: text, text }))] : []),
    ...direct,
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
export function pageSearchHits({ action, args }: Pick<Bot2Command, 'action' | 'args'>, data: unknown) {
  if ((action !== 'library.find_content' && action !== 'library.book_content') || !isRecord(data) || !Array.isArray(data.hits)) return data;
  const offset = Number(args.offset ?? 0);
  const hits = data.hits.slice(offset, offset + Number(args.limit ?? 10));
  const next = offset + hits.length;
  return { ...data, hits, offset, available: data.hits.length, hasMore: next < data.hits.length || !!data.hasMore,
    ...(next < data.hits.length ? { nextOffset: next } : data.hasMore ? { guidance: 'Narrow the query for hits beyond this search window.' } : {}) };
}

export function modelData(value: unknown): string {
  const safe = JSON.stringify(sanitizeData(value));
  if (safe.length <= 120_000 || (isRecord(value) && isRecord(value.data) && Array.isArray(value.data.pages))) return safe;
  return JSON.stringify({ status: 'partial', message: 'Result is too large to include in full. Request a narrower range.', preview: safe.slice(0, 100_000) });
}

function discover(args: Record<string, unknown>, context: Bot2Context) {
  const available = availableActions(context);
  if (typeof args.action === 'string') {
    const found = available.find(spec => spec.id === args.action);
    return found ? { status: 'done', action: found } : { status: 'done', actions: [], message: 'Action is unavailable on this surface.' };
  }
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const terms = query.split(/[\s,./_-]+/).filter(Boolean);
  const matches = query ? available.map(spec => {
    const label = `${spec.id} ${spec.label}`.toLowerCase();
    const description = spec.description.toLowerCase();
    const score = (label.includes(query) ? 12 : 0) + terms.reduce((sum, term) => sum + (label.includes(term) ? 4 : description.includes(term) ? 1 : 0), 0);
    return { spec, score };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).map(hit => hit.spec) : available;
  const offset = Number.isSafeInteger(args.offset) && Number(args.offset) >= 0 ? Number(args.offset) : 0;
  const actions = matches.slice(offset, offset + 12);
  return { status: 'done', actions, total: matches.length, nextOffset: offset + actions.length < matches.length ? offset + actions.length : null,
    ...(matches.length ? {} : { groups: [...new Set(available.map(spec => spec.id.split('.')[0]))], message: 'Try a shorter keyword or group name.' }),
    guidance: 'Use execute_action with the returned exact ID and parameters. No second schema lookup is necessary.' };
}

export type Bot2Invocation = { result: unknown; status: 'done' | 'failed' | 'unknown'; artifact?: Bot2Artifact; media?: Bot2Media } | { command: Bot2Command };
const okay = (result: unknown): Bot2Invocation => ({ result, status: 'done' });
export function webForbidden(question: string) {
  return /(?:웹|인터넷|외부|온라인|덕덕고|duckduckgo)\s*(?:검색|자료|도구|접속|조회|사용)?(?:은|을|를|도|에)?\s*(?:금지|불가|없이|빼고|제외|하지\s*(?:마|말|않)|쓰지\s*(?:마|말|않)|사용하지|검색하지|찾지\s*(?:마|말))|(?:이\s*책|책|서재|본문|문서)(?:\s*안)?(?:에서|으로)?만\s*(?:찾|검색|참고|답|설명|알려|사용)|\b(?:no|without|avoid|skip|do not|don't|never)\s+(?:use\s+|search\s+|browse\s+|the\s+)*(?:web|online|internet|duckduckgo|external search)\b/i.test(question);
}

const failed = (message: string): Bot2Invocation => ({ result: { status: 'failed', message }, status: 'failed' });
const nonempty = (value: unknown, max = 64_000): value is string => typeof value === 'string' && !!value.trim() && value.length <= max;

function semanticResult(result: unknown): Bot2Invocation {
  // Index state is library-wide. A page already indexed for this book is usable evidence.
  if (isRecord(result) && result.status === 'indexing' && Array.isArray(result.hits) && result.hits.length) {
    return okay({ ...result, partial: true, message: '색인 중입니다. 지금까지 찾은 자료만 표시합니다.',
      guidance: 'Use the returned evidence. Do not claim complete coverage or keep polling for the index.' });
  }
  if (isRecord(result) && ['unavailable', 'unconfigured', 'indexing'].includes(String(result.status))) {
    const message = result.status === 'unconfigured' ? '의미 검색 모델이 설정되지 않았습니다.'
      : result.status === 'indexing' ? '색인 중이며 아직 일치하는 자료를 찾지 못했습니다.' : '의미 검색을 사용할 수 없습니다.';
    return { status: 'failed', result: { ...result, message, guidance: 'Use library.book_content or library.find_content for keyword search.' } };
  }
  return okay(result);
}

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
  return { result: { status: 'done', artifactId: artifact.id, guidance: 'For a comment use diagramId: latest. Never use attachments for this diagram.' }, status: 'done', artifact };
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const audioTypes = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac']);

export async function invokeBot2Tool(name: string, args: Record<string, unknown>, context: Bot2Context, options: Bot2RouterOptions, signal: AbortSignal, question = ''): Promise<Bot2Invocation> {
  if (name === 'discover_actions') {
    return okay(discover(args, context));
  }
  const action = actionInvocation(name, args);
  if (action) {
    if (action.id === 'outline.align' && question && !requestsOutlineChange(question.trim()) &&
        !/^(?:please\s+)?(?:align|link|match|connect)\s+(?:(?:the|these|all|my|this)\s+)*(?:(?:table\s+of\s+)?contents|outline(?:\s+entries)?|entries)(?:\s+(?:to|with)\s+(?:(?:the|actual|pdf)\s+)*pages)?[.!]*$/i.test(question.trim())) {
      return failed('목차 전체를 연결하라는 명확한 요청이 있어야 저장할 수 있습니다.');
    }
    if (action.id.startsWith('comments.') && action.args.id !== undefined &&
        (typeof action.args.id !== 'string' || !new RegExp(commentIdPattern).test(action.args.id))) {
      return failed('코멘트 ID는 전체 UUID가 필요합니다. comments.list에서 id를 빼고 조회한 다음 반환된 전체 ID를 사용하세요.');
    }
    const spec = actionFor(action.id);
    if (!spec || !validateActionArgs(spec, action.args) || !validateActionContext(spec, action.args, context)) {
      return failed('Unknown action, unsupported surface, or invalid arguments. Discover the action schema first.');
    }
    return { command: { id: randomUUID(), action: spec.id, kind: spec.kind, label: spec.label, args: action.args } };
  }
  if (name === 'search_web' && options.searchWeb) {
    if (!question.trim() || question === '첨부 이미지' || webForbidden(question)) return failed('이 질문에서는 웹 검색을 사용하지 않습니다.');
    if (Object.keys(args).length !== 1 || !nonempty(args.query, 256)) return failed('공개 검색어 하나를 256자 이내로 입력해 주세요.');
    // Models often paraphrase or add English keywords. Never forward terms from the book or history.
    const input = question.toLowerCase();
    const phrase = args.query.trim();
    const query = input.includes(phrase.toLowerCase()) ? phrase : phrase.split(/\s+/)
      .filter(word => word.length >= 2 && input.includes(word.toLowerCase())).join(' ');
    if (!query) return { status: 'failed', result: { status: 'failed', code: 'query_mismatch',
      message: '검색어가 이번 질문에 없어 전송하지 않았습니다. 질문에서 공개 핵심어를 원래 언어 그대로 골라 search_web을 다시 호출하세요.' } };
    signal.throwIfAborted();
    const result = await options.searchWeb(query, signal);
    if (!isRecord(result) || ['unavailable', 'failed', 'error'].includes(String(result.status))) return failed('DuckDuckGo에서 결과를 받지 못했습니다. 웹에서 확인했다고 답하지 마세요.');
    return okay(result);
  }
  if (name === 'create_quiz') return quiz(args);
  if (name === 'create_diagram') return diagram(args);
  if (name === 'search_book' && options.searchBook && nonempty(args.query, 2048)) {
    if ((args.folder !== undefined || args.filename !== undefined || args.driveFileId !== undefined) &&
        (!nonempty(args.folder, 1024) || !nonempty(args.filename, 500))) return failed('책을 지정하려면 폴더와 파일명이 모두 필요합니다.');
    const book = nonempty(args.folder, 1024) && nonempty(args.filename, 500)
      ? { folder: args.folder, filename: args.filename, ...(nonempty(args.driveFileId, 1024) && { driveFileId: args.driveFileId }) } : context.book;
    return book ? semanticResult(await options.searchBook(book, args.query, signal)) : failed('Select or specify a book first.');
  }
  if (name === 'search_library' && options.searchLibrary && nonempty(args.query, 2048)) return semanticResult(await options.searchLibrary(args.query, signal));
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
