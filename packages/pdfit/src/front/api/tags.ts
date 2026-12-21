import { uiText } from '../i18n/uiText.js';
import { AI_MODEL_PROGRESS_MEDIA_TYPE, type AiModelProgress } from '../../common/protocol/ai-model/index.js';
import { readAiProgressResponse } from './aiProgress.js';
import type { TagIndexEntry, TagSummary } from '../../shared/index.js';
import type { TagDetails, TagDetailsPatch } from '../../shared/tagDetails.js';
import { FREE_DRIVE_LIBRARY_TAGS_PATH, FREE_DRIVE_PATH, type FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';
export type { TagIndexEntry, TagSummary } from '../../shared/index.js';
export interface BookRef extends Partial<import('../../common/protocol/bookmarks/index.js').BookClipCount> {
  folder: string;
  filename: string;
  driveFileId?: string;
  size: number;
  modified_at: string;
  tags: string[];
  freeDrive?: FreeDriveBookReference;
}

let combinedTagPath: string | undefined;
export function enableFreeDriveTags() { combinedTagPath = FREE_DRIVE_PATH.slice('/api'.length) + FREE_DRIVE_LIBRARY_TAGS_PATH; }

export interface AutomaticTagResult {
  title: string;
  suggestedTags: string[];
  addedTags: string[];
  removedTags: string[];
}
import { recentTagsForScope } from '../model/recentTags.js';
import { publishTagChange } from '../model/tagDetailsEvents.js';

async function request<T>(url: string, options?: RequestInit, onModelProgress?: (phase: AiModelProgress) => void): Promise<T> {
  const res = await readAiProgressResponse(await fetch('/api' + url, options), onModelProgress);
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error ?? uiText("요청 실패")), { status: res.status });
  return data as T;
}

export const tagsApi = {
  /** 전체 태그 목록 */
  list: async () => combinedTagPath
    ? (await request<TagSummary[]>(combinedTagPath + '/summary')).map(({ name }) => name)
    : request<string[]>('/tags'),

  /** 태그별 소속 PDF 수 */
  listSummary: async (): Promise<TagSummary[]> => combinedTagPath
    ? request<TagSummary[]>(combinedTagPath + '/summary')
    : request<TagSummary[]>('/tags/summary'),

  /** 태그와 해당 태그가 붙은 모든 PDF의 연결을 삭제 */
  delete: async (tag: string) => {
    const result = await request<{ ok: boolean }>(`/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' });
    publishTagChange();
    return result;
  },
  deleteAll: async () => {
    const result = await request<{ ok: boolean }>('/tags', { method: 'DELETE' });
    publishTagChange();
    return result;
  },
  updateColor: async (tag: string, color: string) => {
    const result = await request<{ ok: boolean }>(`/tags/${encodeURIComponent(tag)}/color`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ color }),
    });
    publishTagChange();
    return result;
  },
  updateDetails: (id: string, patch: TagDetailsPatch) => request<TagDetails>(`/tags/${encodeURIComponent(id)}/details`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }),

  /** 특정 태그의 PDF 목록 */
  listBooks: async (tag: string) =>
    combinedTagPath ? request<BookRef[]>(`${combinedTagPath}/${encodeURIComponent(tag)}/books`)
      : request<BookRef[]>(`/tags/${encodeURIComponent(tag)}/books`),

  /** 모든 태그와 각 태그의 책을 한 번에("인덱스" 페이지). 서버에서 태그별 책 목록을 읽는다. */
  listIndex: async () =>
    combinedTagPath ? request<TagIndexEntry[]>(combinedTagPath + '/index')
      : request<TagIndexEntry[]>('/tags/index'),

  /** 태그가 하나도 없는 PDF 목록("미분류") */
  listUntaggedBooks: async () =>
    request<BookRef[]>('/tags/untagged-books'),

  /** 태그가 하나도 없는 PDF 수(사이드바 배지) */
  countUntaggedBooks: async () => {
    const { count } = await request<{ count: number }>('/tags/untagged-count');
    return Number.isFinite(count) ? count : 0;
  },

  /** 폴더 내 모든 PDF의 태그를 한 번에 조회 → { filename: string[] } */
  listForFolder: async (folder: string) => request<Record<string, string[]>>(`/tags/folder/${encodeURIComponent(folder)}`),

  /** 특정 PDF의 태그 목록 */
  listForBook: async (folder: string, filename: string, driveFileId?: string | null) => request<string[]>(
      `/tags/book/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${driveFileId ? `?driveFileId=${encodeURIComponent(driveFileId)}` : ''}`,
    ),

  /** PDF에 태그 추가 */
  addTag: async (folder: string, filename: string, tag: string, driveFileId?: string | null) => {
    const history = recentTagsForScope('');
    const result = await request<{ ok: boolean }>(
      `/tags/book/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag, ...(driveFileId ? { driveFileId } : {}) }),
      },
    );
    if (result.ok) {
      history.record(tag);
      publishTagChange({ folder, filename, driveFileId: driveFileId ?? undefined });
    }
    return result;
  },

  /** 책 제목을 AI로 분류하고 추천 태그를 서버에서 바로 저장 */
  autoTag: async (folder: string, filename: string, driveFileId?: string | null, onModelProgress?: (phase: AiModelProgress) => void) => {
    const result = await request<AutomaticTagResult>(
      `/tags/book/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}/auto`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: AI_MODEL_PROGRESS_MEDIA_TYPE },
        body: JSON.stringify(driveFileId ? { driveFileId } : {}),
      },
      onModelProgress,
    );
    if (result.addedTags.length || result.removedTags.length) publishTagChange({ folder, filename, driveFileId: driveFileId ?? undefined });
    return result;
  },

  clearFolderTags: async (folder: string) => {
    const result = await request<{ ok: boolean; removed: number }>(
      `/tags/folder/${encodeURIComponent(folder)}`,
      { method: 'DELETE' },
    );
    publishTagChange({ folder });
    return result;
  },

  /** PDF에서 태그 제거 */
  removeTag: async (folder: string, filename: string, tag: string, driveFileId?: string | null) => {
    const result = await request<{ ok: boolean }>(
      `/tags/book/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}/${encodeURIComponent(tag)}${driveFileId ? `?driveFileId=${encodeURIComponent(driveFileId)}` : ''}`,
      { method: 'DELETE' },
    );
    if (result.ok) publishTagChange({ folder, filename, driveFileId: driveFileId ?? undefined });
    return result;
  },
};
