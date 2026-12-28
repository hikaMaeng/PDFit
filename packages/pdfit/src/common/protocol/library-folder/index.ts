// The server mirrors the library here. Also block Windows case and trailing-dot aliases.
function reservedFolder(name: string): boolean {
  return /^__chunk[. ]*$/i.test(name);
}

export function normalizeNewFolderName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (reservedFolder(name)) return null;
  if (!name || name === '.' || name === '..' || /[/\\\u0000-\u001f]/.test(name)) return null;
  return name.replace(/[?%*:|"<>]/g, '_');
}

export interface FolderInfo {
  name: string;
  pdfCount: number;
  createdAt: string;
  isRoot: boolean;
  color: string;
  driveFolderId?: string;
  parentFolderId?: string;
  canCreateSubfolder?: true;
}

export interface CreateLibraryFolderRequest {
  name: string;
  parent?: string;
}

export function isLibraryFolderPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  if (reservedFolder(parts[0])) return false;
  return parts.length <= 2 && parts.every((part) => {
    const trimmed = part.trim();
    return trimmed && trimmed !== '.' && trimmed !== '..' && !/[\\?%*:|"<>\u0000-\u001f]/.test(part);
  });
}

export function parentLibraryFolder(folder: string): string | undefined {
  const separator = folder.indexOf('/');
  return separator === -1 ? undefined : folder.slice(0, separator);
}

export function libraryFolderLabel(folder: string): string {
  return folder.slice(folder.lastIndexOf('/') + 1);
}

export function isFolderOrChild(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}
