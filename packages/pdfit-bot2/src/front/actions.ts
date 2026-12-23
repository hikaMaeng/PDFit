import { actionFor, validateActionArgs } from '../common/actions.js';
import type { Bot2Command, Bot2Context, Bot2Receipt } from '../common/protocol/bot2/index.js';

type Book = NonNullable<Bot2Context['book']>;
type Host = {
  snapshot(): Promise<Bot2Context> | Bot2Context;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};
type JsonRecord = Record<string, unknown>;
type ApiResult = { data: unknown; status: number };
class ApiFailure extends Error {
  constructor(readonly status: number, message = `PDFit returned HTTP ${status}.`) { super(message); }
}
class ActionFailure extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

function record(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;
}
const encode = (segment: unknown) => {
  const value = String(segment ?? '');
  if (!value || value === '.' || value === '..' || value.includes('\0')) throw new ActionFailure('Invalid target identifier.');
  return encodeURIComponent(value);
};
const query = (values: JsonRecord) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null) params.set(key, String(value));
  const data = params.toString();
  return data ? '?' + data : '';
};
const bookPath = (prefix: string, book: Book) => `${prefix}/${encode(book.folder)}/${encode(book.filename)}${query({ driveFileId: book.driveFileId })}`;
const filePath = (book: Book) => `/api/folders/${encode(book.folder)}/files/${encode(book.filename)}`;
const sameBook = (left: Book | undefined, right: Book | undefined) => left?.folder === right?.folder && left?.filename === right?.filename && left?.driveFileId === right?.driveFileId;

function targetBook(args: JsonRecord, context: Bot2Context, allowExternal = false): Book {
  let book: Book;
  if (args.folder !== undefined || args.filename !== undefined || args.driveFileId !== undefined) {
    if (typeof args.folder !== 'string' || typeof args.filename !== 'string') throw new ActionFailure('The complete target folder and filename are required.');
    book = { folder: args.folder, filename: args.filename, ...(typeof args.driveFileId === 'string' && { driveFileId: args.driveFileId }) };
  } else {
    if (!context.book) throw new ActionFailure('The action requires a book in the current viewer or an explicit folder and filename.');
    book = context.book;
  }
  if (!allowExternal && sameBook(book, context.book) && (context.viewer?.access === 'free-drive' || context.viewer?.access === 'sample')) {
    throw new ActionFailure('This mounted or sample document does not support the local-library API. Use the viewer or drive actions supported by its actual access mode.');
  }
  return book;
}

function targetPage(args: JsonRecord, context: Bot2Context, book: Book): number {
  const page = typeof args.page === 'number' ? args.page : sameBook(book, context.book) ? context.page : undefined;
  if (!page || !Number.isInteger(page) || page < 1 || (sameBook(book, context.book) && context.pageCount && page > context.pageCount)) {
    throw new ActionFailure('A valid physical PDF page is required.');
  }
  return page;
}

