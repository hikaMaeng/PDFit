import { randomUUID } from 'node:crypto';
import { commentIdPattern, actionCatalog, actionFor, validateActionArgs } from '../common/actions.js';
import { LIBRARIAN_PATH, isRecord, type LibrarianArtifact, type LibrarianBook, type LibrarianCommand } from '../common/protocol/librarian/index.js';
import type { ShelfQuery } from './catalog.js';
import { bookEvidence, researchTopic } from './research.js';
import type { LibrarianCompletion, LibrarianMedia, LibrarianModelTool, LibrarianRouterOptions } from './types.js';

const text = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const object = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name: string, description: string, parameters: Record<string, unknown>): LibrarianModelTool =>
  ({ type: 'function', function: { name, description, parameters } });

const readTools = [
  tool('discover_actions', 'Find additional PDFit library actions by short Korean/English keywords or exact ID. Results include complete argument schemas. Use a directly exposed pdfit_ tool whenever available.', object({ query: text, action: text, offset: integer }, [])),
  tool('execute_action', 'Execute a PDFit library action by exact ID and arguments. Use a directly exposed pdfit_ tool whenever available; otherwise get its schema from discover_actions only once.',
    object({ action: text, args: { type: 'object', additionalProperties: true } })),
];

const artifactTools = [
  tool('create_quiz', 'Show an interactive multiple-choice quiz in this chat only; it is not saved to any book.', object({ title: text,
    questions: { type: 'array', minItems: 1, maxItems: 30, items: object({ question: text,
      choices: { type: 'array', minItems: 2, maxItems: 8, items: text }, correctIndex: integer, explanation: text }) } })),
  tool('create_diagram', 'Create an editable node-and-edge concept diagram. Every edge must refer to an existing node ID.', object({ title: text,
    nodes: { type: 'array', minItems: 1, maxItems: 40, items: object({ id: text, label: text }) },
    edges: { type: 'array', maxItems: 100, items: object({ from: text, to: text, label: text }, ['from', 'to']) } })),
];

const shelfQuery = {
  folder: text, tag: text, untagged: { type: 'boolean' }, title: text, reading: { type: 'string', enum: ['unread', 'reading', 'finished'] },
  registeredSince: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, without: { type: 'string', enum: ['outline', 'ocr'] },
  sort: { type: 'string', enum: ['title', 'recent'] }, offset: integer, limit: { type: 'integer', minimum: 1, maximum: 100 },
};
const shelfTools = [
  tool('shelf_status', 'State of the whole local shelf: book, folder, tag and untagged counts, books without an outline or saved page text (OCR), books indexed for meaning search (embeddings), and duplicate candidates (same size or same title).', object({})),
  tool('select_books', 'Choose local books by folder, tag, untagged, title words, reading state, registration date or missing outline/OCR. Paged; returns the total. Use it to build the list for a bulk change.', object(shelfQuery, [])),
  tool('book_card', 'One book at a glance: tags, pages, reading position, stored outline and how many pages have OCR.', object({ folder: text, filename: text })),
  tool('research_topic', 'Find which books of the shelf deal with a topic. Give two to six search words or phrases, in Korean and English. Returns candidate books with pages and passages from titles, outlines, page text, tags and meaning search.',
    object({ queries: { type: 'array', minItems: 1, maxItems: 6, items: text } })),
  tool('book_evidence', 'Read one book for a question and return quotes that were checked against the page text, with page links. Call once per book you want to cite when comparing books; never to teach or summarise one book.',
    object({ folder: text, filename: text, question: text, terms: { type: 'array', maxItems: 8, items: text } })),
];

