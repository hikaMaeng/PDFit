import type { BookmarkRecord, CreateBookmarkRequest, UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { FREE_DRIVE_PATH, freeDriveBookPath } from '../../common/protocol/free-drive/index.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';

export function freeDriveClips(mountId: string, fileId: string) {
  const path = FREE_DRIVE_PATH + freeDriveBookPath(mountId, fileId) + '/clips';
  async function request(suffix = '', method = 'GET', body?: object, signal?: AbortSignal) {
    const response = await fetch(path + suffix, {
      method, signal, cache: 'no-store', ...(body ? {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      } : {}),
    });
    if (!response.ok) throw new Error('Drive clip request failed');
    return response;
  }
  function parse(record: BookmarkRecord): BookmarkRecord {
    if (!record?.id || !record.rect || !Number.isInteger(record.pageIndex)) throw new Error('Invalid Drive clip');
    return { ...record, imageUrl: accountScopedResourceUrl(path + '/' + encodeURIComponent(record.id) + '/image?v=' + encodeURIComponent(record.updatedAt)) };
  }
  return {
    async list(signal?: AbortSignal) {
      const result = await (await request('', 'GET', undefined, signal)).json();
      if (!Array.isArray(result)) throw new Error('Invalid Drive clip list');
      return result.map(parse);
    },
    async create(body: CreateBookmarkRequest) { return parse(await (await request('', 'POST', body)).json()); },
    async update(id: string, body: UpdateBookmarkRequest) { return parse(await (await request('/' + encodeURIComponent(id), 'PATCH', body)).json()); },
    async remove(id: string) { await request('/' + encodeURIComponent(id), 'DELETE'); },
  };
}