async function streamResult(response: Response): Promise<unknown> {
  if (!response.body) throw new ActionFailure('PDFit did not return the expected event stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: unknown;
  let complete = false;
  const consume = (chunk: string) => {
    const raw = chunk.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    if (!raw) return;
    let event: JsonRecord | undefined;
    try { event = record(JSON.parse(raw)); } catch { return; }
    if (!event) return;
    if (event.type === 'error') throw new ApiFailure(422, `PDFit generation failed (${String(event.code ?? 'error')}).`);
    if (event.type === 'script') result = event.script;
    if (event.type === 'saved' || event.type === 'done') {
      result = event.translation ?? event.result ?? event.summary ?? result ?? event;
      complete = true;
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replace(/\r\n/g, '\n');
      const records = buffer.split('\n\n');
      buffer = records.pop() ?? '';
      records.forEach(consume);
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
  } finally { reader.releaseLock(); }
  if (!complete) throw new ActionFailure('The event stream ended before PDFit reported completion.', true);
  return result;
}

// All paths, methods and body shapes originate from the fixed action implementations below.
async function request(path: string, signal: AbortSignal, method = 'GET', body?: unknown, revision?: string, initialize = false): Promise<ApiResult> {
  if (!path.startsWith('/api/') || path.includes('#')) throw new ActionFailure('Invalid API target.');
  signal.throwIfAborted();
  const headers = new Headers({ Accept: 'application/json' });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (revision) headers.set('X-Pdfit-Page-Revision', revision);
  if (initialize) headers.set('If-None-Match', '*');
  const response = await window.fetch(path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal, redirect: 'error',
  });
  if (!response.ok) throw new ApiFailure(response.status);
  if (response.status === 204) return { status: response.status, data: null };
  const type = response.headers.get('Content-Type') ?? '';
  if (type.includes('text/event-stream')) return { status: response.status, data: await streamResult(response) };
  if (type.includes('application/json')) return { status: response.status, data: await response.json() };
  // Several UI routes acknowledge successful writes with an empty text response.
  if (method !== 'GET' && response.status >= 200 && response.status < 300) return { status: response.status, data: null };
  throw new ActionFailure('PDFit returned an unsupported response format.');
}

type Invalidation = 'outline' | 'index' | 'comments' | 'page-ocr' | 'clip-ocr' | 'clip-memo' | 'annotation';
async function invalidate(host: Host, book: Book, kind: Invalidation) {
  // The app owns the account-scoped content-change bus. Server writes must refresh the real UI model.
  await host.execute('host.invalidate', { book, kind }).catch(() => undefined);
}
function notify(...events: string[]) {
  for (const name of events) window.dispatchEvent(new Event(name));
}

async function revisionFor(book: Book, context: Bot2Context, signal: AbortSignal): Promise<string | undefined> {
  if (sameBook(book, context.book) && context.revision) return context.revision;
  if (book.driveFileId) return undefined;
  const response = await request(`${filePath(book)}/page-edit`, signal);
  const revision = record(response.data)?.revision;
  if (typeof revision !== 'string' || !revision) throw new ActionFailure('The current PDF revision could not be established.');
  return revision;
}

function safeSettings(value: unknown): unknown {
  const project = (row: unknown) => {
    const source = record(row);
    if (!source) return {};
    const fields = ['id', 'name', 'type', 'connectionVersion', 'requestTimeoutMinutes', 'botContextTokens', 'concurrency', 'timeoutMinutes', 'llm', 'llmExplicit', 'ocr', 'image', 'tts', 'embedding'];
    const safe = Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
    if (source.server) safe.server = project(source.server);
    for (const key of ['llmCandidates', 'embeddingCandidates', 'mediaCandidates']) {
      if (Array.isArray(source[key])) safe[key] = source[key].map(candidate => {
        const data = record(candidate) ?? {};
        return Object.fromEntries(['id', 'name', 'role', 'voice', 'quality', 'useForEdits'].filter(field => Object.hasOwn(data, field)).map(field => [field, data[field]]));
      });
    }
    return safe;
  };
  return Array.isArray(value) ? value.map(project) : project(value);
}

function safeDrive(value: unknown): unknown {
  const project = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(project);
    const source = record(item);
    if (!source) return item;
    const fields = ['id', 'name', 'email', 'accountId', 'mountId', 'folderId', 'fileId', 'kind', 'size', 'modifiedAt', 'pdfCount', 'parentId', 'parentName', 'favorite', 'tags', 'clipCount', 'accounts', 'mounts', 'entries', 'details', 'nextPageToken', 'catalogChanged'];
    return Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, project(source[key])]));
  };
  return project(value);
}

function educationView(value: unknown): unknown {
  const source = record(value);
  const set = record(source?.set);
  if (!source || !set) return value;
  const settings = record(set.settings);
  const characters = Array.isArray(settings?.characters) ? settings.characters.map(character => {
    const { photos, ...fields } = record(character) ?? {};
    return fields;
  }) : [];
  const references = Array.isArray(set.references) ? set.references.map(reference => ({ profileId: record(reference)?.profileId })) : [];
  return { ...source, set: { ...set, settings: { ...settings, characters }, references } };
}

function safeServerUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new ActionFailure('An explicit AI server endpoint URL is required.');
  let result: URL;
  try { result = new URL(raw); } catch { throw new ActionFailure('The AI server URL is invalid.'); }
  if (!['https:', 'http:'].includes(result.protocol) || result.username || result.password || result.search || result.hash) {
    throw new ActionFailure('Use a plain HTTP or HTTPS endpoint. Enter credentials only through the PDFit settings form.');
  }
  return result.toString();
}

type OutlineRow = { key: string; title: string; depth: number; page: number | null };
function outlineRows(value: unknown): OutlineRow[] | null {
  const source = record(value);
  const result = record(source?.outline) ?? record(source?.result) ?? source;
  const rows = result?.entries;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000 || result?.status === 'pending' || result?.status === 'loading' || result?.pending || result?.needsLoad || (result?.mode !== undefined && result.mode !== 'view')) return null;
  return rows.every(row => typeof row?.key === 'string' && typeof row?.title === 'string' && Number.isInteger(row?.depth) && (row?.page === null || Number.isInteger(row?.page))) ? rows : null;
}
const normalizeHeading = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');

/** Match only unambiguous exact heading lines in already saved OCR, preserving existing links. */
export function alignOutlineRows(rows: OutlineRow[], pages: { page: number; text: string }[]): OutlineRow[] {
  const titles = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const key = normalizeHeading(row.title);
    if (key.length < 3) return;
    const existing = titles.get(key) ?? [];
    existing.push(index);
    titles.set(key, existing);
  });
  const candidates = new Map<number, Set<number>>();
  for (const { page, text } of pages) {
    const matches = new Set<number>();
    const lines = text.split(/\r?\n/).map(normalizeHeading).filter(Boolean);
    // Exact one- or two-line matches tolerate line-wrap in OCR without matching substrings.
    for (let index = 0; index < lines.length; index++) {
      for (const key of [lines[index], lines[index] + (lines[index + 1] ?? '')]) {
        const found = titles.get(key);
        if (found?.length === 1) matches.add(found[0]);
      }
    }
    // Printed table-of-contents pages commonly contain many headings. They are not destination evidence.
    if (matches.size > 4 || /(?:table\s+of\s+contents|^\s*목\s*차\s*$)/im.test(text)) continue;
    for (const index of matches) {
      const existing = candidates.get(index) ?? new Set<number>();
      existing.add(page);
      candidates.set(index, existing);
    }
  }
  const linked = rows.map(row => ({ ...row }));
  for (let index = 0; index < linked.length; index++) {
    if (linked[index].page !== null) continue;
    const matches = candidates.get(index);
    if (matches?.size !== 1) continue;
    const candidate = [...matches][0];
    const previous = linked.slice(0, index).reverse().find(row => row.page !== null)?.page ?? 1;
    const next = rows.slice(index + 1).find(row => row.page !== null)?.page ?? Number.MAX_SAFE_INTEGER;
    if (candidate >= previous && candidate <= next) linked[index].page = candidate;
  }
  return linked;
}