// The tools and their order stay the same across turns so that the provider's shared tool/system prefix survives.
// Page reading stays behind discover_actions: with it at hand the model taught single books itself.
const direct = ['comments.create', 'library.search', 'library.find_content', 'library.list_folders', 'library.list_books', 'library.recent',
  'library.open_book', 'library.navigate', 'library.bulk_change', 'library.create_folder', 'library.move_book', 'library.rename_book', 'library.delete_book',
  'ocr.coverage', 'tags.list', 'tags.index', 'tags.books', 'tags.add', 'tags.remove', 'tag_folders.list', 'tag_folders.add_tag',
  'tag_folders.remove_tag', 'tag_folders.move_tag', 'tag_folders.order', 'drive.mounts', 'drive.books', 'calendar.month', 'settings.model_defaults'];
const directName = (id: string) => `pdfit_${id.replaceAll('.', '__')}`;
const directId = (name: string) => name.startsWith('pdfit_') ? name.slice(6).replaceAll('__', '.') : undefined;
/** What the step list calls a tool the server runs itself; browser actions carry their own label. */
const toolLabels: Record<string, string> = {
  discover_actions: '기능 찾기', create_quiz: '퀴즈 만들기', create_diagram: '개념도 만들기', generate_image: '그림 만들기', speak: '음성 만들기',
  search_web: 'DuckDuckGo', shelf_status: '서가 현황', select_books: '책 고르기', book_card: '책 정보', research_topic: '주제 조사', book_evidence: '책에서 근거 찾기',
};
export const toolLabel = (name: string) => toolLabels[name] ?? name;

export function actionInvocation(name: string, args: Record<string, unknown>) {
  if (name === 'execute_action' && typeof args.action === 'string' && isRecord(args.args)) return { id: args.action, args: args.args };
  const id = directId(name);
  return id ? { id, args } : undefined;
}

