import type { TagFolder } from '../../common/protocol/tagFolders/index.js';
import type { TagIndexEntry } from '../../shared/index.js';

/**
 * 모든 태그와 각 태그의 책을 핀터레스트식 카드로 모아 보여 주는 "인덱스" 페이지의 경로.
 * 실제 태그 경로(`/tag/:name`)와 섞이지 않도록 `/tag/` 밑이 아닌 별도 경로를 쓴다.
 */
export const TAG_INDEX_PATH = '/tag-index';

export const tagFolderIndexPath = (id: string) => TAG_INDEX_PATH + '?' + new URLSearchParams({ folder: id });
export const tagIndexFolderId = (search: string) => new URLSearchParams(search).get('folder');

export function selectTagIndex(entries: TagIndexEntry[], folders: TagFolder[], folderId: string | null) {
  const folder = folderId === null ? undefined : folders.find(({ id }) => id === folderId);
  // Only an absent query selects the full index, including during the first folder load.
  const members = folderId === null ? null : new Set(folder?.tags);
  const visible = entries.filter(entry => entry.books.length > 0 && (!members || members.has(entry.name)));
  return { folder, visible, linkTotal: visible.reduce((total, entry) => total + entry.books.length, 0) };
}
