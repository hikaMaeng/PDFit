import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findPdfChunk } from '../../common/protocol/pdfChunks.js';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { localPdfRevision, openLocalPdfVersion } from '../pdf-page-edit/localFile.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditBook } from '../pdf-page-edit/journal.js';
import type { ReaderCatalog } from '../postgres/readerCatalog.js';
import type { StoredChunk } from '../postgres/pdfChunks.js';
import type { LibraryFileOperations } from '../services/libraryFileOperations.js';
import type { FilesystemService } from '../services/types.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { checkDirectory, checksum, chunkIdentity, chunkMeta, chunkPath, composeManifest, directory, ensureCache,
  markUnsupported, openChunk, publishManifest, readManifest, unsupported, validBook,
  type ChunkJob, type ChunkSource } from './storage.js';
import type { Extraction } from './extract.worker.js';

export const PDF_CHUNK_TASK = 'pdf-chunk';
export class ChunkUnsupported extends Error {}

type Catalog = Pick<ReaderCatalog, 'book' | 'pageCount' | 'chunkPlan' | 'ensureChunkPlan'>;
type Work = { source: ChunkSource; plan?: StoredChunk[]; pageCount?: number };
const sameBook = (source: ChunkSource) => checksum(JSON.stringify(
  [source.folder, source.filename, source.logicalRevision, source.identity]));

export function createChunkService(options: {
  cacheRoot: string;
  filesystem: FilesystemService;
  catalog: Catalog;
  fileOperations?: Pick<LibraryFileOperations, 'readablePath'>;
  scheduler: TaskSchedulerPort;
}) {
  const { catalog, filesystem, scheduler, cacheRoot } = options;
  const markers = path.join(cacheRoot, '.pending');
  let closed = false;
  let creating: Promise<void> | undefined;
  const publications = new Map<string, Promise<void>>();

  async function resolve(book: PageEditBook, revision?: string): Promise<ChunkSource> {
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
    const { handle, stat } = await openLocalPdfVersion(filesystem.volume, sourcePath,
      current.physicalRevision ?? current.revision, filesystem.checkLocalPath, 16_000);
    await handle.close();
    return {
      folder: book.folder, filename: book.filename, sourcePath, booksRoot: filesystem.booksRoot,
      rootFolderName: filesystem.rootFolderName, physicalRevision: localPdfRevision(stat),
      generation: '', cacheRoot, identity: chunkIdentity(stat), stamp: current.stamp, revision: current.revision,
      pending: Boolean(current.physicalRevision), logicalRevision: current.alias ?? current.revision,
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

  const marker = (source: ChunkSource) => path.join(markers, sameBook(source) + '.json');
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

  function submit(work: Work) {
    if (closed || work.source.pending) return;
    const key = sameBook(work.source) + (work.plan ? '/extract' : '/inspect');
    const status = scheduler.submit(PDF_CHUNK_TASK, { key, payload: work, priority: -20 });
    if (status === 'unknown-type' || status === 'full') throw new Error('PDF chunk queue unavailable');
  }

  async function enqueue(work: Work) {
    const { source } = work;
    if (closed || source.pending) return;
    await (creating ??= ensureCache(cacheRoot).finally(() => { creating = undefined; }));
    await checkDirectory(cacheRoot, markers, true);
    await writeFile(marker(source), JSON.stringify({ folder: source.folder, filename: source.filename }),
      { flag: 'wx', mode: 0o600 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    submit(work);
  }

  function defer(job: Promise<void>) {
    void job.catch(error => {
      if (!closed) console.warn('[pdf-chunks] Scheduling deferred', error.name);
    });
  }

  scheduler.register<Work, Extraction>({
    type: PDF_CHUNK_TASK,
    exclusiveGroup: PDF_CHUNK_TASK,
    script: new URL('./extract.worker.js', import.meta.url),
    timeoutMs: 300_000,
    preservePending: true,
    async plan() {
      if (closed || !scheduler.status().periodic) return [];
      // Replay only jobs explicitly requested by upload, edit or a cache miss.
      try { await checkDirectory(cacheRoot, markers); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
      for (const name of await readdir(markers)) {
        if (closed || !/^[0-9a-f]{64}\.json$/.test(name)) continue;
        const file = path.join(markers, name);
        try {
          await checkDirectory(cacheRoot, file);
          const book = JSON.parse(await readFile(file, 'utf8'));
          if (!validBook(book)) continue;
          const source = await resolve(book);
          if (marker(source) !== file) await unlink(file);
          else submit(await lookup(source));
        } catch (error) {
          if (error instanceof PdfPageEditError && error.code === 'missing') await unlink(file).catch(() => undefined);
        }
      }
      return [];
    },
    async prepare({ payload: { source, plan, pageCount } }): Promise<ChunkJob> {
      await verify(source);
      await checkDirectory(cacheRoot, directory(source), true);
      if (!plan) return { source };
      const missing: StoredChunk[] = [];
      for (const chunk of plan) {
        if (!await chunkMeta(source, chunk)) missing.push(chunk);
      }
      return { source, missing, pageCount };
    },
    async onSettled({ payload: { source, plan } }, result) {
      if (closed || !result.ok || result.result === 'conflict') return;
      await verify(source);
      if (result.result === 'unsupported') {
        await markUnsupported(source);
      } else if (typeof result.result === 'object') {
        if (plan) throw new PdfPageEditError('conflict');
        await catalog.ensureChunkPlan(source, source.stamp, source.physicalRevision, result.result.count);
        const next = await lookup(source);
        if (!next.plan) throw new PdfPageEditError('conflict');
        submit(next);
        return;
      } else if (plan) {
        const disk = await composeManifest(source, plan);
        await publish(source, disk);
      }
      await unlink(marker(source)).catch(() => undefined);
    },
  });

  async function ready(book: PageEditBook, revision: string, all: boolean, generation?: string) {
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
    if (await unsupported(source)) throw new ChunkUnsupported();
    defer(enqueue(work));
  }

  return {
    enqueue(book: PageEditBook) {
      defer(resolve(book).then(lookup).then(enqueue));
    },
    async open(book: PageEditBook, revision: string, _page: number) {
      const readyBook = await ready(book, revision, true);
      if (!readyBook) return;
      await verify(readyBook.source);
      return readyBook.manifest;
    },
    async chunk(book: PageEditBook, revision: string, generation: string, id: number) {
      const readyBook = await ready(book, revision, false, generation);
      if (!readyBook) return;
      const { source, plan, manifest } = readyBook;
      const target = plan[id - 1];
      if (!target || target.id !== id) throw new PdfPageEditError('missing');
      const chunk = await openChunk(source, target);
      if (!chunk) {
        if (source.pending) throw new PdfPageEditError('conflict');
        defer(enqueue({ source, plan, pageCount: manifest.pageCount }));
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
        defer(enqueue({ source, plan, pageCount: manifest.pageCount }));
        return;
      }
      await verify(source);
      return { source, chunk, path: chunkPath(source, chunk.fileKey), pages: meta.pages, pageCount: manifest.pageCount };
    },
    close() { closed = true; },
  };
}
export type ChunkService = ReturnType<typeof createChunkService>;