export function librarianTools(options: LibrarianRouterOptions): LibrarianModelTool[] {
  return [
    ...readTools, ...artifactTools, ...(options.catalog ? shelfTools : []),
    ...(options.searchWeb ? [tool('search_web', 'Search DuckDuckGo for general knowledge and current facts. Use short public keywords from the latest question in the ORIGINAL language. Never translate. Returns titles, URLs and snippets.',
      object({ query: { ...text, maxLength: 256, description: 'Space-separated keywords copied from the question. Keep Korean queries in Korean. Omit particles and punctuation.' } }))] : []),
    ...(options.generateImage ? [tool('generate_image', 'Create a visual explanation or learning image. The image is attached to this conversation.',
      object({ title: text, prompt: text }))] : []),
    ...(options.synthesizeAudio ? [tool('speak', 'Create spoken audio from supplied text and attach it to this conversation.', object({ title: text, text }))] : []),
    ...direct.flatMap(id => {
      const spec = actionFor(id);
      return spec ? [tool(directName(id), `${spec.label}. ${spec.description}`, spec.parameters)] : [];
    }),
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
export function pageSearchHits({ action, args }: Pick<LibrarianCommand, 'action' | 'args'>, data: unknown) {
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

function discover(args: Record<string, unknown>) {
  if (typeof args.action === 'string') {
    const found = actionFor(args.action);
    return found ? { status: 'done', action: found } : { status: 'done', actions: [], message: 'No such library action.' };
  }
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const terms = query.split(/[\s,./_-]+/).filter(Boolean);
  const matches = query ? actionCatalog.map(spec => {
    const label = `${spec.id} ${spec.label}`.toLowerCase();
    const description = spec.description.toLowerCase();
    const score = (label.includes(query) ? 12 : 0) + terms.reduce((sum, term) => sum + (label.includes(term) ? 4 : description.includes(term) ? 1 : 0), 0);
    return { spec, score };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).map(hit => hit.spec) : actionCatalog;
  const offset = Number.isSafeInteger(args.offset) && Number(args.offset) >= 0 ? Number(args.offset) : 0;
  const actions = matches.slice(offset, offset + 12);
  return { status: 'done', actions, total: matches.length, nextOffset: offset + actions.length < matches.length ? offset + actions.length : null,
    ...(matches.length ? {} : { groups: [...new Set(actionCatalog.map(spec => spec.id.split('.')[0]))], message: 'Try a shorter keyword or group name.' }),
    guidance: 'Use execute_action with the returned exact ID and parameters. No second schema lookup is necessary.' };
}

export type LibrarianInvocation = { result: unknown; status: 'done' | 'failed' | 'unknown'; artifact?: LibrarianArtifact; media?: LibrarianMedia;
  /** A model call made inside the tool, counted and measured like any other round. */
  completion?: LibrarianCompletion; inputCharacters?: number } | { command: LibrarianCommand };
const okay = (result: unknown): LibrarianInvocation => ({ result, status: 'done' });
export function webForbidden(question: string) {
  return /(?:웹|인터넷|외부|온라인|덕덕고|duckduckgo)\s*(?:검색|자료|도구|접속|조회|사용)?(?:은|을|를|도|에)?\s*(?:금지|불가|없이|빼고|제외|하지\s*(?:마|말|않)|쓰지\s*(?:마|말|않)|사용하지|검색하지|찾지\s*(?:마|말))|(?:이\s*책|책|서재|본문|문서)(?:\s*안)?(?:에서|으로)?만\s*(?:찾|검색|참고|답|설명|알려|사용)|\b(?:no|without|avoid|skip|do not|don't|never)\s+(?:use\s+|search\s+|browse\s+|the\s+)*(?:web|online|internet|duckduckgo|external search)\b/i.test(question);
}

const failed = (message: string): LibrarianInvocation => ({ result: { status: 'failed', message }, status: 'failed' });
const nonempty = (value: unknown, max = 64_000): value is string => typeof value === 'string' && !!value.trim() && value.length <= max;
const words = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => nonempty(item, 200));

function quiz(args: Record<string, unknown>): LibrarianInvocation {
  if (!nonempty(args.title, 300) || !Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 30) return failed('Invalid quiz title or questions.');
  const questions = args.questions;
  if (!questions.every(q => isRecord(q) && nonempty(q.question, 4000) && Array.isArray(q.choices) && q.choices.length >= 2 && q.choices.length <= 8 &&
      q.choices.every(c => nonempty(c, 1000)) && Number.isInteger(q.correctIndex) && (q.correctIndex as number) >= 0 && (q.correctIndex as number) < q.choices.length && nonempty(q.explanation, 4000))) {
    return failed('Invalid quiz questions or answers.');
  }
  const artifact: LibrarianArtifact = { id: randomUUID(), kind: 'quiz', title: args.title, data: { questions } };
  return { result: { status: 'done', artifactId: artifact.id, questions: questions.length }, status: 'done', artifact };
}

function diagram(args: Record<string, unknown>): LibrarianInvocation {
  if (!nonempty(args.title, 300) || !Array.isArray(args.nodes) || args.nodes.length < 1 || args.nodes.length > 40 || !Array.isArray(args.edges) || args.edges.length > 100) return failed('Invalid diagram.');
  const ids = new Set<string>();
  for (const node of args.nodes) {
    if (!isRecord(node) || !nonempty(node.id, 100) || !nonempty(node.label, 300) || ids.has(node.id)) return failed('Invalid or duplicate diagram node.');
    ids.add(node.id);
  }
  if (!args.edges.every(edge => isRecord(edge) && typeof edge.from === 'string' && ids.has(edge.from) && typeof edge.to === 'string' && ids.has(edge.to) &&
    (edge.label === undefined || nonempty(edge.label, 300)))) return failed('Invalid diagram edge.');
  const artifact: LibrarianArtifact = { id: randomUUID(), kind: 'diagram', title: args.title, data: { nodes: args.nodes, edges: args.edges } };
  return { result: { status: 'done', artifactId: artifact.id }, status: 'done', artifact };
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const audioTypes = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac']);
const bookOf = (args: Record<string, unknown>): LibrarianBook | undefined =>
  nonempty(args.folder, 1024) && nonempty(args.filename, 500) ? { folder: args.folder, filename: args.filename } : undefined;

async function shelfTool(name: string, args: Record<string, unknown>, options: LibrarianRouterOptions, signal: AbortSignal): Promise<LibrarianInvocation | undefined> {
  const catalog = options.catalog;
  if (!catalog) return undefined;
  if (name === 'shelf_status') return okay({ status: 'done', ...await catalog.status() });
  if (name === 'select_books') {
    const query = args as ShelfQuery;
    if (Object.keys(args).some(key => !Object.hasOwn(shelfQuery, key)) || query.registeredSince !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(query.registeredSince)) return failed('Invalid selection.');
    const limit = Math.max(1, Math.min(100, Number(query.limit ?? 50))), offset = Math.max(0, Number(query.offset ?? 0));
    const found = await catalog.select({ ...query, limit, offset });
    return okay({ status: 'done', ...found, offset, nextOffset: offset + found.books.length < found.total ? offset + found.books.length : null });
  }
  if (name === 'book_card') {
    const book = bookOf(args);
    if (!book) return failed('Give the exact folder and filename.');
    const card = await catalog.card(book);
    return card ? okay({ status: 'done', ...card }) : failed('The book was not found on the local shelf.');
  }
  if (name === 'research_topic') {
    if (!words(args.queries, 6) || !args.queries.length) return failed('Give one to six search words.');
    const result = await researchTopic(args.queries, options, signal);
    return result.meaningSearch !== 'done' && !result.totalCandidates
      ? { status: 'failed', result: { ...result, status: 'failed', message: '의미 검색을 끝내지 못해 서재에 근거가 없는지 확인할 수 없습니다.' } }
      : okay(result.meaningSearch === 'done' ? result : { ...result, partial: true,
        message: '의미 검색이 끝나지 않아 다른 검색에서 찾은 후보만 표시합니다.' });
  }
  if (name === 'book_evidence') {
    const book = bookOf(args);
    if (!book || !nonempty(args.question, 2000) || args.terms !== undefined && !words(args.terms, 8)) return failed('Give the book, the question and search terms.');
    const read = await bookEvidence(book, args.question, (args.terms as string[] | undefined) ?? [], options, signal);
    return { status: isRecord(read.result) && read.result.status === 'failed' ? 'failed' : 'done', result: read.result, ...(read.completion && { completion: read.completion, inputCharacters: read.inputCharacters }) };
  }
  return undefined;
}

export async function invokeLibrarianTool(name: string, args: Record<string, unknown>, options: LibrarianRouterOptions, signal: AbortSignal, question = ''): Promise<LibrarianInvocation> {
  if (name === 'discover_actions') return okay(discover(args));
  const action = actionInvocation(name, args);
  if (action) {
    if (action.id.startsWith('comments.') && action.args.id !== undefined &&
        (typeof action.args.id !== 'string' || !new RegExp(commentIdPattern).test(action.args.id))) {
      return failed('코멘트 ID는 전체 UUID가 필요합니다. comments.list에서 id를 빼고 조회한 다음 반환된 전체 ID를 사용하세요.');
    }
    const spec = actionFor(action.id);
    if (!spec || !validateActionArgs(spec, action.args)) return failed('Unknown action or invalid arguments. Discover the action schema first.');
    return { command: { id: randomUUID(), action: spec.id, kind: spec.kind, label: spec.label, args: action.args } };
  }
  const shelf = await shelfTool(name, args, options, signal);
  if (shelf) return shelf;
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
    const artifact: LibrarianArtifact = { id, kind: image ? 'image' : 'audio', title: args.title, data: { url: `${LIBRARIAN_PATH}/assets/${id}`, mimeType } };
    return { result: { status: 'done', artifactId: id, kind: artifact.kind }, status: 'done', artifact, media: { ...media, mimeType } };
  }
  return failed('Unknown tool or invalid arguments.');
}
