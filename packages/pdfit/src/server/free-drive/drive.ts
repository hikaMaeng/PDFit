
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
  modifiedTime?: string;
  sha256Checksum?: string;
  trashed?: boolean;
  capabilities?: { canDownload?: boolean };
}

export interface IndexedDriveEntry extends Omit<DriveEntry, 'parentId'> {
  parentId: string | null;
  resourceKey: string | null;
  loaded?: boolean;
}

function indexEntry(file: GoogleFile, parentId: string | null): IndexedDriveEntry {
  const size = /^\d+$/.test(file.size ?? '') ? Number(file.size) : undefined;
  return {
    id: file.id, name: file.name, kind: file.mimeType === mimeFolder ? 'folder' : 'pdf', parentId,
    resourceKey: file.resourceKey && driveIdPattern.test(file.resourceKey) ? file.resourceKey : null,
    size: Number.isSafeInteger(size) ? size : undefined, modifiedAt: file.modifiedTime,
  };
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
  type Resource = { id: string; resourceKey: string | null };
  function source(path: string, params: Record<string, string>, resource?: Resource, headers?: Record<string, string>) {
    const url = new URL(googleApi + path);
    url.search = new URLSearchParams({ supportsAllDrives: 'true', ...params }).toString();
    const keys = [root, resource?.id === root?.id ? undefined : resource]
      .flatMap((item) => item?.resourceKey ? [item.id + '/' + item.resourceKey] : []);
    const credentials = keys.length ? { 'X-Goog-Drive-Resource-Keys': keys.join(',') } : undefined;
    return { url: url.href, headers: { Authorization: 'Bearer ' + token, ...credentials, ...headers } };
  }
  async function request(path: string, params: Record<string, string>, resource?: Resource, headers?: Record<string, string>, signal?: AbortSignal) {
    const input = source(path, params, resource, headers);
    const result = await send(new URL(input.url), {
      headers: input.headers,
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw new DriveRouteError([401, 403, 404, 416, 429].includes(result.status) ? result.status : 502);
    }
    return result;
  }

  async function metadata(id: string, resourceKey: string | null = null): Promise<GoogleFile> {
    if (!driveIdPattern.test(id)) throw new DriveRouteError(404);
    const result = await request('/' + id, {
      fields: 'id,name,mimeType,parents,driveId,resourceKey,size,modifiedTime,sha256Checksum,trashed,capabilities(canDownload)',
    }, { id, resourceKey });
    const item = await result.json() as GoogleFile;
    if (item.trashed || item.id !== id || !item.name) throw new DriveRouteError(404);
    return item;
  }

  async function pathWithinRoot(file: GoogleFile, rootId: string, knownKeys: ReadonlyMap<string, string> = new Map()) {
    const seen = new Set<string>();
    const path: IndexedDriveEntry[] = [];
    let current = file;
    while (current.id !== rootId) {
      const parent = current.parents?.[0];
      if (!parent || seen.has(parent) || seen.size >= 100) throw new DriveRouteError(404);
      path.push(indexEntry(current, parent));
      seen.add(parent);
      current = await metadata(parent, knownKeys.get(parent));
      if (current.mimeType !== mimeFolder) throw new DriveRouteError(404);
    }
    if (current.mimeType !== mimeFolder) throw new DriveRouteError(404);
    path.push(indexEntry(current, null));
    return path.reverse();
  }

  async function list(filter: string, pageToken?: string, folder?: Pick<GoogleFile, 'id' | 'driveId' | 'resourceKey'>) {
    const result = await request('', {
      q: 'trashed = false and ' + filter,
      pageSize: folder ? '1000' : '100',
      fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,driveId,resourceKey,size,modifiedTime)',
      includeItemsFromAllDrives: 'true',
      ...(!folder ? { orderBy: 'folder,name_natural' } : {}),
      ...(folder?.driveId ? { corpora: 'drive', driveId: folder.driveId } : {}),
      ...(pageToken ? { pageToken } : {}),
    }, folder && { id: folder.id, resourceKey: folder.resourceKey ?? null }).catch((error: unknown) => {
      // A failed listing cannot establish that the selected folder is gone.
      if (folder && error instanceof DriveRouteError && error.status === 404) throw new DriveRouteError(502);
      throw error;
    });
    const page = await result.json() as { files: GoogleFile[]; nextPageToken?: string; incompleteSearch?: boolean };
    if (page.incompleteSearch || !Array.isArray(page.files)) throw new DriveRouteError(502);
    return { files: page.files, nextPageToken: page.nextPageToken || null };
  }

  return {
    async listAccountFolders(pageToken?: string) {
      const page = await list(`mimeType = '${mimeFolder}'`, pageToken);
      const entries: DriveEntry[] = page.files
        .filter(({ id, name, mimeType }) => typeof id === 'string' && driveIdPattern.test(id) && name && mimeType === mimeFolder)
        .map(({ id, name }) => ({ id, name, kind: 'folder' }));
      return { entries, nextPageToken: page.nextPageToken };
    },
    async scan(rootId: string, folderId: string, recursive: boolean, knownKeys?: ReadonlyMap<string, string>) {
      const folder = await metadata(folderId, knownKeys?.get(folderId));
      if (folder.mimeType !== mimeFolder) throw new DriveRouteError(404);
      const path = await pathWithinRoot(folder, rootId, knownKeys);
      const entries = new Map(path.map((entry) => [entry.id, entry]));
      const folders = [folder];
      for (const parent of folders) {
        entries.get(parent.id)!.loaded = true;
        const tokens = new Set<string>();
        let token: string | null = null;
        do {
          const page = await list(`'${parent.id}' in parents and (mimeType = '${mimeFolder}' or mimeType = '${mimePdf}')`,
            token ?? undefined, parent);
          for (const file of page.files) {
            if (typeof file.id !== 'string' || !driveIdPattern.test(file.id) || !file.name) throw new DriveRouteError(502);
            if (entries.has(file.id) || (file.mimeType !== mimeFolder && file.mimeType !== mimePdf)) continue;
            entries.set(file.id, indexEntry(file, parent.id));
            if (recursive && file.mimeType === mimeFolder) folders.push({ ...file, driveId: file.driveId ?? parent.driveId });
          }
          token = page.nextPageToken;
          if (token && tokens.has(token)) throw new DriveRouteError(502);
          if (token) tokens.add(token);
        } while (token);
      }
      return [...entries.values()];
    },
    async pdf(rootId: string, fileId: string, knownKeys?: ReadonlyMap<string, string>) {
      const file = await metadata(fileId, knownKeys?.get(fileId));
      const path = await pathWithinRoot(file, rootId, knownKeys);
      const entry = path.at(-1)!;
      if (entry.kind !== 'pdf' || file.mimeType !== mimePdf || file.capabilities?.canDownload === false || entry.size === undefined) {
        throw new DriveRouteError(404);
      }
      return { entry, path, checksum: file.sha256Checksum };
    },
    download: (file: Resource, signal: AbortSignal, range?: string) =>
      request('/' + file.id, { alt: 'media' }, file, range ? { Range: range } : undefined, signal),
    thumbnailSource: (file: Resource) => source('/' + file.id, { alt: 'media' }, file),
  };
}
