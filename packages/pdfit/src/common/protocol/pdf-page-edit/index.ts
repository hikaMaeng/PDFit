export const PDF_PAGE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PDF_PAGE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_PAGE_EDIT_MAX_BYTES = 256 * 1024 * 1024;
export const PDF_PAGE_EDIT_STREAM = 'application/x-ndjson';
export const PDF_PAGE_EDIT_STAGES = ['reading', 'editing', 'writing', 'updating'] as const;
export type PdfPageEditStage = typeof PDF_PAGE_EDIT_STAGES[number];
export type PdfPageEditProgress = (stage: PdfPageEditStage) => void;

export type PdfPageEditOperation = 'left' | 'right' | 'replace' | 'delete' | 'insert-before' | 'insert-after';
export type PdfPageEditErrorCode = 'conflict' | 'invalid' | 'image' | 'too-large' | 'unsupported' | 'busy' | 'missing' | 'last-page' | 'chunk-pending';

export interface PdfPageEditChange {
  page: number;
  pageCount: number;
  operation: PdfPageEditOperation;
  rotationBasis?: { width: number; height: number };
}

export function isPdfPageInsertion(operation: PdfPageEditOperation): boolean {
  return operation === 'insert-before' || operation === 'insert-after';
}

export function mapEditedPage(page: number, change: Pick<PdfPageEditChange, 'page' | 'operation'>): number | null {
  if (change.operation === 'delete') return page === change.page ? null : page - Number(page > change.page);
  if (change.operation === 'insert-before') return page + Number(page >= change.page);
  if (change.operation === 'insert-after') return page + Number(page > change.page);
  return page;
}

export const PDF_PAGE_REVISION_HEADER = 'X-Pdfit-Page-Revision';
export const PDF_DELETED_PAGE_LINK = '#pdfit-deleted-page';

export interface PdfPageEditEvent extends PdfPageEditVersion {
  folder: string;
  filename: string;
  previousRevision: string;
  change: PdfPageEditChange;
}

export interface PdfPageEditVersion {
  revision: string;
  /** Logical revision of the same pages before publication to the original file. */
  alias?: string;
  sizeBytes?: number;
}

export function parsePdfPageEditEvent(data: string): PdfPageEditEvent | null {
  let value: unknown;
  try { value = JSON.parse(data); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { folder, filename, previousRevision, revision, change } = value as Partial<PdfPageEditEvent>;
  if (!folder || typeof folder !== 'string' || !filename || typeof filename !== 'string' ||
      !previousRevision || typeof previousRevision !== 'string' || !revision || typeof revision !== 'string' ||
      !change || !Number.isSafeInteger(change.page) || change.page < 1 ||
      !Number.isSafeInteger(change.pageCount) || change.pageCount < 1 ||
      !['left', 'right', 'replace', 'delete', 'insert-before', 'insert-after'].includes(change.operation)) return null;
  const { rotationBasis } = change;
  if (rotationBasis && (!(Number.isFinite(rotationBasis.width) && rotationBasis.width > 0) ||
      !(Number.isFinite(rotationBasis.height) && rotationBasis.height > 0))) return null;
  return { folder, filename, previousRevision, revision, change };
}