async function alignOutline(context: Bot2Context, host: Host, signal: AbortSignal): Promise<ApiResult> {
  const book = targetBook({}, context);
  const revision = await revisionFor(book, context, signal);
  const visible = outlineRows(await host.execute('viewer.outline', {}));
  if (!visible) throw new ActionFailure('An effective, fully loaded visible outline is required.');
  const target = bookPath('/api/outlines', book);
  const storedBefore = await request(target, signal).then(result => result.data).catch(error => {
    if (error instanceof ApiFailure && error.status === 404) return null;
    throw error;
  });
  const stored = record(storedBefore)?.entries;
  if (Array.isArray(stored) && (!stored.length || JSON.stringify(stored) !== JSON.stringify(visible))) {
    throw new ActionFailure('The displayed outline and stored outline disagree. Refresh or save the displayed outline before matching pages.');
  }
  const coverage = record((await request('/api/ocr/scan/pages' + query(book), signal)).data);
  if (!Array.isArray(coverage?.pages)) throw new ActionFailure('The OCR coverage is unavailable.');
  const indices = [...new Set(coverage.pages)].filter((index): index is number => Number.isSafeInteger(index) && index >= 0 && (!context.pageCount || index < context.pageCount));
  const pages: { page: number; text: string }[] = [];
  // Read bounded batches of already cached pages. No scans or inferred links are made here.
  for (let offset = 0; offset < indices.length; offset += 8) {
    signal.throwIfAborted();
    const batch = await Promise.all(indices.slice(offset, offset + 8).map(async pageIndex => {
      const data = record((await request('/api/ocr/page' + query({ folder: book.folder, filename: book.filename, pageIndex }), signal, 'GET', undefined, revision)).data);
      return { page: pageIndex + 1, text: typeof data?.text === 'string' ? data.text : '' };
    }));
    pages.push(...batch);
  }
  const entries = alignOutlineRows(visible, pages);
  const matched = entries.filter((row, index) => row.page !== null && visible[index].page === null).length;
  if (!matched) return { status: 200, data: { matched: 0, scanned: pages.length, unresolved: entries.filter(row => row.page === null).length, entries } };
  const latest = await host.snapshot();
  if (!sameBook(latest.book, book) || latest.revision !== context.revision) throw new ActionFailure('The reader or document revision changed during outline matching.');
  const storedAfter = await request(target, signal).then(result => result.data).catch(error => {
    if (error instanceof ApiFailure && error.status === 404) return null;
    throw error;
  });
  if (JSON.stringify(storedAfter) !== JSON.stringify(storedBefore)) throw new ActionFailure('The stored outline changed during matching.');
  await request(target, signal, 'PUT', { entries }, revision, storedBefore === null);
  await invalidate(host, book, 'outline');
  const saved = record((await request(target, signal, 'GET', undefined, revision)).data)?.entries;
  if (JSON.stringify(saved) !== JSON.stringify(entries)) throw new ActionFailure('The saved outline could not be confirmed after matching.', true);
  return { status: 200, data: { matched, scanned: pages.length, unresolved: entries.filter(row => row.page === null).length, entries } };
}

