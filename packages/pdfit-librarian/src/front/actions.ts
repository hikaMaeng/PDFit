import { actionFor, validateActionArgs } from '../common/actions.js';
import { bookPageLink, type LibrarianCommand, type LibrarianContext, type LibrarianReceipt } from '../common/protocol/librarian/index.js';

type Book = { folder: string; filename: string; driveFileId?: string };
type Host = {
  snapshot(): Promise<LibrarianContext> | LibrarianContext;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};
type JsonRecord = Record<string, unknown>;
type ApiResult = { data: unknown; status: number; receiptStatus?: LibrarianReceipt['status']; message?: string };
/** What the user is asked to approve before a change runs. */
export type Approval = { title: string; items: string[]; note?: string };
class ApiFailure extends Error {
  constructor(readonly status: number, message = `PDFit returned HTTP ${status}.`) { super(message); }
}
class ActionFailure extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

const READ_PAGES_LIMIT = 40;
const READ_PAGES_CHARS = 80_000;

function record(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;
}
export function cancellationResult(result: ApiResult, id: unknown, source: 'ocr' | 'study' | 'education'): ApiResult {
  const job = record(source === 'ocr' ? record(result.data)?.job : result.data);
  if (!job || typeof id !== 'string' || job.id !== id) {
    return { ...result, receiptStatus: 'unknown', message: '응답에서 취소 대상의 작업 번호를 확인할 수 없습니다.' };
  }
  const status = source === 'study' ? job.phase : job.status;
  if (status === 'cancelled') return { ...result, receiptStatus: 'done' };
  if (['done', 'completed', 'succeeded', 'failed'].includes(String(status))) {
    return { ...result, receiptStatus: 'failed', message: '이미 종료된 작업이라 취소하지 못했습니다.' };
  }
  if (job.running === true || ['queued', 'pending', 'running', 'processing', 'cancelling', 'stopping'].includes(String(status))) {
    return { ...result, receiptStatus: 'pending', message: '작업이 아직 종료되지 않았습니다. 같은 작업 번호의 상태를 확인하세요.' };
  }
  return { ...result, receiptStatus: 'unknown', message: '작업이 취소됐는지 확인할 수 없습니다.' };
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
const tagBookPath = (book: Book) => `/api/tags/book/${encode(book.folder)}/${encode(book.filename)}`;
const bookName = (book: Book) => `${book.folder}/${book.filename}`;

function targetBook(args: JsonRecord): Book {
  if (typeof args.folder !== 'string' || typeof args.filename !== 'string') throw new ActionFailure('The complete target folder and filename are required.');
  return { folder: args.folder, filename: args.filename, ...(typeof args.driveFileId === 'string' && { driveFileId: args.driveFileId }) };
}

function targetPage(args: JsonRecord): number {
  if (!Number.isInteger(args.page) || Number(args.page) < 1) throw new ActionFailure('A valid physical PDF page is required.');
  return Number(args.page);
}

// All paths, methods and body shapes originate from the fixed action implementations below.
async function request(path: string, signal: AbortSignal, method = 'GET', body?: unknown, revision?: string): Promise<ApiResult> {
  if (!path.startsWith('/api/') || path.includes('#')) throw new ActionFailure('Invalid API target.');
  signal.throwIfAborted();
  const headers = new Headers({ Accept: 'application/json' });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (revision) headers.set('X-Pdfit-Page-Revision', revision);
  const response = await window.fetch(path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal, redirect: 'error',
  });
  if (!response.ok) throw new ApiFailure(response.status);
  if (response.status === 204) return { status: response.status, data: null };
  const type = response.headers.get('Content-Type') ?? '';
  if (type.includes('application/json')) return { status: response.status, data: await response.json() };
  // Several UI routes acknowledge successful writes with an empty text response.
  if (method !== 'GET' && response.status >= 200 && response.status < 300) return { status: response.status, data: null };
  throw new ActionFailure('PDFit returned an unsupported response format.');
}

async function upload(path: string, signal: AbortSignal, method: 'POST'|'PUT', body: FormData | Blob, revision?: string): Promise<ApiResult> {
  if (!path.startsWith('/api/') || path.includes('#')) throw new ActionFailure('Invalid upload target.');
  const headers = new Headers({ Accept: 'application/json' });
  if (revision) headers.set('X-Pdfit-Page-Revision', revision);
  const response = await window.fetch(path, { method, headers, body, signal, cache:'no-store', redirect:'error' });
  if (!response.ok) throw new ApiFailure(response.status);
  return { status:response.status, data:response.status === 204 ? null : await response.json() };
}

async function readerImage(host: Host, index: unknown): Promise<{file:File; base64:string; mimeType:string}> {
  if (!Number.isInteger(index) || Number(index) < 1 || Number(index) > 3) throw new ActionFailure('A reader image attachment index is required.');
  const result = await host.execute('host.image_attachment', { attachment:index });
  if (result instanceof File) {
    const bytes = new Uint8Array(await result.arrayBuffer());
    let binary = '';
    for (let offset=0;offset<bytes.length;offset+=8192) binary += String.fromCharCode(...bytes.subarray(offset,offset+8192));
    return { file:result, base64:btoa(binary), mimeType:result.type };
  }
  const value = record(result);
  if (typeof value?.imageBase64 !== 'string' || typeof value.mimeType !== 'string' || !['image/png','image/jpeg','image/webp','image/gif'].includes(value.mimeType)) throw new ActionFailure('The specified reader image attachment is unavailable.');
  const bytes = Uint8Array.from(atob(value.imageBase64),character=>character.charCodeAt(0));
  const filename = typeof value.name === 'string' ? value.name : `attachment-${index}.${value.mimeType.split('/')[1]}`;
  return {file:new File([bytes],filename,{type:value.mimeType}),base64:value.imageBase64,mimeType:value.mimeType};
}


function notify(...events: string[]) {
  for (const name of events) window.dispatchEvent(new Event(name));
}

async function revisionFor(book: Book, signal: AbortSignal): Promise<string | undefined> {
  if (book.driveFileId) return undefined;
  const response = await request(`${filePath(book)}/page-edit`, signal);
  const revision = record(response.data)?.revision;
  if (typeof revision !== 'string' || !revision) throw new ActionFailure('The current PDF revision could not be established.');
  return revision;
}

