import { ChunkPreparation } from './preparation.js';
import { findPdfChunk, type ChunkProgress } from '../../common/protocol/pdfChunks.js';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { checkViewerRevision, openReaderPdf } from '../pdf-page-edit/source.js';
import { localPdfRevision } from '../pdf-page-edit/localFile.js';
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
  'chunkStates' | 'requestChunk' | 'pendingChunks' | 'currentChunkTicket' | 'settleChunk'> & Partial<Pick<ReaderCatalog, 'flushRetired'>>;
type Work = { source: ChunkSource; plan?: StoredChunk[]; pageCount?: number };
type Submission = { ticket: ChunkTicket; work?: Work; obsolete?: boolean };

export function createChunkService(options: {
  cacheRoot: string;
  filesystem: FilesystemService;
  catalog: Catalog;
  fileOperations?: Pick<LibraryFileOperations, 'readablePath'>;
  scheduler: TaskSchedulerPort;
}) {
  const { catalog, filesystem, scheduler, cacheRoot } = options;
  const submitted = new Map<string, ChunkPreparation>();
  let closed = false;
  const working = new Map<string, PageEditBook>();
  const publications = new Map<string, Promise<void>>();

  async function resolve(book: PageEditBook, revision?: string): Promise<ChunkSource> {
    if (!validBook(book)) throw new PdfPageEditError('missing');
    const current = await catalog.book(book);
    if (!current) throw new PdfPageEditError('missing');
    // Between commit and write-back the edited chunks are authoritative.
    // In particular a GET can straddle the source rename and PG commit.
    if (current.physicalRevision && current.sourceIdentity) {
      checkViewerRevision(current, revision);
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
    const { handle, stat } = await openReaderPdf(filesystem, sourcePath, current, revision, 16_000);
    await handle.close();
    return {
      folder: book.folder, filename: book.filename, sourcePath, booksRoot: filesystem.booksRoot,
      rootFolderName: filesystem.rootFolderName, physicalRevision: localPdfRevision(stat),
      generation: '', cacheRoot, identity: chunkIdentity(stat), stamp: current.stamp, revision: current.revision,
      pending: Boolean(current.physicalRevision), logicalRevision: current.alias ?? current.revision,
      publishedEdit: current.edited, digest: current.digest,
      sizeBytes: Number(stat.size),
    };
  }

  async function verify(source: ChunkSource) {
    const next = await resolve(source, source.revision);
    if (source.pending && !next.pending && source.generation) {
      await lookup(next);
      if (next.generation === source.generation) return;
    }
    if (next.logicalRevision !== source.logicalRevision || next.identity !== source.identity) {
      throw new PdfPageEditError('conflict');
    }
  }

  async function lookup(source: ChunkSource): Promise<Work> {
    // Only a verified original or a committed edit can back a chunk map.
    if (!source.pending && !source.digest) return { source };
    const [plan, pageCount] = await Promise.all([
      catalog.chunkPlan(source, source.stamp, source.physicalRevision), catalog.pageCount(source),
    ]);
    if (!plan?.length || !pageCount || plan[plan.length - 1].end !== pageCount) return { source };
    // Logical page edits stay valid across the subsequent physical write-back.
    source.generation = checksum(JSON.stringify(['pdf-chunks-v1', source.folder, source.filename,
      source.logicalRevision,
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
    const applied = await catalog.settleChunk(ticket, state, work?.source.physicalRevision, work?.pageCount);
    finish(ticket, applied ? state : 'conflict');
  }

  function finish(ticket: ChunkTicket, outcome: Parameters<ChunkPreparation['finish']>[0]) {
    submitted.get(ticket.id)?.finish(outcome);
    submitted.delete(ticket.id);
    working.delete(ticket.id);
  }

  // A durable ticket spans inspection and extraction. The scheduler releases
  // the first task key only after onSettled has submitted the second task.
  async function submit(ticket: ChunkTicket, work?: Work) {
    if (closed) throw new Error('Chunk service closed');
    const active = submitted.get(ticket.id);
    if (active && !work) return active;
    const job = active ?? new ChunkPreparation();
    submitted.set(ticket.id, job);
    working.set(ticket.id, ticket.book);
    const key = ticket.id + (work ? '/extract' : '/start');
    const status = scheduler.submit(PDF_CHUNK_TASK, { key, payload: { ticket, work }, priority: -20 });
    if (status === 'unknown-type' || status === 'full') {
      try { await settle(ticket, 'failed'); }
      finally { finish(ticket, 'failed'); }
      throw new Error('Chunk queue unavailable');
    }
    return job;
  }

  async function request({ folder, filename }: PageEditBook, repair = false) {
    const book = { folder, filename };
    if (!validBook(book)) throw new PdfPageEditError('missing');
    const result = await catalog.requestChunk(book, repair);
    if (result.state === 'unsupported') throw new ChunkUnsupported();
    if (result.ticket) return submit(result.ticket);
    if (result.state !== 'ready') throw new PdfPageEditError('conflict');
  }

  async function resume(migrate: boolean) {
    if (closed) return;
    await catalog.flushRetired?.({cacheRoot, rootFolderName: filesystem.rootFolderName},
      ref => Array.from(working.values()).some(book => book.filename === ref.filename && book.folder === ref.folder));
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
      const job = submitted.get(payload.ticket.id)!;
      if (!payload.work) job.inspect();
      const source = payload.work?.source ?? await resolve(payload.ticket.book);
      if (!await catalog.currentChunkTicket(payload.ticket, source.stamp)) {
        payload.obsolete = true;
        throw new PdfPageEditError('conflict');
      }
      const { plan, pageCount } = payload.work ??= await lookup(source);
      if (source.pending) throw new PdfPageEditError('conflict');
      await verify(source);
      await ensureCache(cacheRoot);
      await checkDirectory(cacheRoot, directory(source), true);
      if (!plan || !pageCount) return { source };
      const missing: StoredChunk[] = [];
      for (const chunk of plan) {
        if (!await chunkMeta(source, chunk)) missing.push(chunk);
      }
      return { source, missing, pageCount, completed: job.split(missing, plan.length, pageCount) };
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
            { revision: source.revision, jobId: ticket.id, identity: source.identity, digest: result.result.digest });
          source.digest = result.result.digest;
          const next = await lookup(source);
          if (!next.plan) throw new PdfPageEditError('conflict');
          await submit(ticket, next);
          continued = true;
        } else if (plan) {
          submitted.get(ticket.id)?.publishing();
          const disk = await composeManifest(source, plan);
          await publish(source, disk);
          await settle(ticket, 'ready', work);
        }
      } catch (error) {
        await settle(ticket, 'failed');
        throw error;
      } finally {
        if (!continued) finish(ticket, 'conflict');
      }
    },
  });

  // Resume interrupted jobs even when the periodic scan is disabled.
  defer(resume(true));

  async function currentWork(book: PageEditBook, revision: string) {
    const source = await resolve(book, revision);
    const work = await lookup(source);
    // A completed write-back moves the map to a different physical stamp.
    if (!work.plan && source.pending && !(await catalog.book(book))?.physicalRevision) {
      const fresh = await resolve(book, revision);
      return lookup(fresh);
    }
    return work;
  }

  async function published(book: PageEditBook, revision: string) {
    const { source, plan, pageCount } = await currentWork(book, revision);
    if (plan && pageCount) {
      let manifest = await readManifest(source, plan, pageCount);
      if (!manifest && (source.pending || source.publishedEdit)) {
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
      if (manifest) {
        await verify(source);
        return { ...manifest, revision };
      }
    }
    if (source.pending) throw new PdfPageEditError('conflict');
  }

  return {
    async reconcile() { await resume(false); },
    enqueue(book: PageEditBook) { defer(request(book, true)); },
    async open(book: PageEditBook, revision: string, progress: (value: ChunkProgress) => void, signal: AbortSignal) {
      const [state] = await catalog.chunkStates([book]);
      if (state === 'ready') {
        const manifest = await published(book, revision);
        if (manifest) return manifest;
      } else {
        const current = await catalog.book(book);
        if (!current) throw new PdfPageEditError('missing');
        checkViewerRevision(current, revision);
        if (current.physicalRevision) {
          const manifest = await published(book, revision);
          if (!manifest) throw new PdfPageEditError('conflict');
          return manifest;
        }
        if (state === 'unsupported') throw new ChunkUnsupported();
      }
      signal.throwIfAborted();
      const job = await request(book, state === 'ready');
      if (job) {
        const outcome = await job.wait(progress, signal);
        if (outcome === 'unsupported') throw new ChunkUnsupported();
        if (outcome === 'conflict') throw new PdfPageEditError('conflict');
        if (outcome !== 'ready') throw new Error('Chunk preparation failed');
      }
      signal.throwIfAborted();
      const manifest = await published(book, revision);
      if (!manifest) throw new PdfPageEditError('conflict');
      return manifest;
    },
    async chunk(book: PageEditBook, revision: string, generation: string, id: number) {
      const { source, plan } = await currentWork(book, revision);
      if (!plan || source.generation !== generation) throw new PdfPageEditError('conflict');
      await checkDirectory(cacheRoot, directory(source));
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
      const { source, plan, pageCount } = await currentWork(book, revision);
      if (!plan || !pageCount) throw new PdfPageEditError('conflict');
      await checkDirectory(cacheRoot, directory(source));
      if (source.sizeBytes > PDF_PAGE_EDIT_MAX_BYTES) throw new PdfPageEditError('too-large');
      if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) throw new PdfPageEditError('invalid');
      const chunk = plan[findPdfChunk(plan, page).id - 1];
      const meta = await chunkMeta(source, chunk);
      if (!meta) throw new PdfPageEditError('conflict');
      await verify(source);
      return { source, chunk, path: chunkPath(source, chunk.fileKey), pages: meta.pages, pageCount };
    },
    close() {
      closed = true;
      for (const job of submitted.values()) job.finish('failed');
      submitted.clear();
    },
  };
}
export type ChunkService = ReturnType<typeof createChunkService>;
