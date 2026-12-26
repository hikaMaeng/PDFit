
/** HTTP contract for the local library and the hosted OAuth bridge. */
export const FREE_DRIVE_PATH = '/api/drive';
export const DEFAULT_FREE_DRIVE_BRIDGE_ORIGIN = 'https://pdfitdrive.neurondev.net';
export const FREE_DRIVE_BRIDGE_PATH = '/api/free-drive';
export const FREE_DRIVE_CALLBACK = FREE_DRIVE_BRIDGE_PATH + '/oauth/callback';
export const FREE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const driveIdPattern = /^[a-zA-Z0-9_-]{1,200}$/;
export const secretPattern = /^[a-zA-Z0-9_-]{43}$/;
export const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

export interface DrivePairing { id: string; authorizationUrl: string }
export interface DrivePairingClaim { id: string; subject: string; email: string }
export interface DriveAccount { id: string; email: string }
export interface DriveAccess { accessToken: string; expiresAt: number }
export interface DriveFolderLink { id: string; name: string }
export interface DriveSidebarFolder extends DriveFolderLink { children: DriveFolderLink[] }
export interface DriveMount {
  id: string;
  accountId: string;
  name: string;
  rootFolderId?: string;
  folders: DriveSidebarFolder[];
}
export interface DriveLibraryState { accounts: DriveAccount[]; mounts: DriveMount[] }
export interface DriveEntry {
  id: string;
  name: string;
  kind: 'folder' | 'pdf';
  size?: number;
  modifiedAt?: string;
  pdfCount?: number;
  details?: DriveBookDetails;
  mountId?: string;
  parentId?: string;
  parentName?: string;
}
export const driveBookCollections = ['favorites', 'tags', 'myClips'] as const;
export type DriveBookCollection = typeof driveBookCollections[number];
export function parseDriveBookCollection(value: unknown): DriveBookCollection | undefined {
  return driveBookCollections.find((collection) => collection === value);
}
export interface DriveBookDetails { favorite: boolean; tags: string[]; clipCount: number }
export interface FreeDriveBookReference {
  mountId: string;
  fileId: string;
  folderId?: string;
  favorite: boolean;
  clipCount: number;
}
export const FREE_DRIVE_LIBRARY_TAGS_PATH = '/library-tags';
export const freeDriveViewerHref = (book: Pick<FreeDriveBookReference, 'mountId' | 'fileId' | 'folderId'>, folder: string, filename: string, clips = false) => {
  const query = new URLSearchParams({ name: filename, folderName: folder });
  if (book.folderId) query.set('folder', book.folderId);
  if (clips) query.set('clips', '1');
  return '/viewer/drive/' + encodeURIComponent(book.mountId) + '/' + encodeURIComponent(book.fileId) + '?' + query;
};
export type DriveBookChange = { favorite: boolean } | { tag: string; assigned: boolean };
export const freeDriveBookPath = (mountId: string, fileId: string) =>
  '/mounts/' + encodeURIComponent(mountId) + '/books/' + encodeURIComponent(fileId);
export const FREE_DRIVE_BOOK_ROUTE = '/mounts/:id/books/:fileId';
export const FREE_DRIVE_COVER_OVERRIDE_SUFFIX = '/cover-override';

export function parseDriveBookChange(value: unknown): DriveBookChange {
  const item = object(value);
  if (typeof item.favorite === 'boolean') return { favorite: item.favorite };
  const tag = typeof item.tag === 'string' ? item.tag.trim() : '';
  if (!tag || tag.length > 200 || tag.includes('\0') || typeof item.assigned !== 'boolean') throw new Error('Invalid Drive book change');
  return { tag, assigned: item.assigned };
}

