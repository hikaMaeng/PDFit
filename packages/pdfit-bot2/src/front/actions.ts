import { diagramImage } from './commentDiagram.js';
import { actionFor, validateActionArgs, validateActionContext } from '../common/actions.js';
import { BOT2_PAGE_TEXT_LIMIT, type Bot2Command, type Bot2Context, type Bot2Receipt } from '../common/protocol/bot2/index.js';
import { savedPages } from '../common/savedPages.js';
import { alignOutlineRows } from './outlineAlign.js';

type Book = NonNullable<Bot2Context['book']>;
type Host = {
  snapshot(): Promise<Bot2Context> | Bot2Context;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};
type JsonRecord = Record<string, unknown>;
type ApiResult = { data: unknown; status: number; receiptStatus?: Bot2Receipt['status']; message?: string };
class ApiFailure extends Error {
  constructor(readonly status: number, message = `PDFit returned HTTP ${status}.`) { super(message); }
}
class ActionFailure extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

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

function calendarTarget(args: JsonRecord, context: Bot2Context) {
  const target = targetBook(args, context, true);
  const tracked = record(context.viewer?.readingBook);
  // Drive uses the mount ID for viewer actions but the display folder for reading history.
  const current = args.folder === undefined || (target.filename === context.book?.filename &&
    (target.folder === context.book.folder || target.folder === tracked?.folder) &&
    (!args.driveFileId || args.driveFileId === context.book.driveFileId) &&
    (args.source === undefined || args.source === (tracked?.source ?? '')));
  if (current && tracked) {
    return { folder: tracked.folder, filename: tracked.filename, source: tracked.source };
  }
  if (current && (target.driveFileId || context.viewer?.access === 'sample' || context.viewer?.access === 'free-drive')) {
    throw new ActionFailure('Wait for the viewer to load the calendar book before planning.');
  }
  if (target.driveFileId && !args.source) throw new ActionFailure('Use the source returned by calendar.books.');
  return { folder: target.folder, filename: target.filename, source: args.source ?? '', mountId: args.mountId };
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

async function upload(path: string, signal: AbortSignal, method: 'POST'|'PUT', body: FormData | Blob, revision?: string): Promise<ApiResult> {
  if (!path.startsWith('/api/') || path.includes('#')) throw new ActionFailure('Invalid upload target.');
  const headers = new Headers({ Accept: 'application/json' });
  if (revision) headers.set('X-Pdfit-Page-Revision', revision);
  const response = await window.fetch(path, { method, headers, body, signal, cache:'no-store', redirect:'error' });
  if (!response.ok) throw new ApiFailure(response.status);
  return { status:response.status, data:response.status === 204 ? null : await response.json() };
}

async function previewImage(path: string, signal: AbortSignal, page: unknown): Promise<ApiResult> {
  const response = await window.fetch(path, { signal, cache: 'no-store', redirect: 'error', headers: { Accept: 'image/png, image/jpeg, image/webp' } });
  if (!response.ok) throw new ApiFailure(response.status);
  let blob = await response.blob();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type) || blob.size === 0 || blob.size > 32 * 1024 * 1024) {
    throw new ActionFailure('PDFit did not return a supported preview image.');
  }
  const maximumBytes = 2_000_000;
  if (blob.size > maximumBytes) {
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      const context = canvas.getContext('2d');
      if (!context) throw new ActionFailure('The preview image could not be rendered.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    } finally { bitmap.close(); }
  }
  if (blob.size > maximumBytes) throw new ActionFailure('The preview image is too large for the model attachment.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { status: response.status, data: { page, imageBase64: btoa(binary), mimeType: blob.type } };
}

async function readerImage(host: Host, index: unknown): Promise<{file:File; base64:string; mimeType:string}> {
  if (!Number.isInteger(index) || Number(index) < 1 || Number(index) > 3) throw new ActionFailure('A reader image attachment index is required.');
  const result = await host.execute('host.image_attachment', { attachment:index }).catch(() => {
    throw new ActionFailure('독자가 올린 이미지를 찾지 못했습니다. 다이어그램은 diagramId로 지정하세요.');
  });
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

async function commentImages(command: Bot2Command, host:Host, existing?: JsonRecord): Promise<unknown[]|undefined> {
  const { args, diagram } = command;
  if ((diagram || args.diagramId || command.action === 'comments.attach_diagram') && (!diagram || diagram.id !== args.diagramId)) {
    throw new ActionFailure('첨부할 다이어그램을 찾지 못했습니다.');
  }
  if (!diagram && args.attachments === undefined && args.retainedImageIds === undefined) return undefined;
  const images = Array.isArray(existing?.images) ? existing.images : [];
  const ids = Array.isArray(args.retainedImageIds) ? args.retainedImageIds : images.map(image=>record(image)?.id);
  if (ids.some(id=>!images.some(image=>record(image)?.id===id))) throw new ActionFailure('A retained comment image no longer exists.');
  const payload: unknown[] = [...new Set(ids)].map(id=>({id}));
  for(const index of Array.isArray(args.attachments)?[...new Set(args.attachments)]:[]) {
    const image=await readerImage(host,index);
    if(image.file.size>3*1024*1024) throw new ActionFailure('A comment image exceeds the 3 MB limit.');
    payload.push({id:crypto.randomUUID(),name:image.file.name.slice(0,200),mimeType:image.mimeType,base64:image.base64});
  }
  if (diagram && !ids.includes(diagram.id)) {
    try { payload.push(diagramImage(diagram)); }
    catch { throw new ActionFailure('다이어그램을 이미지로 만들지 못했습니다. 관계 수나 글자 수를 줄여 주세요.'); }
  }
  if(payload.length>4) throw new ActionFailure('An existing comment supports at most four images.');
  return payload;
}

type Invalidation = 'outline' | 'index' | 'comments' | 'page-ocr' | 'clip-ocr' | 'clip-memo' | 'annotation' | 'speech';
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

function structuredInput(raw: unknown):unknown {
  if(typeof raw!=='string')throw new ActionFailure('A JSON structured edit is required.');
  try {
    return JSON.parse(raw,(key,value)=>{
      if(['__proto__','prototype','constructor'].includes(key))throw new Error('invalid key');return value;
    });
  } catch { throw new ActionFailure('The structured edit JSON is invalid.'); }
}

type OutlineRow = { key: string; title: string; depth: number; page: number | null };
function outlineRows(value: unknown): OutlineRow[] | null {
  const source = record(value);
  const result = record(source?.outline) ?? record(source?.result) ?? source;
  const rows = result?.entries;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000 || result?.status === 'pending' || result?.status === 'loading' || result?.pending || result?.needsLoad || (result?.mode !== undefined && result.mode !== 'view')) return null;
  return rows.every(row => typeof row?.key === 'string' && typeof row?.title === 'string' && Number.isInteger(row?.depth) && (row?.page === null || Number.isInteger(row?.page)))
    ? rows.map(({ key, title, depth, page }) => ({ key, title, depth, page })) : null;
}
async function outlineVersion(entries: OutlineRow[]) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(entries)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function alignOutline(context: Bot2Context, host: Host, signal: AbortSignal, scanMissing: boolean, expected?: string): Promise<ApiResult> {
  const book = targetBook({}, context);
  const revision = await revisionFor(book, context, signal);
  const visible = outlineRows(await host.execute('viewer.outline', {}));
  if (!visible) throw new ActionFailure('An effective, fully loaded visible outline is required.');
  if (expected && await outlineVersion(visible) !== expected) throw new ActionFailure('The visible outline changed while the OCR job was running. Review the new outline before continuing.');
  const target = bookPath('/api/outlines', book);
  const storedBefore = await request(target, signal).then(result => result.data).catch(error => {
    if (error instanceof ApiFailure && error.status === 404) return null;
    throw error;
  });
  const stored = record(storedBefore)?.entries;
  if (Array.isArray(stored) && (!stored.length || JSON.stringify(stored) !== JSON.stringify(visible))) {
    throw new ActionFailure('The displayed outline and stored outline disagree. Refresh or save the displayed outline before matching pages.');
  }
  const textLayer = await host.execute('host.match_outline', { entries:visible }).catch(() => null);
  signal.throwIfAborted();
  const nativeRows = outlineRows(textLayer);
  const direct = nativeRows?.length === visible.length && nativeRows.every((row,index)=>row.key===visible[index].key&&row.title===visible[index].title&&row.depth===visible[index].depth)
    ? nativeRows : null;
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
  const recognizedRows = alignOutlineRows(visible, pages, context.pageCount ?? undefined);
  const corrected = new Set(recognizedRows.corrected);
  // A heading found on the page itself wins over the text-layer match. Saved links change only when
  // they pointed at a contents list instead of the heading.
  const entries = visible.map((entry,index)=> {
    if (entry.page !== null && !corrected.has(entry.key)) return {...entry};
    const candidate = recognizedRows.rows[index].page ?? direct?.[index].page ?? null;
    return { ...entry, page: Number.isInteger(candidate)&&candidate!>0&&(!context.pageCount||candidate!<=context.pageCount)?candidate:null };
  });
  // Reject mutually contradictory newly proposed links instead of saving an arbitrary winner.
  const invalid = new Set<number>();
  let priorMaximum=0;
  for(let index=0;index<entries.length;index++) {
    const current=entries[index].page;
    if(current===null)continue;
    if((visible[index].page===null||corrected.has(visible[index].key))&&priorMaximum>current)invalid.add(index);
    priorMaximum=Math.max(priorMaximum,current);
  }
  let laterMinimum=Number.MAX_SAFE_INTEGER;
  for(let index=entries.length-1;index>=0;index--) {
    const current=entries[index].page;
    if(current===null)continue;
    if((visible[index].page===null||corrected.has(visible[index].key))&&laterMinimum<current)invalid.add(index);
    laterMinimum=Math.min(laterMinimum,current);
  }
  for(const index of invalid) entries[index].page=visible[index].page;
  const matched = entries.filter((row, index) => row.page !== null && visible[index].page === null).length;
  const fixed = entries.filter((row, index) => visible[index].page !== null && row.page !== visible[index].page).length;
  const linked=entries.filter(row=>row.page!==null).length;
  const unresolved=entries.length-linked;
  const open = recognizedRows.unresolved.filter(item => entries.some(row => row.key === item.key && row.page === null));
  const data = { matched, corrected: fixed, unresolvedEntries: entries.flatMap(row => row.page === null ? [open.find(item => item.key === row.key) ?? { key: row.key, title: row.title, candidates: [] }] : []).slice(0, 40), linked, total:entries.length, scanned:pages.length, unresolved, entries, usedPdfTextLayer:Boolean(direct), persisted:false };
  const latest = await host.snapshot();
  if (!sameBook(latest.book, book) || latest.revision !== context.revision) throw new ActionFailure('The reader or document revision changed during outline matching.');
  if (matched || fixed || (linked && storedBefore===null)) {
    const storedAfter = await request(target, signal).then(result => result.data).catch(error => {
      if (error instanceof ApiFailure && error.status === 404) return null;
      throw error;
    });
    if (JSON.stringify(storedAfter) !== JSON.stringify(storedBefore)) throw new ActionFailure('The stored outline changed during matching.');
    await request(target, signal, 'PUT', { entries, ...(Array.isArray(stored) && { expectedEntries: stored }) }, revision, storedBefore === null);
    await invalidate(host, book, 'outline');
    const saved = record((await request(target, signal, 'GET', undefined, revision)).data)?.entries;
    if (JSON.stringify(saved) !== JSON.stringify(entries)) throw new ActionFailure('The saved outline could not be confirmed after matching.', true);
    data.persisted=true;
  } else data.persisted=storedBefore!==null;
  if (!unresolved) return { status:200,data,receiptStatus:'done',message:'목차의 모든 항목을 실제 페이지에 연결했습니다.' };
  const total=latest.pageCount??context.pageCount;
  const indexed = new Set([...indices,...(Array.isArray(coverage.blankPages)?coverage.blankPages:[])]);
  const firstMissing = total ? Array.from({length:total},(_,index)=>index).find(index=>!indexed.has(index)) : undefined;
  const summary = { ...data, outlineVersion: await outlineVersion(entries), coverage:{ saved:indexed.size,total:total??null } };
  if (scanMissing && firstMissing!==undefined) {
    const statusPath='/api/ocr/scan'+query(book);
    const currentJob=record(record((await request(statusPath,signal)).data)?.job);
    if (currentJob&&['running','cancelling','stopping'].includes(String(currentJob.status))) {
      return {status:202,receiptStatus:'pending',data:{...summary,job:currentJob,resumeAction:'outline.align'},message:`${unresolved}개 항목이 남았습니다. 진행 중인 OCR 스캔을 기다립니다.`};
    }
    // Avoid an endless loop on a terminal OCR attempt which already covered the missing range.
    if (!currentJob || !['failed','cancelled','completed'].includes(String(currentJob.status)) || (typeof currentJob.startPage==='number' && currentJob.startPage>firstMissing+1)) {
      const started=await request('/api/ocr/scan',signal,'POST',{...book,startPage:firstMissing+1},revision);
      return {status:202,receiptStatus:'pending',data:{...summary,job:record(started.data)?.job,resumeAction:'outline.align'},message:`${unresolved}개 항목이 남았습니다. 빠진 쪽의 OCR을 시작했습니다.`};
    }
  }
  return {status:200,receiptStatus:'failed',data:summary,message:`${entries.length}개 중 ${linked}개를 연결했고 ${unresolved}개는 본문 제목을 찾지 못했습니다.`};
}

async function runAction(command: Bot2Command, context: Bot2Context, host: Host, signal: AbortSignal): Promise<ApiResult> {
  const a = command.args;
  const get = (path: string) => request(path, signal);
  const send = (path: string, method: string, body?: unknown, revision?: string) => request(path, signal, method, body, revision);
  const book = () => targetBook(a, context);
  const path = (prefix: string) => bookPath(prefix, book());
  const bookQuery = (extra: JsonRecord = {}) => query({ ...book(), ...extra });
  const drivePath = () => `/api/drive/mounts/${encode(a.mountId)}/books/${encode(a.fileId)}`;
  const driveCommentQuery = (extra: JsonRecord = {}) => query({ folder:a.mountId,filename:a.filename,driveFileId:a.fileId,...extra });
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
  // The open reader reloads its clips from the content-change bus, not from the window event.
  const refreshOpenClips = async (value: ApiResult) => {
    if (context.book) await invalidate(host, context.book, 'clip-ocr');
    return value;
  };
  const clipMutation = (result: Promise<ApiResult>) => mutation(result, ['bookmarks-changed']).then(refreshOpenClips);
  const events = ['folders-changed', 'tags-changed', 'favorites-changed'];
  const tagPath = () => `/api/tags/book/${encode(book().folder)}/${encode(book().filename)}`;
  const comicQuery = (extra: JsonRecord = {}) => bookQuery({ key: a.section, ...extra });
  const tagFolderPath = `/api/tag-folders`;
  if (command.action.startsWith('viewer.') || ['library.open_book','library.navigate','library.preferences','library.upload_pdf','cover.upload','settings.media','settings.account_open','drive.connect','drive.cancel_connect','drive.connection_state','drive.open_book'].includes(command.action)) {
    if (context.viewer?.access === 'sample' && ['viewer.clip_create', 'viewer.edit_pdf'].includes(command.action) || context.viewer?.access === 'free-drive' && command.action === 'viewer.edit_pdf') {
      throw new ActionFailure('This document access mode does not support that PDF modification.');
    }
    const args = command.action === 'library.open_book' ? { ...a, ...targetBook(a, context, true) } : command.action === 'cover.upload' ? { ...a, ...book() } : a;
    const data = await host.execute(command.action, args);
    if (command.action === 'viewer.outline' && record(data)?.status === 'failed') {
      throw new ActionFailure('이 책의 목차를 불러오지 못했습니다. 목차 패널에서 상태를 확인해 주세요.');
    }
    if (data === false || record(data)?.ok === false || record(data)?.status === 'failed') throw new ActionFailure('현재 화면에서 작업을 끝내지 못했습니다. 대상과 화면 상태를 확인해 주세요.');
    if (data === undefined) throw new ActionFailure('The active PDFit surface does not support this action.');
    if (command.action === 'drive.connection_state') return { data, status: 200, receiptStatus: 'done' };
    if (command.action === 'drive.connect' && record(data)?.status === 'done') return { data, status: 200, receiptStatus: 'done' };
    return {data,status:200,...(record(data)?.status==='pending'&&{receiptStatus:'pending' as const})};
  }

  if (command.action.startsWith('annotations.') && context.viewer?.access !== undefined && context.viewer.access !== 'local') {
    throw new ActionFailure('This document access mode does not support local annotations.');
  }
  switch (command.action) {
    case 'library.list_folders': return get('/api/folders');
    case 'library.list_books': return get(`/api/folders/${encode(a.folder)}/files`);
    case 'library.recent': return get('/api/folders/recent-books');
    case 'library.refresh': return mutation(send('/api/folders/refresh', 'POST'), context.surface === 'library' ? ['library-refreshed'] : events);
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
    // The viewer keeps its position in viewer_state. It never writes /api/progress.
    case 'library.reading_progress': return get(path('/api/viewer-state'));
    case 'library.set_reading_progress': {
      // The reader saves over anything written under its open book, so move the reader instead.
      if (sameBook(book(), context.book)) return runAction({ ...command, action: 'viewer.navigate', args: { page: page() } }, context, host, signal);
      const saved = record((await get(path('/api/viewer-state'))).data);
      return send(path('/api/viewer-state'), 'PUT', { scale: 1, fitMode: 'none', viewMode: 'single', inverted: false, ...saved, page: page(), scrollTop: 0 }, await revision());
    }
    case 'tags.list': return get('/api/drive/library-tags/summary');
    case 'tags.index': return get('/api/drive/library-tags/index');
    case 'tags.untagged_count': return get('/api/tags/untagged-count');
    case 'tags.folder': return get(`/api/tags/folder/${encode(a.folder)}`);
    case 'tags.books': return get(`/api/drive/library-tags/${encode(a.tag)}/books`);
    case 'tags.untagged': return get('/api/tags/untagged-books');
    case 'tags.book': return get(tagPath() + query({ driveFileId: book().driveFileId }));
    case 'tags.add': return mutation(send(tagPath(), 'POST', { tag: a.tag, driveFileId: book().driveFileId }), ['tags-changed']);
    case 'tags.remove': return mutation(send(`${tagPath()}/${encode(a.tag)}` + query({ driveFileId: book().driveFileId }), 'DELETE'), ['tags-changed']);
    case 'tags.delete': return mutation(send(`/api/tags/${encode(a.tag)}`, 'DELETE'), ['tags-changed']);
    case 'tags.delete_all': return mutation(send('/api/tags','DELETE'),['tags-changed']);
    case 'tags.color': return mutation(send(`/api/tags/${encode(a.tag)}/color`, 'PATCH', { color: a.color }), ['tags-changed']);
    case 'tags.details': return mutation(send(`/api/tags/${encode(a.id)}/details`,'PATCH',{ previousName:a.previousName,name:a.name,color:a.color,icon:a.icon }),['tags-changed']);
    case 'tags.auto': return mutation(send(`${tagPath()}/auto`, 'POST', { driveFileId: book().driveFileId }), ['tags-changed']);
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
        notify('tags-changed');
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
      const result = await send('/api/ocr/page' + query(ocrPage()), 'GET', undefined, sameBook(book(), context.book) ? context.revision : undefined);
      return result.status === 204 ? { status: 200, data: { status: 'missing', page: page(), text: null } } : result;
    }
    case 'ocr.read_pages': {
      const target = book(), from = Number(a.from), last = sameBook(target, context.book) && context.pageCount ? Math.min(Number(a.to), context.pageCount) : Number(a.to);
      if (!(from >= 1 && last >= from)) throw new ActionFailure('A valid page range is required.');
      const expected = sameBook(target, context.book) ? context.revision : undefined;
      const data = await savedPages(from, last, indices => Promise.all(indices.map(async pageIndex => {
        const result = await send('/api/ocr/page' + query({ folder: target.folder, filename: target.filename, pageIndex }), 'GET', undefined, expected);
        const text = record(result.data)?.text;
        return result.status !== 204 && typeof text === 'string' ? text : null;
      })));
      return { status: 200, data };
    }
    case 'ocr.text_layer': return send('/api/ocr/page/text-layer', 'POST', ocrPage(), await revision());
    case 'ocr.scan_page': return contentMutation(send('/api/ocr/page', 'POST', { ...ocrPage(), refreshEmpty: a.refreshEmpty }, await revision()), 'page-ocr');
    case 'ocr.status': return get('/api/ocr/scan' + bookQuery());
    case 'ocr.coverage': {
      const result = await get('/api/ocr/scan/pages' + bookQuery());
      return { ...result, data: { ...record(result.data), pageIndicesStartAt: 0, totalPages: sameBook(book(), context.book) ? context.pageCount : undefined } };
    }
    case 'ocr.scan_document': return send('/api/ocr/scan', 'POST', { ...book(), startPage: a.startPage }, await revision());
    case 'ocr.cancel_scan': {
      const result=await send('/api/ocr/scan/cancel','POST',{...book(),id:a.id},await revision());
      return cancellationResult(result, a.id, 'ocr');
    }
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
    case 'outline.align': return alignOutline(context, host, signal, a.scanMissing!==false, typeof a.expectedOutline === 'string' ? a.expectedOutline : undefined);
    case 'index.read': return get(path('/api/book-index'));
    case 'index.save': {
      const target = path('/api/book-index');
      const previous = record(record((await get(target)).data)?.stored);
      if ((previous?.revision ?? null) !== a.expectedRevision) throw new ActionFailure('The index changed. Read its current revision first.');
      const oldIndex = record(previous?.index);
      const pageMap = oldIndex?.firstPdfPage === a.firstPdfPage ? oldIndex?.pageMap : undefined;
      return contentMutation(send(target, 'PUT', { index: { firstPdfPage: a.firstPdfPage, entries: a.entries, pageMap }, expectedRevision: a.expectedRevision }, await revision()), 'index');
    }
    case 'index.reset': return contentMutation(send(path('/api/book-index'), 'PUT', { index: { firstPdfPage: 1, entries: [] }, expectedRevision: a.expectedRevision }, await revision()), 'index');
    case 'comments.list': return get('/api/book-comments' + bookQuery({ id: a.id, page: a.listPage, referencePage: a.referencePage }));
    case 'comments.create': return contentMutation(send('/api/book-comments' + bookQuery({ id: command.id }), 'POST', { body: a.body, referencePages: a.referencePages,quiz: a.quiz,images:await commentImages(command,host) }, await revision()), 'comments');
    case 'comments.attach_diagram':
    case 'comments.edit': {
      const target='/api/book-comments'+bookQuery({id:a.id});
      const previous=record((await get(target)).data)?.comments;
      const existing=Array.isArray(previous)?record(previous.find(item=>record(item)?.id===a.id)):undefined;
      if(!existing) throw new ActionFailure('The comment no longer exists.');
      const attach = command.action === 'comments.attach_diagram';
      if (attach && (!existing.updatedAt || typeof existing.body !== 'string')) throw new ActionFailure('코멘트 원본을 확인하지 못했습니다.');
      return contentMutation(send(target,'PATCH',{body:attach ? existing.body : a.body,expectedUpdatedAt:existing.updatedAt,referencePages:a.referencePages,quiz:a.removeQuiz?null:a.quiz,images:await commentImages(command,host,existing)},await revision()),'comments');
    }
    case 'comments.delete': return contentMutation(send('/api/book-comments' + bookQuery({ id: a.id }), 'DELETE', undefined, await revision()), 'comments');
    case 'clips.list': return get(path('/api/bookmarks'));
    case 'clips.all': return get('/api/bookmarks');
    case 'clips.edit': {
      const { id, ...patch } = a;
      const saved = await send(`/api/bookmarks/${encode(id)}`, 'PATCH', patch, context.revision);
      const owner = record(saved.data);
      if (typeof owner?.folder === 'string' && typeof owner.filename === 'string') await invalidate(host, { folder: owner.folder, filename: owner.filename }, 'clip-ocr');
      // Memo search results listen for their own kind.
      if (typeof owner?.folder === 'string' && typeof owner.filename === 'string') await invalidate(host, { folder: owner.folder, filename: owner.filename }, 'clip-memo');
      notify('bookmarks-changed');
      return saved;
    }
    case 'clips.delete': return clipMutation(send(`/api/bookmarks/${encode(a.id)}`, 'DELETE'));
    case 'clips.retry_ocr': return clipMutation(send(`/api/bookmarks/${encode(a.id)}/ocr`, 'POST'));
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
      await invalidate(host, book(), 'speech');
      return send('/api/ocr/page/speech/summary/status', 'POST', ocrPage(), pdfRevision);
    }
    case 'speech.script': return send('/api/ocr/page/speech/script', 'POST', { ...ocrPage(), revision: a.revision }, await revision());
    case 'speech.status': return send('/api/ocr/page/speech/script/status', 'POST', { ...ocrPage(), revision: a.revision }, await revision());
    case 'speech.summary_edit': return contentMutation(send('/api/ocr/page/speech/summary','PUT',{...ocrPage(),context:a.context,expected:a.expected,text:a.text},await revision()), 'speech');
    case 'speech.script_edit': return contentMutation(send('/api/ocr/page/speech/script','PUT',{...ocrPage(),revision:a.revision,scriptRevision:a.scriptRevision,text:a.text,lines:a.lines},await revision()), 'speech');
    case 'speech.script_reset': return contentMutation(send('/api/ocr/page/speech/script','DELETE',{...ocrPage(),revision:a.revision,scriptRevision:a.scriptRevision},await revision()), 'speech');
    case 'speech.clear_audio': return contentMutation(send('/api/ocr/page/speech/script','PUT',{...ocrPage(),revision:a.revision,scriptRevision:a.scriptRevision,clearAudioId:a.lineId},await revision()), 'speech');
    case 'calendar.month': return get('/api/calendar/month' + query({ first: a.first, zone: a.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }));
    case 'calendar.books': return get('/api/calendar/books' + query({ q: a.query }));
    case 'calendar.count': return send('/api/calendar/count', 'POST', calendarTarget(a, context));
    case 'calendar.plan': {
      const target = calendarTarget(a, context);
      const start = a.start ?? context.viewer?.today;
      if (!start) throw new ActionFailure('Supply a start date or wait for the viewer to load.');
      const total = a.total ?? (a.folder === undefined ? context.pageCount : undefined)
        ?? (await send('/api/calendar/count', 'POST', target)).data;
      if (!Number.isSafeInteger(total) || Number(total) < 1) throw new ActionFailure('The calendar page count is unavailable.');
      const plan = { id: a.id, book: target, start, weekdays: a.weekdays ?? [0, 1, 2, 3, 4, 5, 6], daily: a.daily ?? 10, total };
      const saved = await send('/api/calendar/plans', 'POST', plan);
      return { ...saved, data: plan };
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
    case 'drive.clip_edit': return mutation(send(drivePath()+`/clips/${encode(a.id)}`,'PATCH',{comment:a.comment,borderColor:a.borderColor,fillColor:a.fillColor,fillOpacity:a.fillOpacity}),['bookmarks-changed']).then(refreshOpenClips);
    case 'drive.clip_delete': return clipMutation(send(drivePath()+`/clips/${encode(a.id)}`,'DELETE'));
    case 'drive.comments': return get('/api/drive/book-comments'+driveCommentQuery({id:a.id,page:a.listPage,referencePage:a.referencePage}));
    case 'drive.comment_create':
    case 'drive.comment_edit': {
      const editing=command.action==='drive.comment_edit';
      const target='/api/drive/book-comments'+driveCommentQuery({id:editing?a.id:command.id});
      let existing:JsonRecord|undefined;
      if(editing){
        const comments=record((await get(target)).data)?.comments;
        existing=Array.isArray(comments)?record(comments.find(comment=>record(comment)?.id===a.id)):undefined;
        if(!existing)throw new ActionFailure('The Drive comment no longer exists.');
      }
      const result=await send(target,editing?'PATCH':'POST',{body:a.body,expectedUpdatedAt:existing?.updatedAt,referencePages:a.referencePages,quiz:a.removeQuiz?null:a.quiz,images:await commentImages(command,host,existing)});
      await host.execute('host.invalidate',{book:{folder:a.mountId,filename:a.filename,driveFileId:a.fileId,freeDrive:true},kind:'comments'}).catch(()=>undefined);
      return result;
    }
    case 'drive.comment_delete': {
      const result=await send('/api/drive/book-comments'+driveCommentQuery({id:a.id}),'DELETE');
      await host.execute('host.invalidate',{book:{folder:a.mountId,filename:a.filename,driveFileId:a.fileId,freeDrive:true},kind:'comments'}).catch(()=>undefined);
      return result;
    }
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
    case 'study.comic_sections': return get('/api/study-comics/published' + bookQuery());
    case 'study.comic_status': return get('/api/study-comics' + comicQuery());
    case 'study.comic_generate': {
      const result=await send('/api/study-comics'+comicQuery(),'POST',{mode:a.mode,revision:a.revision,language:a.language,setId:a.setId,bookSummary:a.bookSummary},await revision());
      return {...result,receiptStatus:result.status===202?'pending':'done'};
    }
    case 'study.comic_delete': return send('/api/study-comics' + comicQuery({ revision: a.revision }), 'DELETE', undefined, await revision());
    case 'study.comic_saved': return get('/api/study-comics/saved'+comicQuery());
    case 'study.comic_freshness': return get('/api/study-comics/freshness'+comicQuery());
    case 'study.pipeline': return get('/api/study-comics/pipeline'+comicQuery());
    case 'study.pipeline_rework': return send('/api/study-comics/pipeline/rework'+comicQuery(),'POST',{from:a.from,stage:a.stage,page:a.page,value:a.valueJson===undefined?undefined:structuredInput(a.valueJson),revision:a.revision});
    case 'study.tasks': return get('/api/study-comics/tasks'+query({ids:Array.isArray(a.ids)?a.ids.join(','):undefined,active:a.active?'1':undefined,review:a.review}));
    case 'study.task_result': return get(`/api/study-comics/tasks/${encode(a.id)}/result`);
    case 'study.preview_image': {
      if (a.source === 'task') return previewImage(`/api/study-comics/tasks/${encode(a.id)}/art`, signal, undefined);
      if (typeof a.section !== 'string' || typeof a.revision !== 'string') throw new ActionFailure('A saved section and revision are required.');
      const imageRoutes: Record<string, string> = { panel: 'image', assembled: 'page', editor: 'editor/art', candidate: 'editor/candidate' };
      const source = String(a.source);
      const position = source === 'panel' ? a.panel : a.page;
      if (typeof position !== 'number' || (source === 'candidate' && typeof a.attempt !== 'string')) throw new ActionFailure('The exact saved image position and candidate attempt are required.');
      return previewImage(`/api/study-comics/${imageRoutes[source]}/${encode(position)}` + comicQuery({ revision: a.revision, ...(source === 'candidate' ? { attempt: a.attempt } : {}) }), signal, source === 'panel' ? undefined : position);
    }
    case 'study.editor': return get('/api/study-comics/editor'+comicQuery());
    case 'study.lettering': return get(`/api/study-comics/editor/lettering/${encode(a.panel)}`+comicQuery());
    case 'study.lettering_edit': return send(`/api/study-comics/editor/lettering/${encode(a.panel)}`+comicQuery(),'PUT',{revision:a.revision,balloons:a.balloons,clearInk:a.clearInk});
    case 'study.manual_save': {
      const editor=record((await get('/api/study-comics/editor'+comicQuery())).data);
      if(!editor||editor.revision!==a.revision||!Array.isArray(editor.pages)||!Array.isArray(a.pages))throw new ActionFailure('The manual comic editor changed. Read its current snapshot first.');
      const storyboard=record(structuredInput(a.storyboardJson));
      if(!storyboard||!Array.isArray(storyboard.panels)||storyboard.panels.length!==a.pages.length)throw new ActionFailure('The storyboard and page image mappings must have the same length.');
      const form=new FormData();
      const uploads:File[]=[];
      const mappings:unknown[]=[];
      for(const value of a.pages){
        const item=record(value)!;
        if(item.attachment!==undefined){
          const image=await readerImage(host,item.attachment);
          if(image.file.size>8*1024*1024)throw new ActionFailure('A comic page image exceeds the 8 MB limit.');
          uploads.push(image.file);
        }
        mappings.push({from:item.from,upload:item.attachment!==undefined,clearInk:item.clearInk,balloons:item.balloons,candidate:item.candidate});
      }
      form.append('edit',JSON.stringify({revision:a.revision,storyboard,language:a.language,stopActive:a.stopActive??false,pages:mappings}));
      for(const file of uploads)form.append('image',file);
      await upload('/api/study-comics/editor'+comicQuery(),signal,'POST',form,await revision());
      return get('/api/study-comics/editor'+comicQuery());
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
  'library.delete_folder', 'library.delete_book', 'tags.delete', 'tag_folders.remove', 'ocr.delete', 'outline.delete', 'index.reset',
  'calendar.delete_plan', 'sharing.send_book', 'sharing.send_tag', 'sharing.revoke', 'sharing.dismiss', 'drive.remove_mount',
  'study.comic_delete', 'study.education_delete', 'study.episode_delete', 'drive.remove_account', 'settings.server_delete',
  'tags.delete_all','speech.script_reset','drive.clip_delete','drive.comment_delete','settings.model_candidate_delete','settings.mcp_delete','settings.mcp_create','study.education_reference_remove',
]);

type Ask = (message: string, signal: AbortSignal) => Promise<boolean>;

async function confirmAction(command: Bot2Command, context: Bot2Context, signal: AbortSignal, ask?: Ask): Promise<boolean | null> {
  if (!confirmationActions.has(command.action) && !(command.action === 'viewer.edit_pdf' && ['delete', 'replace'].includes(String(command.args.operation)))
      && !(command.action==='viewer.outline_import'&&command.args.save===true)
      && !(command.action==='settings.mcp_select'&&command.args.enabled===true)
      && !(command.action==='study.manual_save'&&command.args.stopActive===true)) return null;
  const args = command.args;
  const bookTarget = ['library.delete_book', 'ocr.delete', 'outline.delete', 'index.reset', 'sharing.send_book', 'study.comic_delete', 'viewer.edit_pdf'].includes(command.action);
  const targetFields = bookTarget ? [args.folder ?? context.book?.folder, args.filename ?? context.book?.filename, args.section, args.page ?? (command.action === 'ocr.delete' ? context.page : undefined)]
    : [args.folder, args.tag, args.name, args.id, args.episodeId,args.mountId,args.fileId,args.serverId,args.role,args.characterId,typeof args.url==='string'?endpointLabel(args.url):undefined];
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
  return !!ask && ask(`Bot · ${spec.label}\n${detail}\n\n이 작업을 실행하시겠습니까?`, signal);
}

/** Saved OCR of the page on screen, attached to a new request. A missing or unreadable page is left out. */
export async function readPageText(context: Bot2Context, signal: AbortSignal): Promise<string | undefined> {
  if (context.surface !== 'viewer' || !context.book || !context.page) return undefined;
  try {
    const result = await request('/api/ocr/page' + query({ folder: context.book.folder, filename: context.book.filename, pageIndex: context.page - 1 }),
      signal, 'GET', undefined, context.revision);
    const text = record(result.data)?.text;
    return typeof text === 'string' && text.trim() ? text.replaceAll('\0', '').slice(0, BOT2_PAGE_TEXT_LIMIT) : undefined;
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function executeBrowserAction(command: Bot2Command, context: Bot2Context, host: Host, signal: AbortSignal, ask?: Ask): Promise<Bot2Receipt> {
  const spec = actionFor(command.action);
  const failure = (message: string): Bot2Receipt => ({ commandId: command.id, status: 'failed', message });
  if (!spec || spec.kind !== command.kind || !validateActionArgs(spec, command.args) || !validateActionContext(spec,command.args,context)) {
    return failure('The requested PDFit action or parameters are invalid for this surface.');
  }
  let started = false;
  try {
    signal.throwIfAborted();
    const live = await host.snapshot();
    if (live.tabId !== context.tabId || live.surface !== context.surface || !sameBook(live.book, context.book) || live.revision !== context.revision) {
      return failure('The current PDFit tab or document changed. Refresh the task context before continuing.');
    }
    const decision = await confirmAction(command, live, signal, ask);
    if (decision === false) return failure('The user declined the action.');
    signal.throwIfAborted();
    if (decision === true) {
      const latest = await host.snapshot();
      signal.throwIfAborted();
      if (latest.tabId !== live.tabId || latest.surface !== live.surface || !sameBook(latest.book, live.book)
          || latest.revision !== live.revision || latest.page !== live.page) {
        return failure('The target changed while waiting for approval.');
      }
    }
    started = true;
    const result = await runAction(command, live, host, signal);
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
