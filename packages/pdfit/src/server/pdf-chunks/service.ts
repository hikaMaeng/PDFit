import { findPdfChunk } from '../../common/protocol/pdfChunks.js';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { localPdfRevision, openLocalPdfVersion } from '../pdf-page-edit/localFile.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditBook } from '../pdf-page-edit/journal.js';
import type { ReaderCatalog } from '../postgres/readerCatalog.js';
import type { StoredChunk, ChunkTicket } from '../postgres/pdfChunks.js';
import type { LibraryFileOperations } from '../services/libraryFileOperations.js';
import type { FilesystemService } from '../services/types.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { checkDirectory, checksum, chunkIdentity, chunkMeta, chunkPath, composeManifest, directory, ensureCache,
  openChunk, publishManifest, readManifest, validBook,
  type ChunkJob, type ChunkSource } from './storage.js';
import type { Extraction } from './extract.worker.js';

export const PDF_CHUNK_TASK = 'pdf-chunk';
export class ChunkUnsupported extends Error {}

type Catalog = Pick<ReaderCatalog, 'book' | 'pageCount' | 'chunkPlan' | 'ensureChunkPlan' |
  'chunkStates' | 'requestChunk' | 'pendingChunks' | 'currentChunkTicket' | 'settleChunk'>;
type Work = { source: ChunkSource; plan?: StoredChunk[]; pageCount?: number };
type Submission = { ticket: ChunkTicket; work?: Work; obsolete?: boolean };

