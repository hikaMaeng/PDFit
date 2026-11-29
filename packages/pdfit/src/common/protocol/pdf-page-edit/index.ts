export const PDF_PAGE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PDF_PAGE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_PAGE_EDIT_MAX_BYTES = 256 * 1024 * 1024;

export type PdfPageEditOperation = 'left' | 'right' | 'replace' | 'delete' | 'insert-before' | 'insert-after';
export type PdfPageEditErrorCode = 'conflict' | 'invalid' | 'image' | 'too-large' | 'unsupported' | 'busy' | 'missing' | 'last-page';

export interface PdfPageEditChange {
  page: number;
  pageCount: number;
  operation: PdfPageEditOperation;
  rotationBasis?: { width: number; height: number };
}

export function isPdfPageInsertion(operation: PdfPageEditOperation): boolean {
  return operation === 'insert-before' || operation === 'insert-after';
}

export interface PdfPageEditVersion {
  revision: string;
}
