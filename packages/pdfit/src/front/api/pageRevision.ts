import { PDF_PAGE_REVISION_HEADER, type PdfPageEditVersion } from '../../common/protocol/pdf-page-edit/index.js';

export function pageRevisionHeaders(revision?: string | null): Record<string, string> {
  return revision ? { [PDF_PAGE_REVISION_HEADER]: revision } : {};
}

export function pageRevisionFromUrl(url: string): string | undefined {
  return new URLSearchParams(url.split('?')[1]).get('pageEditRevision') ?? undefined;
}

export async function localPageRevision(folder: string, filename: string, signal?: AbortSignal): Promise<string | undefined> {
  const response = await fetch(`/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(filename)}/page-edit`, { signal, cache: 'no-store' });
  if (!response.ok) return undefined;
  return (await response.json() as Partial<PdfPageEditVersion>).revision;
}