export function createChunkService(options: {
  cacheRoot: string;
  filesystem: FilesystemService;
  catalog: Catalog;
  fileOperations?: Pick<LibraryFileOperations, 'readablePath'>;
  scheduler: TaskSchedulerPort;
  changed?: () => void;
}) {
  const { catalog, filesystem, scheduler, cacheRoot } = options;
  const submitted = new Set<string>();
  let closed = false;
  const publications = new Map<string, Promise<void>>();

  async function resolve(book: PageEditBook, revision?: string, inspectLegacy = false): Promise<ChunkSource> {
    if (!validBook(book)) throw new PdfPageEditError('missing');
    const current = await catalog.book(book);
    if (!current) throw new PdfPageEditError('missing');
    if (revision && current.revision !== revision && current.alias !== revision) throw new PdfPageEditError('conflict');
    // Between commit and write-back the edited chunks are authoritative.
    // In particular a GET can straddle the source rename and PG commit.
    if (current.physicalRevision && current.sourceIdentity) {
      return {
        folder: book.folder, filename: book.filename,
        sourcePath: filesystem.getFilePath(book.folder, book.filename), booksRoot: filesystem.booksRoot,
        rootFolderName: filesystem.rootFolderName, physicalRevision: current.physicalRevision,
        generation: '', cacheRoot, identity: current.sourceIdentity, stamp: current.stamp, revision: current.revision,
        pending: true, logicalRevision: current.revision, sizeBytes: current.sizeBytes,
      };
    }
    const sourcePath = await options.fileOperations?.readablePath(book, 16_000) ??
      filesystem.getFilePath(book.folder, book.filename);
    // Only a queued inspection may use the catalog stamp for a pre-chunk edit.
    // The worker still opens the exact file and checks its identity after reading.
    const open = (expected: string) => openLocalPdfVersion(filesystem.volume, sourcePath,
      expected, filesystem.checkLocalPath, 16_000);
    let legacyEdit = false;
    const { handle, stat } = await open(current.physicalRevision ?? current.revision).catch(error => {
      if (!inspectLegacy || !current.legacyStampRevision ||
          !(error instanceof PdfPageEditError) || error.code !== 'conflict') throw error;
      legacyEdit = true;
      return open(current.legacyStampRevision);
    });
    await handle.close();
    return {
      folder: book.folder, filename: book.filename, sourcePath, booksRoot: filesystem.booksRoot,
      rootFolderName: filesystem.rootFolderName, physicalRevision: localPdfRevision(stat),
      generation: '', cacheRoot, identity: chunkIdentity(stat), stamp: current.stamp, revision: current.revision,
      pending: Boolean(current.physicalRevision), logicalRevision: current.alias ?? current.revision,
      legacyEdit,
      sizeBytes: Number(stat.size),
    };
  }

  async function verify(source: ChunkSource) {
    const next = await resolve(source, source.revision, source.legacyEdit);
    if (source.pending && !next.pending && source.generation) {
      await lookup(next);
      if (next.generation === source.generation) return;
    }
    if (next.logicalRevision !== source.logicalRevision || next.identity !== source.identity) {
      throw new PdfPageEditError('conflict');
    }
  }

  async function lookup(source: ChunkSource): Promise<Work> {
    const [plan, pageCount] = await Promise.all([
      catalog.chunkPlan(source, source.stamp, source.physicalRevision), catalog.pageCount(source),
    ]);
    if (!plan?.length || !pageCount || plan[plan.length - 1].end !== pageCount) return { source };
    // Logical page edits stay valid across the subsequent physical write-back.
    source.generation = checksum(JSON.stringify(['pdf-chunks-v1', source.folder, source.filename,
      source.logicalRevision, source.pending || source.revision !== source.logicalRevision ? null : source.identity,
      plan.map(({ fileKey, start, end }) => [fileKey, start, end])]));
    return { source, plan, pageCount };
  }

  async function publish(source: ChunkSource, disk: Awaited<ReturnType<typeof composeManifest>>) {
    const key = directory(source);
    const previous = publications.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(() => publishManifest(source, disk, async () => {
      const latest = await resolve(source, source.revision);
      await lookup(latest);
      if (closed || source.generation !== latest.generation ||
          (source.physicalRevision === latest.physicalRevision && source.identity !== latest.identity)) {
        throw new PdfPageEditError('conflict');
      }
    }));
    publications.set(key, pending);
    try { await pending; }
    finally { if (publications.get(key) === pending) publications.delete(key); }
  }

  async function settle(ticket: ChunkTicket, state: 'ready' | 'failed' | 'unsupported', work?: Work) {
    if (await catalog.settleChunk(ticket, state, work?.source.physicalRevision, work?.pageCount)) {
      options.changed?.();
    }
  }

  // A single durable ticket spans inspection and extraction. These two task
  // keys differ because the scheduler calls onSettled before releasing its slot.
  async function submit(ticket: ChunkTicket, work?: Work) {
    if (closed || (!work && submitted.has(ticket.id))) return true;
    submitted.add(ticket.id);
    const key = ticket.id + (work ? '/extract' : '/start');
    const status = scheduler.submit(PDF_CHUNK_TASK, { key, payload: { ticket, work }, priority: -20 });
    if (status === 'unknown-type' || status === 'full') {
      submitted.delete(ticket.id);
      await settle(ticket, 'failed');
      return false;
    }
    return true;
  }

  async function request({ folder, filename }: PageEditBook, repair = false) {
    const book = { folder, filename };
    if (!validBook(book)) throw new PdfPageEditError('missing');
    const result = await catalog.requestChunk(book, repair);
    if (result.changed) options.changed?.();
    if (result.ticket && !await submit(result.ticket)) return 'failed' as const;
    return result.state;
  }

  async function resume(migrate: boolean) {
    if (closed) return;
    const tickets = await catalog.pendingChunks(migrate);
    for (const ticket of tickets) {
      if (closed) return;
      if (validBook(ticket.book)) await submit(ticket);
    }
  }

  function defer(job: Promise<unknown>) {
    void job.catch(error => {
      if (!closed) console.warn('[pdf-chunks] Scheduling deferred', error.name);
    });
  }

  scheduler.register<Submission, Extraction>({
    type: PDF_CHUNK_TASK,
    exclusiveGroup: PDF_CHUNK_TASK,
    script: new URL('./extract.worker.js', import.meta.url),
    timeoutMs: 300_000,
    preservePending: true,
    async plan() {
      await resume(false);
      return [];
    },
    async prepare({ payload }): Promise<ChunkJob> {
      const source = payload.work?.source ?? await resolve(payload.ticket.book, undefined, true);
      if (!await catalog.currentChunkTicket(payload.ticket, source.stamp)) {
        payload.obsolete = true;
        throw new PdfPageEditError('conflict');
      }
      const { plan, pageCount } = payload.work ??= await lookup(source);
      if (source.pending) throw new PdfPageEditError('conflict');
      await verify(source);
      await ensureCache(cacheRoot);
      await checkDirectory(cacheRoot, directory(source), true);
      if (!plan) return { source };
      const missing: StoredChunk[] = [];
      for (const chunk of plan) {
        if (!await chunkMeta(source, chunk)) missing.push(chunk);
      }
      return { source, missing, pageCount };
    },
    async onSettled({ payload: { ticket, work, obsolete } }, result) {
      let continued = false;
      try {
        if (closed || obsolete) return;
        if (!work || !result.ok || result.result === 'conflict') return await settle(ticket, 'failed');
        const { source, plan } = work;
        if (!await catalog.currentChunkTicket(ticket, source.stamp)) return;
        await verify(source);
        if (result.result === 'unsupported') {
          await settle(ticket, 'unsupported', work);
        } else if (typeof result.result === 'object') {
          if (plan) throw new PdfPageEditError('conflict');
          await catalog.ensureChunkPlan(source, source.stamp, source.physicalRevision, result.result.count,
            source.legacyEdit ? { revision: source.revision, jobId: ticket.id } : undefined);
          const next = await lookup(source.legacyEdit ? await resolve(source, source.revision) : source);
          if (!next.plan) throw new PdfPageEditError('conflict');
          continued = await submit(ticket, next);
        } else if (plan) {
          const disk = await composeManifest(source, plan);
          await publish(source, disk);
          await settle(ticket, 'ready', work);
        }
      } catch (error) {
        await settle(ticket, 'failed');
        throw error;
      } finally {
        if (!continued) submitted.delete(ticket.id);
      }
    },
  });

  // Restore previously requested jobs even when development disables the
  // periodic scan. The library status endpoint only calls chunkStates.
  defer(resume(true));

  async function ready(book: PageEditBook, revision: string, all: boolean, generation?: string) {
    // Decide whether to use chunks in PostgreSQL, before opening a NAS file.
    // A download with a generation already refers to an actual published file.
    if (!generation) {
      const [state] = await catalog.chunkStates([book]);
      if (state !== 'ready') {
        const current = await catalog.book(book);
        if (!current) throw new PdfPageEditError('missing');
        if (current.revision !== revision && current.alias !== revision) throw new PdfPageEditError('conflict');
        // During write-back the edited chunks are the only up-to-date copy.
        if (!current.physicalRevision) {
          if (state === 'unsupported') throw new ChunkUnsupported();
          if (state !== 'pending') defer(request(book));
          return;
        }
      }
    }
    const source = await resolve(book, revision);
    const work = await lookup(source);
    // A completed write-back moves the map to a different physical stamp.
    if (!work.plan && source.pending && !(await catalog.book(book))?.physicalRevision) {
      const fresh = await resolve(book, revision);
      return readyFrom(await lookup(fresh), revision, all, generation);
    }
    return readyFrom(work, revision, all, generation);
  }

  async function readyFrom(work: Work, revision: string, all: boolean, generation?: string) {
    const { source } = work;
    const { plan, pageCount } = work;
    if (generation && plan && source.generation !== generation) throw new PdfPageEditError('conflict');
    if (plan && pageCount) {
      let manifest = await readManifest(source, plan, pageCount, all);
      if (!manifest && (source.pending || source.logicalRevision !== source.revision)) {
        // The edited chunks are authoritative until the queued original is republished.
        // Never split the old physical PDF or send a reader back to its stale pages.
        const disk = await composeManifest(source, plan).catch(error => {
          if (source.pending) throw error;
          return undefined;
        });
        if (disk) {
          await publish(source, disk);
          manifest = disk.manifest;
        }
      }
      if (manifest) return { source, plan, manifest: { ...manifest, revision } };
    }
    if (source.pending) throw new PdfPageEditError('conflict');
    defer(request(source, true));
  }

  return {
    states: (books: PageEditBook[]) => catalog.chunkStates(books),
    request: (book: PageEditBook) => request(book),
    enqueue(book: PageEditBook) { defer(request(book, true)); },
    async open(book: PageEditBook, revision: string, _page: number) {
      const readyBook = await ready(book, revision, false);
      if (!readyBook) return;
      await verify(readyBook.source);
      return readyBook.manifest;
    },
    async chunk(book: PageEditBook, revision: string, generation: string, id: number) {
      const readyBook = await ready(book, revision, false, generation);
      if (!readyBook) return;
      const { source, plan } = readyBook;
      const target = plan[id - 1];
      if (!target || target.id !== id) throw new PdfPageEditError('missing');
      const chunk = await openChunk(source, target);
      if (!chunk) {
        if (source.pending) throw new PdfPageEditError('conflict');
        defer(request(source, true));
        return;
      }
      try { await verify(source); }
      catch (error) { await chunk.handle.close(); throw error; }
      return chunk;
    },
    async editTarget(book: PageEditBook, revision: string, page: number) {
      const readyBook = await ready(book, revision, true).catch(error => {
        if (error instanceof ChunkUnsupported) throw new PdfPageEditError('unsupported');
        throw error;
      });
      if (!readyBook) return;
      const { source, plan, manifest } = readyBook;
      if (source.sizeBytes > PDF_PAGE_EDIT_MAX_BYTES) throw new PdfPageEditError('too-large');
      if (!Number.isSafeInteger(page) || page < 1 || page > manifest.pageCount) throw new PdfPageEditError('invalid');
      const chunk = plan[findPdfChunk(plan, page).id - 1];
      const meta = await chunkMeta(source, chunk);
      if (!meta) {
        if (source.pending) throw new PdfPageEditError('conflict');
        defer(request(source, true));
        return;
      }
      await verify(source);
      return { source, chunk, path: chunkPath(source, chunk.fileKey), pages: meta.pages, pageCount: manifest.pageCount };
    },
    close() { closed = true; submitted.clear(); },
  };
}
export type ChunkService = ReturnType<typeof createChunkService>;