/** A selection is stored as server and model ids; a person knows them by name. */
function namedDefaults(defaults: unknown, servers: unknown): unknown {
  const named = { ...record(defaults) };
  for (const role of ['llm', 'embedding', 'ocr', 'image', 'tts']) {
    const choice = record(named[role]);
    const server = choice && Array.isArray(servers) ? record(servers.find(row => record(row)?.id === choice.serverId)) : undefined;
    if (!choice || !server) continue;
    const model = ['llmCandidates', 'embeddingCandidates', 'mediaCandidates']
      .flatMap(key => Array.isArray(server[key]) ? server[key] as unknown[] : [])
      .map(record).find(candidate => candidate?.id === choice.modelId);
    named[role] = { ...choice, server: server.name, ...(model && { model: model.name }) };
  }
  return named;
}

function safeSettings(value: unknown): unknown {
  const project = (row: unknown) => {
    const source = record(row);
    if (!source) return {};
    const fields = ['id', 'name', 'type', 'connectionVersion', 'requestTimeoutMinutes', 'botContextTokens', 'concurrency', 'timeoutMinutes', 'llm', 'llmExplicit', 'ocr', 'image', 'tts', 'embedding'];
    const safe = Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
    if(source.headers) safe.hasCredentials = Object.keys(record(source.headers) ?? {}).length>0;
    if (source.server) safe.server = project(source.server);
    for (const key of ['llmCandidates', 'embeddingCandidates', 'mediaCandidates']) {
      if (Array.isArray(source[key])) safe[key] = source[key].map(candidate => {
        const data = record(candidate) ?? {};
        return Object.fromEntries(['id', 'name', 'role', 'voice', 'quality', 'useForEdits','contextTokens','temperature','reasoning','reasoningReserve','dimensions','indexDimensions','embeddingConcurrency','maxInputTokens','matryoshka','revision','documentPrefix','queryPrefix','durationSeconds'].filter(field => Object.hasOwn(data, field)).map(field => [field, data[field]]));
      });
    }
    return safe;
  };
  return Array.isArray(value) ? value.map(project) : project(value);
}

function endpointLabel(raw: string): string|undefined {
  try { const url = new URL(raw); return ['http:','https:'].includes(url.protocol) ? url.origin : undefined; }
  catch { return undefined; }
}

function safeMcp(value: unknown):unknown {
  if(Array.isArray(value)) return value.map(safeMcp);
  const row=record(value);
  if(!row)return null;
  return { id:row.id,revision:row.revision,name:row.name, endpoint:typeof row.url==='string'?endpointLabel(row.url):undefined,
    enabled:row.enabled,hasToken:Boolean(row.hasToken),selected:row.selected,
    tools:Array.isArray(row.tools)?row.tools.map(item=>({name:record(item)?.name,description:record(item)?.description})):[] };
}

