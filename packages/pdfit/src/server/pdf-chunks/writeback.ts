import { createHash } from 'node:crypto';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { localPdfRevision, localPdfStat, readLocalPdf, replaceLocalPdf } from '../pdf-page-edit/localFile.js';
import type { PageEditBook, PageEditSource } from '../pdf-page-edit/journal.js';
import type { ReaderCatalog } from '../postgres/readerCatalog.js';
import type { FilesystemService } from '../services/types.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { chunkIdentity } from './storage.js';
import { PDF_CHUNK_TASK } from './service.js';
import type { WritebackInput, WritebackResult } from './writeback.worker.js';

const type = 'pdf-chunk-writeback';
type Payload = { book: PageEditBook; revision?: string };

// Only the book identity is enqueued. Read the latest operations at dispatch
// and reject obsolete output under the same book lock as interactive edits.
export function createWritebackQueue(scheduler: TaskSchedulerPort, filesystem: FilesystemService, catalog: ReaderCatalog,
  protect: (book: PageEditBook, work: () => Promise<void>) => Promise<void>,
  invalidate: (path: string) => Promise<void>, published: (book: PageEditBook, source: PageEditSource) => Promise<void>) {
  const { volume, checkLocalPath, booksRoot } = filesystem;
  const file = (book: PageEditBook) => filesystem.getFilePath(book.folder, book.filename);
  const task = ({folder, filename}: PageEditBook) => ({
    key: JSON.stringify([folder, filename]), payload: {book: {folder, filename}}, priority: 80,
  });
  const submit = (book: PageEditBook) => scheduler.submit(type, task(book));
  const resubmit = (book: PageEditBook) => setImmediate(() => submit(book));
  scheduler.register<Payload, WritebackResult>({
    type, exclusiveGroup: PDF_CHUNK_TASK, preservePending: true, timeoutMs: 300_000,
    script: new URL('./writeback.worker.js', import.meta.url),
    async plan() { return (await catalog.queuedBooks()).map(task); },
    async prepare({payload}): Promise<WritebackInput> {
      const job = await catalog.queuedEdit(payload.book);
      if (!job) throw new PdfPageEditError('missing');
      payload.revision = job.revision;
      return { path: file(job), booksRoot, physicalRevision: job.physicalRevision,
        operations: job.operations, pageCount: job.pageCount };
    },
    async onSettled({payload: {book, revision}}, outcome) {
      await protect(book, async () => {
        const job = await catalog.queuedEdit(book);
        if (!job) return;
        if (job.revision !== revision) {
          if (revision) resubmit(book);
          return;
        }
        const path = file(book);
        let stat = await localPdfStat(volume, path, checkLocalPath);
        if (localPdfRevision(stat) !== job.physicalRevision || (job.sourceIdentity && chunkIdentity(stat) !== job.sourceIdentity)) {
          // Crash between the atomic rename and the database commit. Only
          // acknowledge this exact output, never an unrelated external edit.
          if (!job.digest || createHash('sha256').update(await readLocalPdf(volume, path,
            localPdfRevision(stat), checkLocalPath)).digest('hex') !== job.digest) throw new PdfPageEditError('conflict');
          await invalidate(path);
        } else {
          if (!outcome.ok) return; // durable row is retried by the next scheduler plan
          await invalidate(path);
          stat = await replaceLocalPdf(volume, path, job.physicalRevision, outcome.result.bytes, async (base, _name, publish) => {
            if (job.sourceIdentity && chunkIdentity(base) !== job.sourceIdentity) throw new PdfPageEditError('conflict');
            await catalog.publishing(job, outcome.result.digest);
            return publish();
          }, checkLocalPath);
        }
        const size = Number(stat.size), mtime = Number(stat.mtimeNs) / 1e6;
        const source = { revision: localPdfRevision(stat), identity: chunkIdentity(stat), size, modifiedAt: new Date(Math.round(mtime)).toISOString(),
          cacheStamp: Math.trunc(mtime) + '-' + size };
        await catalog.finishWriteback(job, source);
        await published(book, source);
      });
    },
  });
  return submit;
}
