import { createHash, randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { isFolderOrChild } from '../../common/protocol/library-folder/index.js';
import type { PdfPageEditChange, PdfPageEditEvent, PdfPageEditProgress } from '../../common/protocol/pdf-page-edit/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import { UPLOAD_STAGING_PREFIX } from '../services/filesystem.js';
import type { FilesystemService } from '../services/types.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';
import { PdfPageEditError } from './editPdfPage.js';
import type { PageEditBook, PageEditJournal, PageEditJournalEntry, PageEditSource } from './journal.js';
import { chunkIdentity } from '../pdf-chunks/storage.js';
import { checkViewerRevision } from './source.js';
import { editChunk } from '../pdf-chunks/edit.js';
import { createWritebackQueue } from '../pdf-chunks/writeback.js';
import type { ChunkService } from '../pdf-chunks/service.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import type { PdfPageEditInput } from './editPdfPage.worker.js';
import { localPdfRevision, localPdfStat, matchesFileRevision, readLocalPdf, replaceLocalPdf } from './localFile.js';

function sourceOf(stat: BigIntStats): PageEditSource {
  const size = Number(stat.size);
  const mtime = Number(stat.mtimeNs) / 1e6;
  // The library index uses the rounded Date from regular fs.Stats. Cache filenames use mtimeMs.
  return { revision: localPdfRevision(stat), identity: chunkIdentity(stat), size, modifiedAt: new Date(Math.round(mtime)).toISOString(), cacheStamp: thumbnailSourceStamp(mtime, size) };
}

export function createPageEditCoordinator(filesystem: FilesystemService, journal: PageEditJournal,
  ocr: () => OcrService | undefined, changed: (event: PdfPageEditEvent) => void,
  invalidatePdf?: (path: string) => Promise<void>,
  catalog?: import('../postgres/readerCatalog.js').ReaderCatalog) {
  let submission: ReturnType<typeof createWritebackQueue> | undefined;
  const tails = new Map<string, Promise<unknown>>();
  const { volume, checkLocalPath } = filesystem;
  const file = ({ folder, filename }: PageEditBook) => filesystem.getFilePath(folder, filename);
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  function serial<T>(book: PageEditBook, work: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([book.folder, book.filename]);
    const previous = tails.get(key);
    const next = (previous ?? Promise.resolve()).catch(() => undefined).then(work);
    tails.set(key, next);
    return next.finally(() => { if (tails.get(key) === next) tails.delete(key); });
  }

  async function finish(entry: PageEditJournalEntry, current: PageEditSource, service: OcrService | undefined) {
    await invalidatePdf?.(file(entry.book));
    await service?.remapPageEdit(entry.book, entry.previous, current, entry.change);
    await journal.complete(entry, current);
    await service?.publishPageEdit(entry.book, current).catch((error) => console.warn('[page-edit] Could not prune old OCR files:', error));
    changed({ ...entry.book, previousRevision: entry.viewerRevision ?? entry.previous.revision, revision: entry.nextRevision ?? current.revision, change: entry.change });
    try { await journal.cleanAssets(); }
    catch (error) { console.warn('[page-edit] Clip asset cleanup will be retried:', error); }
  }

  async function recover(book: PageEditBook) {
    const entry = await journal.pending(book);
    if (!entry) return;
    const stat = await localPdfStat(volume, file(book), checkLocalPath);
    if (matchesFileRevision(stat, entry.previous.revision)) {
      if (entry.staged.startsWith(UPLOAD_STAGING_PREFIX) && /^[\w.-]+\.part$/.test(entry.staged)) {
        const staged = path.join(path.dirname(file(book)), entry.staged);
        await volume.run(async () => { await checkLocalPath?.(staged, true); await unlink(staged); }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await journal.discard(entry);
      return;
    }
    const current = sourceOf(stat);
    if (digest(await readLocalPdf(volume, file(book), current.revision, checkLocalPath)) !== entry.digest) {
      throw new PdfPageEditError('conflict');
    }
    const service = ocr();
    if (service) {
      await service.withPageEdit(async () => {
        service.scan?.invalidate(book.folder, book.filename);
        await finish(entry, current, service);
      });
    } else await finish(entry, current, undefined);
  }

  async function metadataReady(book: PageEditBook) {
    if (!catalog) return recover(book);
    // Crash recovery touches files and belongs to sweep(). Never serve a
    // partially committed remap or make a metadata read run recovery.
    if (await journal.pending(book)) throw new PdfPageEditError('conflict');
  }

  const describe = (book: PageEditBook) => serial(book, async () => {
    if (catalog) {
      const row = await catalog.book(book);
      if (!row) throw new PdfPageEditError('missing');
      return { revision: row.revision, sizeBytes: row.sizeBytes, ...(row.alias ? { alias: row.alias } : {}) };
    }
    await recover(book);
    const stat = await localPdfStat(volume, file(book), checkLocalPath);
    return { revision: localPdfRevision(stat), sizeBytes: Number(stat.size) };
  });

  return {
    describe,
    bindWriteback(scheduler: TaskSchedulerPort,
      guard: (book: PageEditBook, action: () => Promise<void>) => Promise<void>) {
      if (!catalog || !pdfitBackgroundTasksEnabled()) return;
      submission = createWritebackQueue(scheduler, filesystem, catalog,
        (book, action) => guard(book, () => serial(book, action)), async path => { await invalidatePdf?.(path); },
        async (book, source) => { await ocr()?.publishPageEdit(book, source); });
    },
    async saveChunk(chunks: ChunkService, book: PageEditBook, revision: string, input: PdfPageEditInput,
      host?: string, progress?: PdfPageEditProgress) {
      const submit = submission;
      if (!catalog || !submit) throw new PdfPageEditError('unsupported');
      return serial(book, async () => {
        await metadataReady(book);
        const target = await chunks.editTarget(book, revision, input.page);
        if (!target) throw new PdfPageEditError('chunk-pending');
        const { files, change } = await editChunk(target, input, progress);
        const service = ocr();
        const commit = async () => {
          const stat = await localPdfStat(volume, file(book), checkLocalPath);
          if (chunkIdentity(stat) !== target.source.identity) throw new PdfPageEditError('conflict');
          const physical = sourceOf(stat);
          progress?.('updating');
          service?.scan?.invalidate(book.folder, book.filename);
          const next = await catalog.commitChunkEdit(book, physical, revision, target.chunk.fileKey, change, files,
            { page: input.page, operation: input.operation, image: input.image && Buffer.from(input.image).toString('base64') }, host, target.source.identity);
          // A failed in-memory submission is recovered from the committed outbox.
          setImmediate(() => submit(book));
          changed({ ...book, previousRevision: revision, revision: next, change });
          void journal.cleanAssets().catch(error => console.warn('[page-edit] Cleanup deferred:', error));
          return next;
        };
        return service ? service.withPageEdit(commit) : commit();
      });
    },
    async originalReady(book: PageEditBook) {
      await serial(book, async () => {
        await metadataReady(book);
        if (catalog && await catalog.hasWriteback(book)) throw new PdfPageEditError('busy');
      });
    },
    async version(book: PageEditBook) {
      return (await describe(book)).revision;
    },
    async ready(book: PageEditBook) {
      await serial(book, () => metadataReady(book));
    },
    async readyFolder(folder: string) {
      if (catalog && (await catalog.queuedBooks()).some(book => isFolderOrChild(book.folder, folder))) {
        throw new PdfPageEditError('busy');
      }
      for (const { book } of await journal.list()) {
        if (isFolderOrChild(book.folder, folder)) await serial(book, () => metadataReady(book));
      }
    },
    async sweep() {
      for (const { book } of await journal.list()) {
        try { await serial(book, () => recover(book)); }
        catch (error) { console.warn('[page-edit] Pending save could not be recovered:', error); }
      }
      await journal.cleanAssets();
    },
    async write<T>(book: PageEditBook, revision: string | undefined, work: () => Promise<T>): Promise<T> {
      return serial(book, async () => {
        await metadataReady(book);
        const row = revision && catalog ? await catalog.book(book) : undefined;
        const current = revision && (catalog ? row?.revision
          : localPdfRevision(await localPdfStat(volume, file(book), checkLocalPath)));
        if ((revision && current !== revision && revision !== row?.alias) ||
          (!revision && await journal.requiresRevision(book))) throw new PdfPageEditError('conflict');
        return work();
      });
    },
    async save(book: PageEditBook, revision: string, bytes: Uint8Array, change: PdfPageEditChange, viewerHost?: string,
      progress?: PdfPageEditProgress, physicalRevision = revision) {
      if (!pdfitBackgroundTasksEnabled()) throw new PdfPageEditError('unsupported');
      return serial(book, async () => {
        await recover(book);
        if (catalog) {
          const row = await catalog.book(book);
          if (!row) throw new PdfPageEditError('missing');
          if (row.physicalRevision) throw new PdfPageEditError('busy');
          checkViewerRevision(row, revision);
        }
        await invalidatePdf?.(file(book));
        return replaceLocalPdf(volume, file(book), physicalRevision, bytes, async (original, staged, publish) => {
          const service = ocr();
          const commit = async () => {
            const entry = { book, previous: sourceOf(original), viewerRevision: revision,
              nextRevision: catalog ? randomBytes(32).toString('hex') : undefined, change, staged, digest: digest(bytes), viewerHost };
            await journal.begin(entry);
            // A rename can succeed before the follow-up stat fails. See docs/api.md#document-scan.
            service?.scan?.invalidate(book.folder, book.filename);
            const current = sourceOf(await publish());
            progress?.('updating');
            await finish(entry, current, service);
            return entry.nextRevision ?? current.revision;
          };
          return service ? service.withPageEdit(commit) : commit();
        }, checkLocalPath);
      });
    },
  };
}

export type PageEditCoordinator = ReturnType<typeof createPageEditCoordinator>;
