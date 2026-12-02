
import { driveIdPattern, type DriveEntry } from '../../common/protocol/free-drive/index.js';

const googleApi = 'https://www.googleapis.com/drive/v3/files';
const mimeFolder = 'application/vnd.google-apps.folder';
const mimePdf = 'application/pdf';

export class DriveRouteError extends Error {
  constructor(readonly status: number) { super(`Drive request failed (${status})`); }
}

interface GoogleFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  driveId?: string;
  resourceKey?: string;
  size?: string;
  trashed?: boolean;
  capabilities?: { canDownload?: boolean };
}

export function parseFolderReference(value: string) {
  if (driveIdPattern.test(value)) return { id: value, resourceKey: null };
  try {
    const url = new URL(value);
    if (url.origin !== 'https://drive.google.com') return null;
    const id = url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?$/)?.[1];
    const resourceKey = url.searchParams.get('resourcekey');
    if (!id || !driveIdPattern.test(id) || (resourceKey && !driveIdPattern.test(resourceKey))) return null;
    return { id, resourceKey };
  } catch {
    return null;
  }
}

export function createFreeDriveClient(token: string, send: typeof fetch, root?: { id: string; resourceKey: string | null }) {
  async function request(path: string, params: Record<string, string>, headers?: Record<string, string>, signal?: AbortSignal) {
    const url = new URL(googleApi + path);
    url.search = new URLSearchParams({ supportsAllDrives: 'true', ...params }).toString();
    const credentials = root?.resourceKey ? { 'X-Goog-Drive-Resource-Keys': root.id + '/' + root.resourceKey } : undefined;
    const result = await send(url, {
      headers: { Authorization: 'Bearer ' + token, ...credentials, ...headers },
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw new DriveRouteError([401, 403, 404, 416, 429].includes(result.status) ? result.status : 502);
    }
    return result;
  }

  async function metadata(id: string): Promise<GoogleFile> {
    if (!driveIdPattern.test(id)) throw new DriveRouteError(404);
    const result = await request('/' + id, {
      fields: 'id,name,mimeType,parents,driveId,resourceKey,size,trashed,capabilities(canDownload)',
    });
    const item = await result.json() as GoogleFile;
    if (item.trashed || typeof item.id !== 'string' || !driveIdPattern.test(item.id) || !item.name) throw new DriveRouteError(404);
    return item;
  }

  async function withinRoot(file: GoogleFile, rootId: string) {
    const seen = new Set<string>();
    let current = file;
    while (current.id !== rootId) {
      const parent = current.parents?.[0];
      if (!parent || seen.has(parent) || seen.size >= 100) throw new DriveRouteError(404);
      seen.add(parent);
      current = await metadata(parent);
      if (current.mimeType !== mimeFolder) throw new DriveRouteError(404);
    }
  }

  async function list(filter: string, pageToken?: string, driveId?: string) {
    const result = await request('', {
      q: 'trashed = false and ' + filter,
      pageSize: '100',
      fields: 'nextPageToken,files(id,name,mimeType)',
      orderBy: 'folder,name_natural',
      includeItemsFromAllDrives: 'true',
      ...(driveId ? { corpora: 'drive', driveId } : {}),
      ...(pageToken ? { pageToken } : {}),
    });
    const page = await result.json() as { files?: GoogleFile[]; nextPageToken?: string };
    const entries = (page.files ?? []).flatMap((file): DriveEntry[] => {
      if (typeof file.id !== 'string' || !driveIdPattern.test(file.id) || !file.name) return [];
      if (file.mimeType === mimeFolder) return [{ id: file.id, name: file.name, kind: 'folder' }];
      if (file.mimeType === mimePdf) return [{ id: file.id, name: file.name, kind: 'pdf' }];
      return [];
    });
    return { entries, nextPageToken: page.nextPageToken || null };
  }

  return {
    async getFolder(id: string) {
      const folder = await metadata(id);
      if (folder.mimeType !== mimeFolder) throw new DriveRouteError(404);
      return folder;
    },
    listAccountFolders: (pageToken?: string) => list(`mimeType = '${mimeFolder}'`, pageToken),
    async contents(rootId: string, folderId?: string, pageToken?: string) {
      const folder = await metadata(folderId ?? rootId);
      if (folder.mimeType !== mimeFolder) throw new DriveRouteError(404);
      await withinRoot(folder, rootId);
      const page = await list(`'${folder.id}' in parents and (mimeType = '${mimeFolder}' or mimeType = '${mimePdf}')`, pageToken, folder.driveId);
      return { name: folder.name, parentId: folder.id === rootId ? null : (folder.parents?.[0] ?? null), ...page };
    },
    async pdf(rootId: string, fileId: string) {
      const file = await metadata(fileId);
      if (file.mimeType !== mimePdf || file.capabilities?.canDownload === false || !/^\d+$/.test(file.size ?? '')) {
        throw new DriveRouteError(404);
      }
      await withinRoot(file, rootId);
      return file;
    },
    download: (fileId: string, signal: AbortSignal, range?: string) =>
      request('/' + fileId, { alt: 'media' }, range ? { Range: range } : undefined, signal),
  };
}
