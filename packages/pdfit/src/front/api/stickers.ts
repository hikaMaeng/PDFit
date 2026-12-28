import { isStickerId, parseCounts, parseStickerList, parseStickerPages, stickerApi,
  type StickerCountRequest, type StickerTags } from '../../common/protocol/stickers/index.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';

export function stickerUrl(id: string, thumb = false) {
  if (!isStickerId(id)) return undefined;
  return accountScopedResourceUrl(stickerApi + '/' + id + (thumb ? '?thumb=1' : ''));
}
async function request(path: string, options?: RequestInit) {
  const response = await fetch(stickerApi + path, { cache: 'no-store', ...options });
  if (!response.ok) throw new Error('Sticker request failed (' + response.status + ')');
  return response.status === 204 ? null : response.json();
}
const headers = { 'Content-Type': 'application/json' };
export const stickersApi = {
  list: async () => parseStickerList(await request('')),
  pages: async (id: string) => parseStickerPages(await request('/pages?documentId=' + encodeURIComponent(id))),
  counts: async (documents: string[]) => parseCounts(await request('/counts', {
    method: 'POST', headers, body: JSON.stringify({ documents } satisfies StickerCountRequest),
  })),
  upload: async (file: File) => {
    const id = await request('', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: file });
    if (!isStickerId(id)) throw new Error('Invalid sticker id');
    return id;
  },
  tag: (id: string, tags: string[]) => request('/' + id, {
    method: 'PUT', headers, body: JSON.stringify({ tags } satisfies StickerTags),
  }),
};
