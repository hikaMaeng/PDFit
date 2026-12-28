import { createHash } from 'node:crypto';
import { isPdfPageInsertion, PDF_PAGE_IMAGE_MAX_BYTES, type PdfPageEditOperation } from '../../common/protocol/pdf-page-edit/index.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { editPdfOperations, type PdfPageEditInput } from '../pdf-page-edit/editPdfOperations.js';
import { openLocalPdfVersion, readLocalPdf } from '../pdf-page-edit/localFile.js';
import { createLibraryPathCheck } from '../services/filesystem.js';
import { createLibraryVolumeGuard } from '../services/libraryVolume.js';
import { defineTask } from '../tasks/taskProtocol.js';

export interface WritebackInput {
  path: string;
  booksRoot: string;
  physicalRevision: string;
  operations: { page: number; operation: PdfPageEditOperation; image?: string }[];
  pageCount: number;
}

export interface WritebackResult {
  bytes: Uint8Array;
  digest: string;
}

function* decode(operations: WritebackInput['operations']): Generator<PdfPageEditInput> {
  for (const { page, operation, image } of operations) {
    if (!Number.isSafeInteger(page) || page < 1 ||
      !['left', 'right', 'replace', 'delete', 'insert-before', 'insert-after'].includes(operation)) {
      throw new PdfPageEditError('invalid');
    }
    if (image === undefined) {
      if (operation === 'replace') throw new PdfPageEditError('image');
      yield { page, operation };
    } else {
      if ((operation !== 'replace' && !isPdfPageInsertion(operation)) || typeof image !== 'string' ||
          !image || image.length > 4 * Math.ceil(PDF_PAGE_IMAGE_MAX_BYTES / 3)) throw new PdfPageEditError('image');
      const bytes = Buffer.from(image, 'base64');
      if (bytes.byteLength > PDF_PAGE_IMAGE_MAX_BYTES || bytes.toString('base64') !== image) throw new PdfPageEditError('image');
      yield { page, operation, image: bytes };
    }
  }
}

// Only the coordinator publishes a replacement, after checking the latest
// queued revision. The worker is safe to abandon on timeout or stale input.
export default defineTask<WritebackInput, WritebackResult>({
  async run({ path, booksRoot, physicalRevision, operations, pageCount }) {
    if (!physicalRevision || !Number.isSafeInteger(pageCount) || pageCount < 1 ||
        !Array.isArray(operations) || !operations.length) throw new PdfPageEditError('invalid');
    const volume = createLibraryVolumeGuard();
    const check = createLibraryPathCheck(booksRoot);
    const source = await readLocalPdf(volume, path, physicalRevision, check);
    const result = await editPdfOperations(source, decode(operations), pageCount);
    if ('error' in result) throw new PdfPageEditError(result.error);
    const { handle } = await openLocalPdfVersion(volume, path, physicalRevision, check);
    await handle.close();
    const { bytes } = result;
    return { bytes, digest: createHash('sha256').update(bytes).digest('hex') };
  },
});
