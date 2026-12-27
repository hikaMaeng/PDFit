export function localPdfUrl(folder: string, filename: string): string {
  return `/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(filename)}`;
}
