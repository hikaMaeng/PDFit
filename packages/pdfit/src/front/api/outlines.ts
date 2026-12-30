import type { BookOutlineEntry, BookOutlinePayload } from '../../common/protocol/outlines/index.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import type { BookstoreContents } from '../../common/outlines/bookstoreOutline.js';
import { pageRevisionHeaders } from './pageRevision.js';
import { publishBookContentChange } from '../model/bookContentEvents.js';

const OUTLINE_STORAGE_TIMEOUT_MS = 5_000;

const outlineUrl = (folder: string, filename: string, driveFileId?: string | null) => {
  const path = `/api/outlines/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
  return driveFileId ? `${path}?driveFileId=${encodeURIComponent(driveFileId)}` : path;
};

function putOutline(url: string, entries: BookOutlineEntry[], { initialize = false, generated, revision, expectedEntries }: {
  expectedEntries?: BookOutlineEntry[];
  initialize?: boolean;
  generated?: boolean;
  revision?: string | null;
} = {}) {
  const headers = new Headers({ 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) });
  if (initialize) headers.set('If-None-Match', '*');
  return fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ entries, generated, expectedEntries } satisfies BookOutlinePayload),
    signal: initialize || generated ? AbortSignal.timeout(OUTLINE_STORAGE_TIMEOUT_MS) : undefined,
  });
}

/** Stored table of contents of one book (`/api/outlines`). */
export const outlinesApi = {
  async savePreview(folder: string, filename: string, entries: BookOutlineEntry[], expected: BookOutlineEntry[] | null,
    driveFileId?: string | null, revision?: string | null, origin?: string): Promise<'saved' | 'exists' | 'failed'> {
    const response = await putOutline(outlineUrl(folder, filename, driveFileId), entries,
      { initialize: expected === null, expectedEntries: expected ?? undefined, revision });
    if (response.status === 412) return 'exists';
    if (!response.ok) return 'failed';
    publishBookContentChange({ folder, filename, driveFileId: driveFileId ?? undefined }, 'outline', origin);
    return 'saved';
  },
  async lookupYes24(folder: string, filename: string, isbn?: string, readSignal?: AbortSignal): Promise<BookstoreContents | null> {
    const url = `${outlineUrl(folder, filename)}/yes24${isbn ? `?isbn=${encodeURIComponent(isbn)}` : ''}`;
    const timeout = AbortSignal.timeout(25_000);
    const response = await fetch(url, { signal: readSignal ? AbortSignal.any([timeout, readSignal]) : timeout });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`YES24 outline lookup failed (${response.status})`);
    const book = await response.json() as Partial<BookstoreContents>;
    return typeof book.title === 'string' && typeof book.contents === 'string' ? { title: book.title, contents: book.contents } : null;
  },
  /** An empty array is a deleted outline. Null means no stored copy, undefined means unsupported. */
  async getStored(folder: string, filename: string, driveFileId?: string | null): Promise<BookOutlineEntry[] | null | undefined> {
    const response = await fetch(outlineUrl(folder, filename, driveFileId), {
      cache: 'no-cache', signal: AbortSignal.timeout(OUTLINE_STORAGE_TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (response.status === 501) return undefined;
    if (!response.ok) throw new Error(`Outline lookup failed (${response.status})`);
    const body = await response.json() as Partial<BookOutlinePayload>;
    const entries = parseBookOutlineEntries(body.entries, { allowEmpty: true });
    if (!entries) throw new Error('Invalid stored outline');
    return entries;
  },

  async initialize(folder: string, filename: string, entries: BookOutlineEntry[], driveFileId?: string | null, revision?: string | null, origin?: string): Promise<'saved' | 'exists' | 'failed'> {
    const response = await putOutline(outlineUrl(folder, filename, driveFileId), entries, { initialize: true, revision });
    if (response.status === 412) return 'exists';
    if (!response.ok) return 'failed';
    publishBookContentChange({ folder, filename, driveFileId: driveFileId ?? undefined }, 'outline', origin);
    return 'saved';
  },

  /** Stores a successfully read outline. Resolves false when the server did not store it. */
  async save(folder: string, filename: string, entries: BookOutlineEntry[], driveFileId?: string | null, generated?: boolean, revision?: string | null, origin?: string): Promise<boolean> {
    const saved = (await putOutline(outlineUrl(folder, filename, driveFileId), entries, { generated, revision })).ok;
    if (saved) publishBookContentChange({ folder, filename, driveFileId: driveFileId ?? undefined }, 'outline', origin);
    return saved;
  },

  async remove(folder: string, filename: string, driveFileId?: string | null, revision?: string | null, origin?: string): Promise<boolean> {
    const removed = (await fetch(outlineUrl(folder, filename, driveFileId), { method: 'DELETE', headers: pageRevisionHeaders(revision) })).ok;
    if (removed) publishBookContentChange({ folder, filename, driveFileId: driveFileId ?? undefined }, 'outline', origin);
    return removed;
  },
};