export function parseDriveBookDetails(value: unknown): DriveBookDetails {
  const item = object(value);
  if (typeof item.favorite !== 'boolean' || typeof item.clipCount !== 'number' || !Number.isSafeInteger(item.clipCount) || item.clipCount < 0) {
    throw new Error('Invalid Drive book details');
  }
  return { favorite: item.favorite, tags: array(item.tags, (tag) => string(tag)), clipCount: item.clipCount };
}
export interface DriveFolderPage {
  name: string;
  parentId: string | null;
  parentName?: string;
  entries: DriveEntry[];
  nextPageToken: string | null;
  catalogChanged?: boolean;
}
export interface DriveMountInput { accountId: string; folder: string }
export const freeDriveMountedFolders = {
  path: '/mounts/:id/folders', method: 'GET', syncMethod: 'POST',
  forMount: (id: string) => '/mounts/' + encodeURIComponent(id) + '/folders',
} as const;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Drive response');
  return value as Record<string, unknown>;
}

function string(value: unknown, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.length || (pattern && !pattern.test(value))) {
    throw new Error('Invalid Drive response');
  }
  return value;
}

function array<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('Invalid Drive response');
  return value.map(parse);
}

function account(value: unknown): DriveAccount {
  const item = object(value);
  return { id: string(item.id, uuidPattern), email: string(item.email) };
}

function folderLink(value: unknown): DriveFolderLink {
  const item = object(value);
  return { id: string(item.id, driveIdPattern), name: string(item.name) };
}

export function parseDrivePairing(value: unknown): DrivePairing {
  const item = object(value);
  return { id: string(item.id, uuidPattern), authorizationUrl: string(item.authorizationUrl) };
}

export function parseDriveClaim(value: unknown): DrivePairingClaim {
  const item = object(value);
  return { id: string(item.id, uuidPattern), subject: string(item.subject), email: string(item.email) };
}

export function parseDriveAccess(value: unknown): DriveAccess {
  const item = object(value);
  if (typeof item.expiresAt !== 'number' || !Number.isSafeInteger(item.expiresAt)) throw new Error('Invalid Drive expiry');
  return { accessToken: string(item.accessToken), expiresAt: item.expiresAt };
}

export function parseDriveMountInput(value: unknown): DriveMountInput {
  const item = object(value);
  return { accountId: string(item.accountId, uuidPattern), folder: string(item.folder) };
}

export function parseDriveState(value: unknown): DriveLibraryState {
  const item = object(value);
  return {
    accounts: array(item.accounts, account),
    mounts: array(item.mounts, (entry) => {
      const mount = object(entry);
      return {
        id: string(mount.id, uuidPattern), accountId: string(mount.accountId, uuidPattern), name: string(mount.name),
        rootFolderId: mount.rootFolderId === undefined ? undefined : string(mount.rootFolderId, driveIdPattern),
        folders: mount.folders === undefined ? [] : array(mount.folders, (value) => ({
          ...folderLink(value), children: array(object(value).children, folderLink),
        })),
      };
    }),
  };
}

export function parseDriveFolderPage(value: unknown): DriveFolderPage {
  const item = object(value);
  return {
    name: string(item.name), parentId: item.parentId === null ? null : string(item.parentId, driveIdPattern),
    parentName: item.parentName === undefined ? undefined : string(item.parentName),
    entries: array(item.entries, (entry) => {
      const file = object(entry);
      if (file.kind !== 'folder' && file.kind !== 'pdf') throw new Error('Invalid Drive entry type');
      if (file.size !== undefined && (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 0)) {
        throw new Error('Invalid Drive file size');
      }
      if (file.pdfCount !== undefined && (typeof file.pdfCount !== 'number' || !Number.isSafeInteger(file.pdfCount) || file.pdfCount < 0)) {
        throw new Error('Invalid Drive PDF count');
      }
      return {
        id: string(file.id, driveIdPattern), name: string(file.name), kind: file.kind,
        size: file.size, modifiedAt: file.modifiedAt === undefined ? undefined : string(file.modifiedAt), pdfCount: file.pdfCount,
        details: file.details === undefined ? undefined : parseDriveBookDetails(file.details),
        mountId: file.mountId === undefined ? undefined : string(file.mountId, uuidPattern),
        parentId: file.parentId === undefined ? undefined : string(file.parentId, driveIdPattern),
        parentName: file.parentName === undefined ? undefined : string(file.parentName),
      };
    }),
    nextPageToken: item.nextPageToken === null ? null : string(item.nextPageToken),
    catalogChanged: item.catalogChanged === true,
  };
}