function safeDrive(value: unknown): unknown {
  const project = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(project);
    const source = record(item);
    if (!source) return item;
    const fields = ['id', 'name', 'email', 'accountId', 'mountId', 'folderId', 'fileId', 'kind', 'size', 'modifiedAt', 'pdfCount', 'parentId', 'parentName', 'favorite', 'tags', 'clipCount', 'accounts', 'mounts', 'entries', 'details', 'nextPageToken', 'catalogChanged','folders','children','rootFolderId'];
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

type BulkBook = Book & { toFolder?: string };
const DRIVE_READ_ONLY = 'Google Drive 파일은 읽기 전용이라 이름 변경, 이동, 삭제를 할 수 없습니다.';
/** A Drive file named like a library book must not reach the library routes. */
function libraryFile(book: Book) {
  if (book.driveFileId) throw new ActionFailure(DRIVE_READ_ONLY);
  return book;
}
const BULK_EVENTS = ['folders-changed', 'tags-changed', 'book-tags-changed', 'favorites-changed'];

function bulkBooks(args: JsonRecord): BulkBook[] {
  const books = (args.books as JsonRecord[]).map(item => ({ ...targetBook(item), ...(typeof item.toFolder === 'string' && { toFolder: item.toFolder }) }));
  const seen = new Set<string>();
  for (const book of books) {
    if (seen.has(bookName(book))) throw new ActionFailure(`The book ${bookName(book)} is listed twice.`);
    seen.add(bookName(book));
    if (args.operation === 'move' && !(book.toFolder ?? args.toFolder)) throw new ActionFailure(`No destination folder for ${bookName(book)}.`);
  }
  if ((args.operation === 'add_tag' || args.operation === 'remove_tag') && typeof args.tag !== 'string') throw new ActionFailure('A tag name is required.');
  return books;
}

/** Books that are not in their folder now. A listing that cannot be read leaves the decision to the write. */
async function missingBooks(books: Book[], signal: AbortSignal): Promise<Set<string>> {
  const missing = new Set<string>();
  const folders = new Map<string, Book[]>();
  for (const book of books) if (!book.driveFileId) folders.set(book.folder, [...folders.get(book.folder) ?? [], book]);
  for (const [folder, members] of folders) {
    let files: unknown;
    try { files = (await request(`/api/folders/${encode(folder)}/files`, signal)).data; }
    catch (error) {
      if (!(error instanceof ApiFailure) || error.status !== 404) continue;
      files = [];
    }
    if (!Array.isArray(files)) continue;
    const names = new Set(files.map(file => record(file)?.name));
    for (const book of members) if (!names.has(book.filename)) missing.add(bookName(book));
  }
  return missing;
}

async function bulkChange(args: JsonRecord, signal: AbortSignal): Promise<ApiResult> {
  const books = bulkBooks(args);
  const missing = await missingBooks(books, signal);
  const succeeded: string[] = [], failed: { book: string; reason: string }[] = [], undo: JsonRecord[] = [];
  let unknown = false;
  for (const book of books) {
    signal.throwIfAborted();
    const name = bookName(book);
    if (missing.has(name)) { failed.push({ book: name, reason: '책을 찾지 못했습니다.' }); continue; }
    if (book.driveFileId && (args.operation === 'move' || args.operation === 'delete')) { failed.push({ book: name, reason: DRIVE_READ_ONLY }); continue; }
    try {
      const destination = book.toFolder ?? String(args.toFolder ?? '');
      switch (args.operation) {
        case 'add_tag': await request(tagBookPath(book), signal, 'POST', { tag: args.tag, driveFileId: book.driveFileId }); break;
        case 'remove_tag': await request(`${tagBookPath(book)}/${encode(args.tag)}` + query({ driveFileId: book.driveFileId }), signal, 'DELETE'); break;
        case 'favorite': case 'unfavorite': await request(bookPath('/api/favorites', book), signal, args.operation === 'favorite' ? 'PUT' : 'DELETE'); break;
        case 'move':
          await request('/api/folders/move', signal, 'POST', { fromFolder: book.folder, toFolder: destination, filename: book.filename, driveFileId: book.driveFileId });
          undo.push({ folder: destination, filename: book.filename, toFolder: book.folder });
          break;
        case 'delete': await request(filePath(book), signal, 'DELETE', book.driveFileId ? { driveFileId: book.driveFileId } : undefined, await revisionFor(book, signal)); break;
      }
      succeeded.push(name);
    } catch (error) {
      signal.throwIfAborted();
      // A refusal from the server is a known failure; a lost response leaves this one unverified.
      const known = error instanceof ApiFailure && error.status < 500 || error instanceof ActionFailure && !error.uncertain;
      if (!known) unknown = true;
      failed.push({ book: name, reason: known ? (error as Error).message : '결과를 확인하지 못했습니다.' });
    }
    notify(...BULK_EVENTS);
  }
  const data = { operation: args.operation, requested: books.length, succeeded: succeeded.length, failed: failed.length,
    failures: failed, ...(undo.length && { undo: { operation: 'move', books: undo } }) };
  const message = `${books.length}권 중 ${succeeded.length}권 성공, ${failed.length}권 실패` +
    (failed.length ? `: ${failed.map(item => `${item.book} (${item.reason})`).join(', ').slice(0, 3000)}` : '');
  return { status: 200, data, message, receiptStatus: unknown ? 'unknown' : failed.length ? 'failed' : 'done' };
}

/** Every hit of a library search gets the reader link of its page. */
function linkedHits(value: unknown, fallback?: Book): unknown {
  if (Array.isArray(value)) return value.map(item => linkedHits(item, fallback));
  const source = record(value);
  if (!source) return value;
  const copy = Object.fromEntries(Object.entries(source).map(([key, item]) => [key, Array.isArray(item) ? linkedHits(item, fallback) : item]));
  const folder = source.folder ?? fallback?.folder, filename = source.filename ?? fallback?.filename;
  if (typeof folder === 'string' && typeof filename === 'string' && Number.isInteger(source.page) && Number(source.page) > 0) {
    copy.link = bookPageLink({ folder, filename }, Number(source.page));
  }
  return copy;
}

async function runAction(command: LibrarianCommand, host: Host, signal: AbortSignal): Promise<ApiResult> {
  const a = command.args;
  const get = (path: string) => request(path, signal);
  const send = (path: string, method: string, body?: unknown, revision?: string) => request(path, signal, method, body, revision);
  const book = () => targetBook(a);
  const path = (prefix: string) => bookPath(prefix, book());
  const bookQuery = (extra: JsonRecord = {}) => query({ ...book(), ...extra });
  const drivePath = () => `/api/drive/mounts/${encode(a.mountId)}/books/${encode(a.fileId)}`;
  const driveCommentQuery = (extra: JsonRecord = {}) => query({ folder:a.mountId,filename:a.filename,driveFileId:a.fileId,...extra });
  const page = () => targetPage(a);
  const ocrPage = () => ({ folder: book().folder, filename: book().filename, pageIndex: page() - 1 });
  const revision = () => revisionFor(book(), signal);
  const mutation = async (result: Promise<ApiResult>, events: string[]) => {
    const value = await result;
    notify(...events);
    return value;
  };
  const clipMutation = (result: Promise<ApiResult>) => mutation(result, ['bookmarks-changed']);
  const events = ['folders-changed', 'tags-changed', 'favorites-changed'];
  const tagPath = () => tagBookPath(book());
  const tagFolderPath = `/api/tag-folders`;
  const tagFolderTag = (folder: unknown, tag: unknown) => `${tagFolderPath}/${encode(folder)}/tags/${encode(tag)}`;
  const tagFolderEvents = ['tags-changed', 'tag-folders-changed'];
  if (command.action === 'library.open_book') {
    const { folder, filename, page } = a;
    if (typeof folder !== 'string' || typeof filename !== 'string' || !filename) throw new ActionFailure('Give the exact folder and filename.');
    // The reader opens in a new tab, which the browser blocks once the user's click has gone stale.
    const data = await host.execute(command.action, a).catch(() => undefined);
    if (data !== undefined && data !== false) return { data, status: 200 };
    // A blocked tab is the usual case after a slow answer, so it hands over a link instead of failing the turn.
    return { status: 200, data: { opened: false, message: 'The browser did not open a new tab. Give the user this link to click.',
      link: `[${filename}](${bookPageLink({ folder, filename }, typeof page === 'number' ? page : undefined)})` } };
  }
  if (['library.navigate','library.preferences','library.upload_pdf','cover.upload','settings.media','settings.account_open','drive.connect','drive.cancel_connect','drive.connection_state','drive.open_book'].includes(command.action)) {
    const data = await host.execute(command.action, a);
    if (data === false || record(data)?.ok === false || record(data)?.status === 'failed') throw new ActionFailure('현재 화면에서 작업을 끝내지 못했습니다. 대상과 화면 상태를 확인해 주세요.');
    if (data === undefined) throw new ActionFailure('The library screen does not support this action.');
    if (command.action === 'drive.connection_state') return { data, status: 200, receiptStatus: 'done' };
    if (command.action === 'drive.connect' && record(data)?.status === 'done') return { data, status: 200, receiptStatus: 'done' };
    return {data,status:200,...(record(data)?.status==='pending'&&{receiptStatus:'pending' as const})};
  }

  switch (command.action) {
    case 'library.bulk_change': return bulkChange(a, signal);
    case 'tag_folders.move_tag': {
      const folders = (await get(tagFolderPath)).data;
      const find = (name: unknown) => Array.isArray(folders) ? record(folders.find(row => record(row)?.name === name)) : undefined;
      const from = find(a.from), to = find(a.to);
      if (!from || !to || a.from === a.to) throw new ActionFailure('Both tag folders must exist and differ.');
      if (!(from.tags as unknown[]).includes(a.tag)) throw new ActionFailure(`The tag is not in the folder ${String(a.from)}.`);
      // Add first: if the removal fails the tag is still in a folder, and the partial state is reported.
      await send(tagFolderTag(a.to, a.tag), 'PUT');
      try { await send(tagFolderTag(a.from, a.tag), 'DELETE'); }
      catch (error) {
        notify(...tagFolderEvents);
        signal.throwIfAborted();
        return { status: 200, data: { tag: a.tag, addedTo: a.to, stillIn: a.from }, receiptStatus: 'failed', message: `${String(a.to)}에는 넣었지만 ${String(a.from)}에서 빼지 못했습니다.` };
      }
      notify(...tagFolderEvents);
      return { status: 200, data: { tag: a.tag, from: a.from, to: a.to } };
    }
    case 'tag_folders.order': return mutation(send(`${tagFolderPath}/${encode(a.name)}/tags`, 'PUT', { tags: a.tags }), tagFolderEvents);
    case 'library.list_folders': return get('/api/folders');
    case 'library.list_books': return get(`/api/folders/${encode(a.folder)}/files`);
    case 'library.recent': return get('/api/folders/recent-books');
    case 'library.refresh': return mutation(send('/api/folders/refresh', 'POST'), ['library-refreshed']);
    case 'library.create_folder': return mutation(send('/api/folders', 'POST', { name: a.name, parent: a.parent }), events);
    case 'library.rename_folder': return mutation(send(`/api/folders/${encode(a.folder)}`, 'PATCH', { newName: a.newName }), events);
    case 'library.folder_color': return mutation(send(`/api/folders/${encode(a.folder)}/color`, 'PATCH', { color: a.color }), events);
    case 'library.delete_folder': return mutation(send(`/api/folders/${encode(a.folder)}`, 'DELETE'), events);
    case 'library.rename_book': return mutation(send('/api/folders/files/rename', 'PATCH', { ...libraryFile(book()), newName: a.newName }), [...events, 'book-renamed']);
    case 'library.move_book': return mutation(send('/api/folders/move', 'POST', { fromFolder: libraryFile(book()).folder, toFolder: a.toFolder, filename: book().filename }), events);
    case 'library.delete_book': return mutation(send(filePath(libraryFile(book())), 'DELETE', undefined, await revision()), events);
    case 'library.search': return get('/api/search/books' + query({ q: a.query }));
    case 'library.find_content': return get(`/api/search/content/${encode(a.scope)}` + query({ q: a.query })).then(result => ({ ...result, data: linkedHits(result.data) }));
    case 'library.book_content': {
      const result = await get(`/api/search/book-content/${encode(a.scope)}` + bookQuery({ q: a.query }));
      const data = record(linkedHits(result.data, book()));
      if (a.scope !== 'page-ocr' || !Array.isArray(data?.hits) || data.hits.length) return { ...result, data: data ?? result.data };
      // No match and no saved page text look the same to the reader of this receipt unless the count is in it.
      const saved = record((await get('/api/ocr/scan/pages' + bookQuery())).data)?.pages;
      return { ...result, data: { ...data, ...(Array.isArray(saved) && { savedTextPages: saved.length }) } };
    }
    case 'library.favorite_books': return get('/api/favorites/books');
    case 'library.favorite_set': return mutation(send(path('/api/favorites'), a.enabled ? 'PUT' : 'DELETE'), ['favorites-changed']);
    case 'bookstore.read': return get('/api/bookstore-links'+bookQuery());
    case 'bookstore.find': {
      const result=await send('/api/bookstore-links'+bookQuery(),'POST');
      return { ...result,receiptStatus:record(result.data)?.polling?'pending':'done' };
    }
    case 'bookstore.edit': return send('/api/bookstore-links'+bookQuery(),'PATCH',{yes24:a.yes24,kyobo:a.kyobo});
    case 'cover.list': return get('/api/covers');
    case 'cover.find': return get('/api/covers/candidates' + query({ q: a.query, source: a.source }));
    case 'cover.apply': return mutation(send('/api/covers', 'PUT', { ...book(), title: a.title ?? '', imageUrl: a.imageUrl, source: a.source, pageUrl: a.pageUrl }), ['covers-changed']);
    case 'cover.restore': return mutation(send('/api/covers' + bookQuery(), 'DELETE'), ['covers-changed']);
    // The viewer keeps and restores its place in viewer-state, not in /api/progress.
    case 'library.reading_progress': return get(path('/api/viewer-state'));
    case 'library.set_reading_progress': {
      const saved = record((await get(path('/api/viewer-state'))).data);
      return send(path('/api/viewer-state'), 'PUT', { scale: 1, fitMode: 'none', viewMode: 'single', inverted: false, uiHidden: false,
        ...saved, page: page(), scrollTop: 0 }, await revisionFor(book(), signal));
    }
    case 'tags.list': return get('/api/drive/library-tags/summary');
    case 'tags.index': return get('/api/drive/library-tags/index');
    case 'tags.untagged_count': return get('/api/tags/untagged-count');
    case 'tags.folder': return get(`/api/tags/folder/${encode(a.folder)}`);
    case 'tags.books': return get(`/api/drive/library-tags/${encode(a.tag)}/books`);
    case 'tags.untagged': return get('/api/tags/untagged-books');
    case 'tags.book': return get(tagPath() + query({ driveFileId: book().driveFileId }));
    case 'tags.add': return mutation(send(tagPath(), 'POST', { tag: a.tag, driveFileId: book().driveFileId }), ['tags-changed', 'book-tags-changed']);
    case 'tags.remove': return mutation(send(`${tagPath()}/${encode(a.tag)}` + query({ driveFileId: book().driveFileId }), 'DELETE'), ['tags-changed', 'book-tags-changed']);
    case 'tags.delete': return mutation(send(`/api/tags/${encode(a.tag)}`, 'DELETE'), ['tags-changed', 'book-tags-changed']);
    case 'tags.delete_all': return mutation(send('/api/tags','DELETE'),['tags-changed', 'book-tags-changed']);
    case 'tags.color': return mutation(send(`/api/tags/${encode(a.tag)}/color`, 'PATCH', { color: a.color }), ['tags-changed']);
    case 'tags.details': return mutation(send(`/api/tags/${encode(a.id)}/details`,'PATCH',{ previousName:a.previousName,name:a.name,color:a.color,icon:a.icon }),['tags-changed', 'book-tags-changed']);
    case 'tags.auto': return mutation(send(`${tagPath()}/auto`, 'POST', { driveFileId: book().driveFileId }), ['tags-changed', 'book-tags-changed']);
    case 'tags.auto_folder': {
      const folder=`/api/folders/${encode(a.folder)}/files`;
      const files=(await get(folder)).data;
      if(!Array.isArray(files)) throw new ActionFailure('The folder listing could not be read.');
      const books=files.map(file=>({filename:record(file)?.name,driveFileId:record(file)?.driveFileId}));
      if(books.some(item=>typeof item.filename!=='string'))throw new ActionFailure('The folder contains invalid file identities.');
      const results:unknown[]=[];
      let failed=0;
      for(let offset=0;offset<books.length;offset+=500) {
        const result=await send(`/api/tags/folder/${encode(a.folder)}/auto`,'POST',{books:books.slice(offset,offset+500)});
        failed+=Number(record(result.data)?.failed??0);
        results.push(result.data);
        notify('tags-changed', 'book-tags-changed');
      }
      return {status:200,data:{total:books.length,failed,results},receiptStatus:failed?'failed':'done',message:failed?`${failed} books could not be automatically tagged.`:undefined};
    }
    case 'tag_folders.list': return get(tagFolderPath);
    case 'tag_folders.create': return mutation(send(tagFolderPath, 'POST', { name: a.name }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.edit': return mutation(send(`${tagFolderPath}/${encode(a.id)}/details`, 'PATCH', { name: a.name, color: a.color }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.move': return mutation(send(`${tagFolderPath}/${encode(a.id)}/move`, 'POST', { direction: a.direction, neighborId: a.neighborId }), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.remove': return mutation(send(`${tagFolderPath}/${encode(a.name)}`, 'DELETE'), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.add_tag': return mutation(send(`${tagFolderPath}/${encode(a.name)}/tags/${encode(a.tag)}`, 'PUT'), ['tags-changed', 'tag-folders-changed']);
    case 'tag_folders.remove_tag': return mutation(send(`${tagFolderPath}/${encode(a.name)}/tags/${encode(a.tag)}`, 'DELETE'), ['tags-changed', 'tag-folders-changed']);
    case 'ocr.read': {
      const result = await get('/api/ocr/page' + query(ocrPage()));
      return result.status === 204 ? { status: 200, data: { status: 'missing', page: page(), text: null } } : result;
    }
    case 'ocr.read_pages': {
      const target = book(), from = Number(a.from), last = Number(a.to);
      if (!(from >= 1 && last >= from)) throw new ActionFailure('A valid page range is required.');
      const to = Math.min(last, from + READ_PAGES_LIMIT - 1);
      const numbers = Array.from({ length: to - from + 1 }, (_, index) => from + index);
      const pages: { page: number; text: string; link: string }[] = [], missing: number[] = [];
      let size = 0, end = to;
      for (let index = 0; index < numbers.length && size < READ_PAGES_CHARS; index += 4) {
        const batch = await Promise.all(numbers.slice(index, index + 4).map(async number => ({ number, result:
          await get('/api/ocr/page' + query({ folder: target.folder, filename: target.filename, pageIndex: number - 1 })) })));
        for (const { number, result } of batch) {
          const value = record(result.data)?.text;
          if (result.status !== 204 && typeof value === 'string' && value.trim()) { pages.push({ page: number, text: value, link: bookPageLink(target, number) }); size += value.length; }
          else missing.push(number);
          end = number;
        }
      }
      return { status: 200, data: { from, to: end, ...(end < last && { nextFrom: end + 1 }), missing, pages } };
    }
    case 'ocr.status': return get('/api/ocr/scan' + bookQuery());
    case 'ocr.coverage': {
      const result = await get('/api/ocr/scan/pages' + bookQuery());
      return { ...result, data: { ...record(result.data), pageIndicesStartAt: 0 } };
    }
    case 'ocr.scan_document': return send('/api/ocr/scan', 'POST', { ...book(), startPage: a.startPage }, await revision());
    case 'ocr.cancel_scan': {
      const result=await send('/api/ocr/scan/cancel','POST',{...book(),id:a.id},await revision());
      return cancellationResult(result, a.id, 'ocr');
    }
    case 'outline.stored': return get(path('/api/outlines')).then(result => {
      const entries = record(result.data)?.entries;
      if (!Array.isArray(entries)) throw new ActionFailure('Invalid stored outline response.');
      return { ...result, data: { status: entries.length ? 'stored' : 'deleted', entries } };
    }).catch(error => {
      if (error instanceof ApiFailure && error.status === 404) return { status: 200, data: { status: 'missing', entries: null } };
      throw error;
    });
    case 'comments.create': return mutation(send('/api/library-comments' + query({ id: command.id }), 'POST', {
      body: a.body, referenceBook: a.referenceBook, referencePages: a.referencePages,
    }), ['library-comments-changed']);
    case 'comments.list': return get('/api/book-comments' + bookQuery({ id: a.id, page: a.listPage, referencePage: a.referencePage }));
    case 'clips.list': return get(path('/api/bookmarks'));
    case 'clips.all': return get('/api/bookmarks');
    case 'clips.edit': {
      const { id, ...patch } = a;
      return clipMutation(send(`/api/bookmarks/${encode(id)}`, 'PATCH', patch));
    }
    case 'clips.delete': return clipMutation(send(`/api/bookmarks/${encode(a.id)}`, 'DELETE'));
    case 'clips.retry_ocr': return clipMutation(send(`/api/bookmarks/${encode(a.id)}/ocr`, 'POST'));
    case 'calendar.month': return get('/api/calendar/month' + query({ first: a.first, zone: a.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }));
    case 'calendar.books': return get('/api/calendar/books' + query({ q: a.query }));
    case 'calendar.count': {
      const target=targetBook(a);
      return send('/api/calendar/count','POST',{folder:target.folder,filename:target.filename,source:a.source??'',mountId:a.mountId});
    }
    case 'calendar.plan': {
      const target=targetBook(a);
      return send('/api/calendar/plans','POST',{id:a.id,book:{folder:target.folder,filename:target.filename,source:a.source??'',mountId:a.mountId},start:a.start,weekdays:a.weekdays,daily:a.daily,total:a.total});
    }
    case 'calendar.delete_plan': return send(`/api/calendar/plans/${encode(a.id)}`, 'DELETE');
    case 'sharing.recipients': return get('/api/book-sharing/recipients');
    case 'sharing.inbox': return get('/api/book-sharing/library');
    case 'sharing.grants': return get('/api/book-sharing/outgoing' + bookQuery());
    case 'sharing.send_book': return send('/api/book-sharing', 'POST', { kind: 'book', folder: book().folder, filename: book().filename, recipient: a.recipient });
    case 'sharing.send_tag': return send('/api/book-sharing', 'POST', { kind: 'tag', tag: a.tag, recipient: a.recipient });
    case 'sharing.revoke': return send(`/api/book-sharing/grants/${encode(a.id)}`, 'DELETE');
    case 'sharing.dismiss': return send(`/api/book-sharing/incoming/${encode(a.id)}`, 'DELETE');
    case 'sharing.book': return get(`/api/book-sharing/books/${encode(a.id)}`);
    case 'sharing.progress': return get(`/api/book-sharing/books/${encode(a.id)}/progress`+query({version:a.version}));
    case 'sharing.set_progress': return send(`/api/book-sharing/books/${encode(a.id)}/progress`+query({version:a.version}),'PUT',{page:a.page});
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
    case 'drive.cover_status': return get(drivePath()+'/cover-override');
    case 'drive.cover_apply': return mutation(send(drivePath()+'/cover-override','PUT',{folder:`drive:${a.mountId}`,filename:a.fileId,imageUrl:a.imageUrl,source:a.source,title:a.title??'',pageUrl:a.pageUrl}),['covers-changed']);
    case 'drive.cover_upload': {
      const image=await readerImage(host,a.attachment);
      return mutation(upload(drivePath()+'/cover-override/image'+query({folder:`drive:${a.mountId}`,filename:a.fileId,source:'upload',title:a.title??''}),signal,'PUT',new Blob([image.file],{type:'application/octet-stream'})),['covers-changed']);
    }
    case 'drive.cover_restore': return mutation(send(drivePath()+'/cover-override'+query({folder:`drive:${a.mountId}`,filename:a.fileId}),'DELETE'),['covers-changed']);
    case 'drive.clips': return get(drivePath()+'/clips');
    case 'drive.clip_edit': return clipMutation(send(drivePath()+`/clips/${encode(a.id)}`,'PATCH',{comment:a.comment,borderColor:a.borderColor,fillColor:a.fillColor,fillOpacity:a.fillOpacity}));
    case 'drive.clip_delete': return clipMutation(send(drivePath()+`/clips/${encode(a.id)}`,'DELETE'));
    case 'drive.comments': return get('/api/drive/book-comments'+driveCommentQuery({id:a.id,page:a.listPage,referencePage:a.referencePage}));
    case 'settings.model_list': {
      const result = await get('/api/settings/ai-servers');
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.model_defaults': {
      const result = await get('/api/settings/ai-models/defaults');
      return { ...result, data: namedDefaults(safeSettings(result.data), (await get('/api/settings/ai-servers')).data) };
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
      const models=record(a.models);
      const mapped=models?{...models,vision:models.ocr,ocr:undefined}:undefined;
      const result = await send('/api/settings/ai-servers', 'POST', { ...a, models:mapped,url: safeServerUrl(a.url) });
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.server_edit': {
      const { id, ...patch } = a;
      const models=record(patch.models);
      const mapped=models?{...models,vision:models.ocr,ocr:undefined}:undefined;
      const result = await send(`/api/settings/ai-servers/${encode(id)}`, 'PATCH', {...patch,models:mapped});
      return { ...result, data: safeSettings(result.data) };
    }
    case 'settings.server_delete': return send(`/api/settings/ai-servers/${encode(a.id)}`, 'DELETE');
    case 'settings.embedding_tables': return get('/api/settings/ai-models/embedding-tables');
    case 'settings.model_candidate_save':
    case 'settings.model_candidate_delete': {
      const servers=(await get('/api/settings/ai-servers')).data;
      const current=Array.isArray(servers)?record(servers.find(row=>record(row)?.id===a.serverId)):undefined;
      if(!current||current.connectionVersion!==a.expectedVersion)throw new ActionFailure('The AI server changed. Read its current candidate list and revision first.');
      const deleting=command.action==='settings.model_candidate_delete';
      const candidate=record(a.candidate);
      const selectedRole=deleting?a.role:candidate?.role;
      const field=selectedRole==='llm'?'llmCandidates':selectedRole==='embedding'?'embeddingCandidates':'mediaCandidates';
      const rows=current[field];
      if(!Array.isArray(rows)||(!deleting&&!candidate))throw new ActionFailure('The current candidate list is unavailable.');
      const candidateId=deleting?a.id:candidate?.id;
      const matches=(row:unknown)=>record(row)?.id===candidateId&&(field!=='mediaCandidates'||record(row)?.role===selectedRole);
      if(candidateId!==undefined&&!rows.some(matches))throw new ActionFailure('The selected candidate no longer exists.');
      const submitted=field==='mediaCandidates'?candidate:candidate&&Object.fromEntries(Object.entries(candidate).filter(([key])=>key!=='role'));
      const next=rows.flatMap(row=>candidateId!==undefined&&matches(row)?deleting?[]:[submitted]:[!deleting&&candidate?.useForEdits&&record(row)?.useForEdits?{...record(row),useForEdits:false}:row]);
      if(!deleting&&candidateId===undefined)next.push(submitted);
      const result=await send(`/api/settings/ai-servers/${encode(a.serverId)}`,'PATCH',{expectedVersion:a.expectedVersion,[field]:next});
      return {...result,data:safeSettings(result.data)};
    }
    case 'settings.mcp_list': {
      const result=await get('/api/settings/mcp');return {...result,data:safeMcp(result.data)};
    }
    case 'settings.mcp_create': {
      const result=await send('/api/settings/mcp','POST',{name:a.name,url:safeServerUrl(a.url)});return {...result,data:safeMcp(result.data)};
    }
    case 'settings.mcp_refresh':
    case 'settings.mcp_edit': {
      const services=(await get('/api/settings/mcp')).data;
      const previous=Array.isArray(services)?record(services.find(row=>record(row)?.id===a.id)):undefined;
      if(!previous||previous.revision!==a.revision||typeof previous.url!=='string')throw new ActionFailure('This MCP service changed. Read its current revision first.');
      const url=a.url===undefined?previous.url:safeServerUrl(a.url);
      if(previous.hasToken&&url!==previous.url)throw new ActionFailure('Change the endpoint and its credential together in the native MCP settings.');
      const result=await send(`/api/settings/mcp/${encode(a.id)}`,'PUT',{name:a.name??previous.name,url,revision:a.revision});
      return {...result,data:safeMcp(result.data)};
    }
    case 'settings.mcp_select': {
      const result=await send(`/api/settings/mcp/${encode(a.id)}`,'PATCH',{revision:a.revision,enabled:a.enabled,selected:a.selected});return {...result,data:safeMcp(result.data)};
    }
    case 'settings.mcp_delete': return send(`/api/settings/mcp/${encode(a.id)}`,'DELETE',{revision:a.revision});
    case 'settings.gestures': return get('/api/settings/gestures');
    case 'settings.gestures_save': {
      const result=await send('/api/settings/gestures','PUT',{rules:a.rules});
      await host.execute('host.gesture_refresh',{}).catch(()=>undefined);
      return result;
    }
    case 'study.jobs': return get('/api/study-comics/jobs' + query({ ids: Array.isArray(a.ids) ? a.ids.join(',') : undefined, active: a.active ? '1' : undefined }));
    case 'study.cancel_job': {
      const result=await send(`/api/study-comics/jobs/${encode(a.id)}`,'DELETE');
      return cancellationResult(result, a.id, 'study');
    }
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
    case 'study.education_reference_add':
    case 'study.education_reference_remove': {
      const target=`/api/study-education/library/sets/${encode(a.id)}`;
      const previous=record((await get(target)).data);
      const set=record(previous?.set);
      const settings=record(set?.settings);
      if(!set||previous?.revision!==a.revision||!Array.isArray(settings?.characters)||!Array.isArray(set.references)||!settings.characters.some(item=>record(item)?.id===a.characterId))throw new ActionFailure('The selected set or character changed. Read the current education set.');
      const references=[...set.references];
      if(command.action==='study.education_reference_add'){
        const image=await readerImage(host,a.attachment);
        if(image.file.size>5*1024*1024)throw new ActionFailure('An education reference image exceeds 5 MB.');
        const response=await upload('/api/study-education/library/reference',signal,'POST',image.file);
        const saved=record(response.data)?.image;
        if(typeof saved!=='string')throw new ActionFailure('The server did not return a validated reference photo.');
        references.push({profileId:a.characterId,image:saved});
      }else{
        const positions=references.map((item,index)=>record(item)?.profileId===a.characterId?index:null).filter((index):index is number=>index!==null);
        if(positions[Number(a.index)]===undefined)throw new ActionFailure('The requested character image does not exist.');
        references.splice(positions[Number(a.index)],1);
      }
      const result=await send(target,'PUT',{...set,references,revision:a.revision});
      return {...result,data:educationView(result.data)};
    }
    case 'study.comicai_settings': {
      const result=await get('/api/study-education/comicai');const raw=record(result.data)?.url;
      return {...result,data:{configured:Boolean(raw),endpoint:typeof raw==='string'?endpointLabel(raw):undefined}};
    }
    case 'study.comicai_set_url': {
      const url=a.url===''?'':safeServerUrl(a.url);
      const result=await send('/api/study-education/comicai','PUT',{url});
      return {...result,data:{configured:Boolean(url),endpoint:url?endpointLabel(url):undefined}};
    }
    case 'study.episode_create': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes`, 'POST', a.episode);
    case 'study.episode_edit': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes/${encode(a.episodeId)}`, 'PUT', a.episode);
    case 'study.episode_delete': return send(`/api/study-education/library/sets/${encode(a.id)}/episodes/${encode(a.episodeId)}`, 'DELETE');
    case 'study.education_delete': return send(`/api/study-education/library/sets/${encode(a.id)}`, 'DELETE');
    case 'study.education_generation': return get(`/api/study-education/library/sets/${encode(a.id)}/generation`);
    case 'study.education_generate': return send(`/api/study-education/library/sets/${encode(a.id)}/generate`, 'POST', { language: a.language, count: a.count, key: command.id });
    case 'study.education_cancel': {
      const result=await send(`/api/study-education/library/sets/${encode(a.id)}/generation/cancel`,'POST',{id:a.jobId});
      return cancellationResult(result, a.jobId, 'education');
    }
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
    case 'study.batch_control': {
      const result=await send('/api/study-comics/batch','POST',{action:a.action,id:a.id});
      const batch = record(record(result.data)?.batch);
      if (!batch || batch.id !== a.id) return { ...result, receiptStatus: 'unknown', message: '응답의 일괄 작업 번호를 확인해 주세요.' };
      const reached = a.action === 'pause' ? batch.status === 'paused' : a.action === 'resume' && batch.status === 'running';
      return { ...result, receiptStatus: reached ? 'done' : 'pending' };
    }
    case 'study.batch_retry_section': return send('/api/study-comics/batch', 'POST', { ...a, action: 'retrySection', refreshSource: a.refreshSource || undefined });
    case 'study.batch_retry_preparation': return send('/api/study-comics/batch', 'POST', { ...a, action: 'retryPreparation' });
    default: throw new ActionFailure('This action has no browser implementation.');
  }
}

const confirmationActions = new Set([
  'library.delete_folder', 'library.delete_book', 'library.bulk_change', 'tags.delete', 'tags.delete_all', 'tags.auto_folder',
  'tag_folders.remove', 'calendar.delete_plan', 'sharing.send_book', 'sharing.send_tag', 'sharing.revoke', 'sharing.dismiss', 'drive.remove_mount',
  'drive.remove_account', 'drive.clip_delete', 'clips.delete', 'study.education_delete', 'study.episode_delete', 'study.education_reference_remove',
  'study.batch_start', 'settings.server_delete', 'settings.model_candidate_delete', 'settings.mcp_delete', 'settings.mcp_create',
]);
export const needsApproval = (command: LibrarianCommand) => confirmationActions.has(command.action) ||
  command.action === 'settings.mcp_select' && command.args.enabled === true;

const BULK_TITLES: Record<string, (args: JsonRecord) => string> = {
  add_tag: args => `태그 '${String(args.tag)}' 붙이기`, remove_tag: args => `태그 '${String(args.tag)}' 떼기`,
  move: args => args.toFolder ? `'${String(args.toFolder)}' 폴더로 이동` : '다른 폴더로 이동',
  delete: () => '삭제', favorite: () => '즐겨찾기 추가', unfavorite: () => '즐겨찾기 해제',
};
const ARG_LABELS: Record<string, string> = {
  folder: '폴더', filename: '파일', name: '이름', tag: '태그', from: '이전', to: '이후', newName: '새 이름',
  id: 'ID', episodeId: '에피소드 ID', mountId: '드라이브 ID', serverId: '서버 ID', role: '역할', characterId: '캐릭터 ID',
};
const DELETED_FILES_NOTE = '삭제한 파일은 되돌릴 수 없습니다.';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** What a person recognizes a reading plan by; its id means nothing to them. */
async function planLines(id: string, first: string, signal: AbortSignal): Promise<string[]> {
  const month = record((await request('/api/calendar/month' + query({ first, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }), signal)).data);
  const plan = record((Array.isArray(month?.plans) ? month.plans : []).find(row => String(record(row)?.id) === id));
  if (!plan) throw new ActionFailure('That reading plan is not in the given month. Read calendar.month and use its plan id and month.');
  const book = record(plan.book);
  const days = (Array.isArray(plan.weekdays) ? plan.weekdays : []).map(day => WEEKDAYS[Number(day)]).join('·');
  return [`책: ${String(book?.folder)}/${String(book?.filename)}`, `시작: ${String(plan.start)}`, `요일: ${days}`,
    `분량: 하루 ${String(plan.daily)}쪽, 전체 ${String(plan.total)}쪽`];
}

/** The card shown before a change runs, or null when the action needs no approval. */
export async function approvalFor(command: LibrarianCommand, signal: AbortSignal): Promise<Approval | null> {
  if (!needsApproval(command)) return null;
  const spec = actionFor(command.action);
  // Invalid arguments are refused by the executor before anything is asked.
  if (!spec || !validateActionArgs(spec, command.args)) return null;
  const args = command.args;
  if (command.action === 'library.bulk_change') {
    const books = bulkBooks(args);
    const missing = await missingBooks(books, signal);
    return {
      title: `${books.length}권 · ${BULK_TITLES[String(args.operation)](args)}`,
      items: books.map(book => `${bookName(book)}${args.operation === 'move' && book.toFolder ? ` → ${book.toFolder}` : ''}${missing.has(bookName(book)) ? ' (찾을 수 없음)' : ''}`),
      ...(args.operation === 'delete' && { note: DELETED_FILES_NOTE }),
    };
  }
  if (command.action === 'calendar.delete_plan') {
    return { title: spec.label, items: await planLines(String(args.id), String(args.first), signal) };
  }
  const items = Object.entries(ARG_LABELS).filter(([key]) => typeof args[key] === 'string' || typeof args[key] === 'number').map(([key, label]) => `${label}: ${String(args[key])}`);
  if (typeof args.url === 'string') items.push(`주소: ${endpointLabel(args.url) ?? '?'}`);
  if (command.action === 'sharing.send_book' || command.action === 'sharing.send_tag') {
    const accounts = record((await request('/api/book-sharing/recipients', signal)).data)?.accounts;
    const selected = Array.isArray(accounts) ? accounts.find(account => record(account)?.id === args.recipient) : undefined;
    const email = record(selected)?.email;
    if (typeof email !== 'string') throw new ActionFailure('The selected sharing recipient is no longer available.');
    items.push(`받는 사람: ${email}`);
  }
  const deletesFiles = command.action === 'library.delete_book' || command.action === 'library.delete_folder';
  return { title: spec.label, items: items.map(item => item.replace(/[\r\n\0]/g, ' ').slice(0, 500)), ...(deletesFiles && { note: DELETED_FILES_NOTE }) };
}

export async function executeBrowserAction(command: LibrarianCommand, context: LibrarianContext, host: Host, signal: AbortSignal, approved = false): Promise<LibrarianReceipt> {
  const spec = actionFor(command.action);
  const failure = (message: string): LibrarianReceipt => ({ commandId: command.id, status: 'failed', message });
  if (!spec || spec.kind !== command.kind || !validateActionArgs(spec, command.args)) return failure('The requested PDFit action or parameters are invalid.');
  if (needsApproval(command) && !approved) return { ...failure('사용자가 승인하지 않았습니다. 바뀐 것이 없습니다.'), declined: true };
  let started = false;
  try {
    signal.throwIfAborted();
    const live = await host.snapshot();
    if (live.tabId !== context.tabId || live.surface !== context.surface) return failure('The library tab changed. Ask again from the current screen.');
    started = true;
    const result = await runAction(command, host, signal);
    if (result.receiptStatus) return { commandId:command.id,status:result.receiptStatus,data:result.data,message:result.message };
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
      message: error instanceof ApiFailure || error instanceof ActionFailure ? error.message : signal.aborted ? '작업이 중단됐습니다.'
        : mayHaveChanged ? '요청이 끝나기 전에 응답이 끊겼습니다. 중복 실행을 피하려면 저장 상태를 먼저 확인해 주세요.' : '요청 결과를 받지 못했습니다. 화면 상태와 연결을 확인해 주세요.',
    };
  }
}