async function runAction(command: Bot2Command, context: Bot2Context, host: Host, signal: AbortSignal): Promise<ApiResult> {
  const a = command.args;
  const get = (path: string) => request(path, signal);
  const send = (path: string, method: string, body?: unknown, revision?: string) => request(path, signal, method, body, revision);
  const book = () => targetBook(a, context);
  const path = (prefix: string) => bookPath(prefix, book());
  const bookQuery = (extra: JsonRecord = {}) => query({ ...book(), ...extra });
  const page = () => targetPage(a, context, book());
  const ocrPage = () => ({ folder: book().folder, filename: book().filename, pageIndex: page() - 1 });
  const revision = () => revisionFor(book(), context, signal);
  const documentId = () => {
    const value = context.viewer?.documentId;
    if (typeof value !== 'string' || !value) throw new ActionFailure('The annotation document identity is unavailable.');
    return value;
  };
  const mutation = async (result: Promise<ApiResult>, events: string[]) => {
    const value = await result;
    notify(...events);
    return value;
  };
  const contentMutation = async (result: Promise<ApiResult>, kind: Invalidation) => {
    const value = await result;
    await invalidate(host, book(), kind);
    return value;
  };
  const events = ['folders-changed', 'tags-changed', 'favorites-changed'];
  const tagPath = () => `/api/tags/book/${encode(book().folder)}/${encode(book().filename)}`;
  const comicQuery = (extra: JsonRecord = {}) => bookQuery({ key: a.section, ...extra });
  const tagFolderPath = `/api/tag-folders`;
  if (command.action.startsWith('viewer.') || command.action === 'library.open_book' || command.action === 'library.navigate' || command.action === 'library.upload_pdf' || command.action === 'cover.upload') {
    if (context.viewer?.access === 'sample' && ['viewer.clip_create', 'viewer.edit_pdf'].includes(command.action) || context.viewer?.access === 'free-drive' && command.action === 'viewer.edit_pdf') {
      throw new ActionFailure('This document access mode does not support that PDF modification.');
    }
    const args = command.action === 'library.open_book' ? { ...a, ...targetBook(a, context, true) } : command.action === 'cover.upload' ? { ...a, ...book() } : a;
    const data = await host.execute(command.action, args);
    if (data === false || record(data)?.ok === false || record(data)?.status === 'failed') throw new ActionFailure('The active PDFit surface did not complete the operation.');
    if (data === undefined) throw new ActionFailure('The active PDFit surface does not support this action.');
    return { data, status: 200 };
  }

  if (command.action.startsWith('annotations.') && context.viewer?.access !== undefined && context.viewer.access !== 'local') {
    throw new ActionFailure('This document access mode does not support local annotations.');
  }
  switch (command.action) {
    case 'library.list_folders': return get('/api/folders');
    case 'library.list_books': return get(`/api/folders/${encode(a.folder)}/files`);
    case 'library.recent': return get('/api/folders/recent-books');
    case 'library.refresh': return mutation(send('/api/folders/refresh', 'POST'), events);
    case 'library.create_folder': return mutation(send('/api/folders', 'POST', { name: a.name, parent: a.parent }), events);
    case 'library.rename_folder': return mutation(send(`/api/folders/${encode(a.folder)}`, 'PATCH', { newName: a.newName }), events);
    case 'library.folder_color': return mutation(send(`/api/folders/${encode(a.folder)}/color`, 'PATCH', { color: a.color }), events);
    case 'library.delete_folder': return mutation(send(`/api/folders/${encode(a.folder)}`, 'DELETE'), events);
    case 'library.rename_book': return mutation(send('/api/folders/files/rename', 'PATCH', { ...book(), newName: a.newName }), [...events, 'book-renamed']);
    case 'library.move_book': return mutation(send('/api/folders/move', 'POST', { fromFolder: book().folder, toFolder: a.toFolder, filename: book().filename, driveFileId: book().driveFileId }), events);
    case 'library.delete_book': return mutation(send(filePath(book()), 'DELETE', book().driveFileId ? { driveFileId: book().driveFileId } : undefined, await revision()), events);
    case 'library.search': return get('/api/search/books' + query({ q: a.query }));
    case 'library.find_content': return get(`/api/search/content/${encode(a.scope)}` + query({ q: a.query }));
    case 'library.book_content': return get(`/api/search/book-content/${encode(a.scope)}` + bookQuery({ q: a.query }));
    case 'library.favorite_books': return get('/api/favorites/books');
    case 'library.favorite_set': return mutation(send(path('/api/favorites'), a.enabled ? 'PUT' : 'DELETE'), ['favorites-changed']);
    case 'cover.list': return get('/api/covers');
    case 'cover.find': return get('/api/covers/candidates' + query({ q: a.query, source: a.source }));
    case 'cover.apply': return mutation(send('/api/covers', 'PUT', { ...book(), title: a.title ?? '', imageUrl: a.imageUrl, source: a.source, pageUrl: a.pageUrl }), ['covers-changed']);
    case 'cover.restore': return mutation(send('/api/covers' + bookQuery(), 'DELETE'), ['covers-changed']);
    case 'library.reading_progress': return get(path('/api/progress'));
    case 'library.set_reading_progress': return send(path('/api/progress'), 'PUT', { page: page() });
    case 'tags.list': return get('/api/tags/summary');
    case 'tags.books': return get(`/api/tags/${encode(a.tag)}/books`);
    case 'tags.untagged': return get('/api/tags/untagged-books');
    case 'tags.book': return get(tagPath() + query({ driveFileId: book().driveFileId }));
    case 'tags.add': return mutation(send(tagPath(), 'POST', { tag: a.tag, driveFileId: book().driveFileId }), ['tags-changed']);
    case 'tags.remove': return mutation(send(`${tagPath()}/${encode(a.tag)}` + query({ driveFileId: book().driveFileId }), 'DELETE'), ['tags-changed']);
    case 'tags.delete': return mutation(send(`/api/tags/${encode(a.tag)}`, 'DELETE'), ['tags-changed']);
    case 'tags.color': return mutation(send(`/api/tags/${encode(a.tag)}/color`, 'PATCH', { color: a.color }), ['tags-changed']);
    case 'tags.auto': return mutation(send(`${tagPath()}/auto`, 'POST', { driveFileId: book().driveFileId }), ['tags-changed']);
    case 'tag_folders.list': return get(tagFolderPath);
    case 'tag_folders.create': return mutation(send(tagFolderPath, 'POST', { name: a.name }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.edit': return mutation(send(`${tagFolderPath}/${encode(a.id)}/details`, 'PATCH', { name: a.name, color: a.color }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.move': return mutation(send(`${tagFolderPath}/${encode(a.id)}/move`, 'POST', { direction: a.direction, neighborId: a.neighborId }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.remove': return mutation(send(`${tagFolderPath}/${encode(a.name)}`, 'DELETE'), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.add_tag': return mutation(send(`${tagFolderPath}/${encode(a.name)}/tags/${encode(a.tag)}`, 'PUT'), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.remove_tag': return mutation(send(`${tagFolderPath}/${encode(a.name)}/tags/${encode(a.tag)}`, 'DELETE'), ['tags-changed', 'tag-folders-changed']);
    case 'ocr.read': {
      const result = await send('/api/ocr/page' + query(ocrPage()), 'GET', undefined, sameBook(book(), context.book) ? context.revision : undefined);
      return result.status === 204 ? { status: 200, data: { status: 'missing', page: page(), text: null } } : result;
    }
    case 'ocr.text_layer': return send('/api/ocr/page/text-layer', 'POST', ocrPage(), await revision());
    case 'ocr.scan_page': return contentMutation(send('/api/ocr/page', 'POST', { ...ocrPage(), refreshEmpty: a.refreshEmpty }, await revision()), 'page-ocr');
    case 'ocr.status': return get('/api/ocr/scan' + bookQuery());
    case 'ocr.coverage': {
      const result = await get('/api/ocr/scan/pages' + bookQuery());
      return { ...result, data: { ...record(result.data), pageIndicesStartAt: 0, totalPages: sameBook(book(), context.book) ? context.pageCount : undefined } };
    }
    case 'ocr.scan_document': return send('/api/ocr/scan', 'POST', { ...book(), startPage: a.startPage }, await revision());
    case 'ocr.cancel_scan': return send('/api/ocr/scan/cancel', 'POST', { ...book(), id: a.id }, await revision());
    case 'ocr.edit': return contentMutation(send('/api/ocr/page', 'PUT', { ...ocrPage(), revision: a.revision, text: a.text }, await revision()), 'page-ocr');
    case 'ocr.blank': return contentMutation(send('/api/ocr/page', 'PUT', { ...ocrPage(), revision: a.revision, source: 'blank' }, await revision()), 'page-ocr');
    case 'ocr.delete': return contentMutation(send('/api/ocr/page', 'DELETE', { ...ocrPage(), revision: a.revision }, await revision()), 'page-ocr');
    case 'outline.stored': return get(path('/api/outlines')).then(result => {
      const entries = record(result.data)?.entries;
      if (!Array.isArray(entries)) throw new ActionFailure('Invalid stored outline response.');
      return { ...result, data: { status: entries.length ? 'stored' : 'deleted', entries } };
    }).catch(error => {
      if (error instanceof ApiFailure && error.status === 404) return { status: 200, data: { status: 'missing', entries: null } };
      throw error;
    });
    case 'outline.save': {
      const target = path('/api/outlines');
      await contentMutation(send(target, 'PUT', { entries: a.entries }, await revision()), 'outline');
      return get(target);
    }
    case 'outline.delete': return contentMutation(send(path('/api/outlines'), 'DELETE', undefined, await revision()), 'outline');
    case 'outline.align': return alignOutline(context, host, signal);
    case 'index.read': return get(path('/api/book-index'));
    case 'index.save': return contentMutation(send(path('/api/book-index'), 'PUT', { index: { firstPdfPage: a.firstPdfPage, entries: a.entries }, expectedRevision: a.expectedRevision }, await revision()), 'index');
    case 'index.reset': return contentMutation(send(path('/api/book-index'), 'PUT', { index: { firstPdfPage: 1, entries: [] }, expectedRevision: a.expectedRevision }, await revision()), 'index');
    case 'comments.list': return get('/api/book-comments' + bookQuery({ id: a.id, page: a.listPage, referencePage: a.referencePage }));
    case 'comments.create': return contentMutation(send('/api/book-comments' + bookQuery({ id: command.id }), 'POST', { body: a.body, referencePages: a.referencePages }, await revision()), 'comments');
    case 'comments.edit': return contentMutation(send('/api/book-comments' + bookQuery({ id: a.id }), 'PATCH', { body: a.body, referencePages: a.referencePages }, await revision()), 'comments');
    case 'comments.delete': return contentMutation(send('/api/book-comments' + bookQuery({ id: a.id }), 'DELETE', undefined, await revision()), 'comments');
    case 'clips.list': return get(path('/api/bookmarks'));
    case 'clips.edit': {
      const { id, ...patch } = a;
      const saved = await send(`/api/bookmarks/${encode(id)}`, 'PATCH', patch, context.revision);
      const owner = record(saved.data);
      if (typeof owner?.folder === 'string' && typeof owner.filename === 'string') await invalidate(host, { folder: owner.folder, filename: owner.filename }, 'clip-memo');
      notify('bookmarks-changed');
      return saved;
    }
    case 'clips.delete': return mutation(send(`/api/bookmarks/${encode(a.id)}`, 'DELETE'), ['bookmarks-changed']);
    case 'clips.retry_ocr': return mutation(send(`/api/bookmarks/${encode(a.id)}/ocr`, 'POST'), ['bookmarks-changed']);
    case 'annotations.list': return get('/api/annotations' + query({ documentId: documentId() }));
    case 'annotations.create': return contentMutation(send('/api/annotations', 'POST', {
      id: command.id, operationId: command.id, documentId: documentId(), pageIndex: page() - 1, type: a.type, geometry: a.geometry, style: a.style,
    }, await revision()), 'annotation');
    case 'annotations.edit': return contentMutation(send(`/api/annotations/${encode(a.id)}`, 'PATCH', { geometry: a.geometry, style: a.style }, await revision()), 'annotation');
    case 'annotations.delete': return contentMutation(send(`/api/annotations/${encode(a.id)}`, 'DELETE', undefined, await revision()), 'annotation');
    case 'translation.read': return send('/api/page-translation' + bookQuery({ page: page() }), 'GET', undefined, context.revision);
    case 'translation.generate': return send('/api/page-translation', 'POST', { ...book(), page: page(), languages: { source: a.source, target: a.target }, input: a.text === undefined ? { mode: 'ocr' } : { mode: 'manual', text: a.text } }, await revision());
    case 'translation.edit': return send('/api/page-translation' + bookQuery({ page: page() }), 'PATCH', { markdown: a.markdown, previousMarkdown: a.previousMarkdown }, await revision());
    case 'translation.language': return send('/api/page-translation/languages' + bookQuery(), 'PUT', { field: a.field, language: a.language });
    case 'speech.summary_status': return send('/api/ocr/page/speech/summary/status', 'POST', ocrPage(), await revision());
    case 'speech.summary': {
      const pdfRevision = await revision();
      const source = record((await send('/api/ocr/page/speech/summary/status', 'POST', ocrPage(), pdfRevision)).data);
      if (!source || !source.context || !Array.isArray(source.missing) || source.missing.length) throw new ActionFailure('The page summary requires complete saved OCR for the relevant pages.');
      await send('/api/ocr/page/speech/summary', 'POST', { ...ocrPage(), context: source.context, expected: record(source.summary)?.scriptRevision ?? null }, pdfRevision);
      return send('/api/ocr/page/speech/summary/status', 'POST', ocrPage(), pdfRevision);
    }
    case 'speech.script': return send('/api/ocr/page/speech/script', 'POST', { ...ocrPage(), revision: a.revision }, await revision());
    case 'speech.status': return send('/api/ocr/page/speech/script/status', 'POST', { ...ocrPage(), revision: a.revision }, await revision());
    case 'calendar.month': return get('/api/calendar/month' + query({ first: a.first, zone: a.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }));
    case 'calendar.books': return get('/api/calendar/books' + query({ q: a.query }));
    case 'calendar.plan': return send('/api/calendar/plans', 'POST', { id: a.id, book: { folder: book().folder, filename: book().filename, source: a.source ?? '', mountId: a.mountId }, start: a.start, weekdays: a.weekdays, daily: a.daily, total: a.total });
    case 'calendar.delete_plan': return send(`/api/calendar/plans/${encode(a.id)}`, 'DELETE');
    case 'sharing.recipients': return get('/api/book-sharing/recipients');
    case 'sharing.inbox': return get('/api/book-sharing/library');
    case 'sharing.grants': return get('/api/book-sharing/outgoing' + bookQuery());
    case 'sharing.send_book': return send('/api/book-sharing', 'POST', { kind: 'book', folder: book().folder, filename: book().filename, recipient: a.recipient });
    case 'sharing.send_tag': return send('/api/book-sharing', 'POST', { kind: 'tag', tag: a.tag, recipient: a.recipient });
    case 'sharing.revoke': return send(`/api/book-sharing/grants/${encode(a.id)}`, 'DELETE');
    case 'sharing.dismiss': return send(`/api/book-sharing/incoming/${encode(a.id)}`, 'DELETE');
    case 'drive.books': {
      const result = await get('/api/drive/books' + query({ collection: a.collection ?? 'favorites' }));
      return { ...result, data: safeDrive(result.data) };
    }
    case 'drive.mounts': {
      const result = await get('/api/drive');
      return { ...result, data: safeDrive(result.data) };
    }
    case 'drive.account_folders': {
      const result = await get(`/api/drive/accounts/${encode(a.id)}/folders` + query({ pageToken: a.pageToken }));
      return { ...result, data: safeDrive(result.data) };
    }
    case 'drive.mount_folders':
    case 'drive.refresh_mount': {
      const result = await send(`/api/drive/mounts/${encode(a.id)}/folders` + query({ folder: a.folder }), command.action === 'drive.refresh_mount' ? 'POST' : 'GET');
      return { ...result, data: safeDrive(result.data) };
    }
    case 'drive.add_mount': return mutation(send('/api/drive/mounts', 'POST', { accountId: a.accountId, folder: a.folder }), ['folders-changed']);
    case 'drive.remove_mount': return send(`/api/drive/mounts/${encode(a.id)}`, 'DELETE');
    case 'drive.remove_account': return send(`/api/drive/accounts/${encode(a.id)}`, 'DELETE');
    case 'drive.favorite': return mutation(send(`/api/drive/mounts/${encode(a.mountId)}/books/${encode(a.fileId)}`, 'PATCH', { favorite: a.favorite }), ['favorites-changed']);
    case 'drive.tag': return mutation(send(`/api/drive/mounts/${encode(a.mountId)}/books/${encode(a.fileId)}`, 'PATCH', { tag: a.tag, assigned: a.assigned }), ['tags-changed']);
    case 'settings.model_defaults':
    case 'settings.model_list': {
      const result = await get(command.action === 'settings.model_list' ? '/api/settings/ai-servers' : '/api/settings/ai-models/defaults');
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.select_model': {
      const result = await send('/api/settings/ai-models/defaults', 'PATCH', { role: a.role, choice: a.choice });
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.model_limits': {
      const result = await send('/api/settings/ai-models/defaults', 'PATCH', { role: a.role, concurrency: a.concurrency, timeoutMinutes: a.timeoutMinutes });
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.server_create': {
      const result = await send('/api/settings/ai-servers', 'POST', { ...a, url: safeServerUrl(a.url) });
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.server_edit': {
      const { id, ...patch } = a;
      const result = await send(`/api/settings/ai-servers/${encode(id)}`, 'PATCH', patch);
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.server_delete': return send(`/api/settings/ai-servers/${encode(a.id)}`, 'DELETE');
    case 'study.comic_sections': return get('/api/study-comics/published' + bookQuery());
    case 'study.comic_status': return get('/api/study-comics' + comicQuery());
    case 'study.comic_generate': return send('/api/study-comics' + comicQuery(), 'POST', { mode: a.mode, revision: a.revision, language: a.language, setId: a.setId, bookSummary: a.bookSummary }, await revision());
    case 'study.comic_delete': return send('/api/study-comics' + comicQuery({ revision: a.revision }), 'DELETE', undefined, await revision());
    case 'study.jobs': return get('/api/study-comics/jobs' + query({ ids: Array.isArray(a.ids) ? a.ids.join(',') : undefined, active: a.active ? '1' : undefined }));
    case 'study.cancel_job': return send(`/api/study-comics/jobs/${encode(a.id)}`, 'DELETE');
    case 'study.retry_job': return send(`/api/study-comics/tasks/${encode(a.id)}/retry`, 'POST');
    case 'study.education_sets': return get('/api/study-education/library/sets');
    case 'study.education_set': {
      const result = await get(`/api/study-education/library/sets/${encode(a.id)}`);
      return { ...result, data: educationView(result.data) };
    }
    case 'study.education_create': {
      const result = await send('/api/study-education/library/sets', 'POST', { name: a.name });
      return { ...result, data: educationView(result.data) };
    }
    case 'study.education_rename': {
      const result = await send(`/api/study-education/library/sets/${encode(a.id)}`, 'PATCH', { name: a.name, revision: a.revision });
      return { ...result, data: educationView(result.data) };
    }
    case 'study.education_edit': {
      const target = `/api/study-education/library/sets/${encode(a.id)}`;
      const saved = record((await get(target)).data);
      const set = record(saved?.set);
      const settings = record(set?.settings);
      if (!set || saved?.revision !== a.revision || !Array.isArray(settings?.characters) || !Array.isArray(a.characters)) throw new ActionFailure('The education set changed. Read it again before editing.');
      const previousCharacters = settings.characters;
      // Keep reader-uploaded reference photos out of model input. Reattach them from the current set.
      const characterIds = new Set(a.characters.map(character => record(character)?.id));
      const characters = a.characters.map(character => {
        const fields = record(character)!;
        const old = previousCharacters.find((item: unknown) => record(item)?.id === fields.id);
        return { ...fields, photos: record(old)?.photos };
      });
      const references = Array.isArray(set.references) ? set.references.filter(reference => characterIds.has(record(reference)?.profileId)) : [];
      const result = await send(target, 'PUT', { revision: a.revision, name: set.name, settings: { background: a.background, characters }, references });
      return { ...result, data: educationView(result.data) };
    }
    case 'study.episode_create': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes`, 'POST', a.episode);
    case 'study.episode_edit': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes/${encode(a.episodeId)}`, 'PUT', a.episode);
    case 'study.episode_delete': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes/${encode(a.episodeId)}`, 'DELETE');
    case 'study.education_delete': return send(`/api/study-education/library/sets/${encode(a.id)}`, 'DELETE');
    case 'study.education_generation': return get(`/api/study-education/library/sets/${encode(a.id)}/generation`);
    case 'study.education_generate': return send(`/api/study-education/library/sets/${encode(a.id)}/generate`, 'POST', { language: a.language, count: a.count, key: command.id });
    case 'study.education_cancel': return send(`/api/study-education/library/sets/${encode(a.id)}/generation/cancel`, 'POST', { id: a.jobId });
    case 'study.education_retry': return send(`/api/study-education/library/sets/${encode(a.id)}/generation/retry`, 'POST', { id: a.jobId });
    case 'study.batch_status': return get('/api/study-comics/batch');
    case 'study.batch_start': {
      const entries = (await get(`/api/tags/${encode(a.tag)}/books`)).data;
      if (!Array.isArray(entries) || !entries.length || entries.some(item => !record(item) || record(item)?.driveFileId || typeof record(item)?.folder !== 'string' || typeof record(item)?.filename !== 'string')) {
        throw new ActionFailure('The batch requires the exact current list of tagged local books.');
      }
      const books = entries.map(item => ({ folder: record(item)?.folder, filename: record(item)?.filename }));
      return send('/api/study-comics/batch', 'POST', { action: 'start', tag: a.tag, setId: a.setId, language: a.language, books });
    }
    case 'study.batch_control': return send('/api/study-comics/batch', 'POST', { action: a.action, id: a.id });
    case 'study.batch_retry_section': return send('/api/study-comics/batch', 'POST', { ...a, action: 'retrySection', refreshSource: a.refreshSource || undefined });
    case 'study.batch_retry_preparation': return send('/api/study-comics/batch', 'POST', { ...a, action: 'retryPreparation' });
    default: throw new ActionFailure('This action has no browser implementation.');
  }
}

const confirmationActions = new Set([
  'library.delete_folder', 'library.delete_book', 'tags.delete', 'tag_folders.remove', 'ocr.delete', 'outline.delete', 'index.reset',
  'calendar.delete_plan', 'sharing.send_book', 'sharing.send_tag', 'sharing.revoke', 'sharing.dismiss', 'drive.remove_mount',
  'study.comic_delete', 'study.education_delete', 'study.episode_delete', 'drive.remove_account', 'settings.server_delete',
]);

async function confirmAction(command: Bot2Command, context: Bot2Context, signal: AbortSignal): Promise<boolean> {
  if (!confirmationActions.has(command.action) && !(command.action === 'viewer.edit_pdf' && ['delete', 'replace'].includes(String(command.args.operation)))) return true;
  const args = command.args;
  const bookTarget = ['library.delete_book', 'ocr.delete', 'outline.delete', 'index.reset', 'sharing.send_book', 'study.comic_delete', 'viewer.edit_pdf'].includes(command.action);
  const targetFields = bookTarget ? [args.folder ?? context.book?.folder, args.filename ?? context.book?.filename, args.section, args.page ?? (command.action === 'ocr.delete' ? context.page : undefined)]
    : [args.folder, args.tag, args.name, args.id, args.episodeId];
  const target = targetFields.filter(item => typeof item === 'string' || typeof item === 'number').join(' / ');
  let recipient = '';
  if (command.action === 'sharing.send_book' || command.action === 'sharing.send_tag') {
    const accounts = record((await request('/api/book-sharing/recipients', signal)).data)?.accounts;
    const selected = Array.isArray(accounts) ? accounts.find(account => account?.id === args.recipient) : undefined;
    if (typeof selected?.email !== 'string') throw new ActionFailure('The selected sharing recipient is no longer available.');
    recipient = ` → ${selected.email}`;
  }
  signal.throwIfAborted();
  const spec = actionFor(command.action)!;
  // Reproduce the human UI's explicit delete/share decision for irreversible or externally visible changes.
  const detail = (target + recipient).replace(/[\r\n\0]/g, ' ').slice(0, 1500);
  return window.confirm(`Bot2 · ${spec.label}\n${detail}\n\n이 작업을 실행하시겠습니까?`);
}

export async function executeBrowserAction(command: Bot2Command, context: Bot2Context, host: Host, signal: AbortSignal): Promise<Bot2Receipt> {
  const spec = actionFor(command.action);
  const failure = (message: string): Bot2Receipt => ({ commandId: command.id, status: 'failed', message });
  if (!spec || spec.kind !== command.kind || (spec.surfaces && !spec.surfaces.includes(context.surface)) || !validateActionArgs(spec, command.args)) {
    return failure('The requested PDFit action or parameters are invalid for this surface.');
  }
  let started = false;
  try {
    signal.throwIfAborted();
    const live = await host.snapshot();
    if (live.tabId !== context.tabId || live.surface !== context.surface || !sameBook(live.book, context.book) || live.revision !== context.revision) {
      return failure('The current PDFit tab or document changed. Refresh the task context before continuing.');
    }
    if (!await confirmAction(command, live, signal)) return failure('The user declined the action.');
    signal.throwIfAborted();
    started = true;
    const result = await runAction(command, live, host, signal);
    if (result.status === 202 || command.kind === 'job') {
      return { commandId: command.id, status: 'pending', data: result.data, message: 'PDFit accepted the background operation. Its final state must be checked using the matching status action.' };
    }
    return { commandId: command.id, status: 'done', data: result.data };
  } catch (error) {
    const knownFailure = error instanceof ApiFailure && error.status >= 400 && error.status < 500 || error instanceof ActionFailure && !error.uncertain;
    const mayHaveChanged = started && spec.kind !== 'read' && !knownFailure;
    return {
      commandId: command.id,
      status: mayHaveChanged ? 'unknown' : 'failed',
      message: error instanceof ApiFailure || error instanceof ActionFailure ? error.message : signal.aborted ? 'The action was interrupted.' : 'The PDFit request did not complete.',
    };
  }
}
