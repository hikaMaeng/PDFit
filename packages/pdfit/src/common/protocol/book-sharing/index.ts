export const BOOK_SHARING_PATH = '/api/book-sharing';
export const SHARED_INBOX_PATH = '/shared-books';
export const SHARED_BOOK_VIEWER = SHARED_INBOX_PATH;
export const SHARE_OUTGOING = '/outgoing';
export const SHARE_RECIPIENTS = '/recipients';
export const sharingId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ShareSource = { kind: 'book'; folder: string; filename: string } | { kind: 'tag'; tag: string };
export type ShareBooksRequest = ShareSource & { recipient: string };
export type ShareBooksResponse = { count: number };
export type SharedBookProgress = { page: number | null };
export type SharedBookProgressUpdate = { page: number };
export type SharedBook = { id: string; name: string; from: string; fromEmail: string; size: number; versionId?: string };
export type InboxBook = SharedBook & {
  folder: string; modified_at: string; tags: string[]; clipCount: number; clipCountRevision: number;
};
export type SentBookShare = { id: string; name: string; recipient: string };
export type ShareRecipient = { id: string; email: string };
export type BookGrant = ShareRecipient & { grantId: string };
export type ShareRecipients = { accounts: ShareRecipient[] };
export type ReceivedBooks = { incoming: SharedBook[] };
export type BookSharingState = { incoming: SharedBook[]; outgoing: SentBookShare[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
}

export function parseShareBooks(value: unknown): ShareBooksRequest | null {
  if (!record(value) || typeof value.recipient !== 'string' || !sharingId.test(value.recipient)) return null;
  if (value.kind === 'book' && text(value.folder, 512) && text(value.filename, 255) && /\.pdf$/i.test(value.filename)) {
    return { kind: 'book', recipient: value.recipient, folder: value.folder, filename: value.filename };
  }
  if (value.kind === 'tag' && text(value.tag, 255)) return { kind: 'tag', recipient: value.recipient, tag: value.tag };
  return null;
}

const id = (value: unknown): value is string => typeof value === 'string' && sharingId.test(value);


export function parseSharedBook(value: unknown): SharedBook | null {
  if (!record(value) || !id(value.id) || !id(value.from) || !text(value.name, 255) || !text(value.fromEmail, 254)
      || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size <= 0) return null;
  if (value.versionId !== undefined && !id(value.versionId)) return null;
  return { id: value.id, name: value.name, from: value.from, fromEmail: value.fromEmail, size: value.size, versionId: value.versionId };
}

export function parseShareRecipients(value: unknown): ShareRecipients | null {
  if (!record(value) || !Array.isArray(value.accounts)) return null;
  const accounts: ShareRecipient[] = [];
  for (const account of value.accounts) {
    if (!record(account) || !id(account.id) || !text(account.email, 254)) return null;
    accounts.push({ id: account.id, email: account.email });
  }
  return { accounts };
}

export function parseBookGrants(value: unknown): BookGrant[] | null {
  if (!record(value) || !Array.isArray(value.grants)) return null;
  const grants: BookGrant[] = [];
  for (const grant of value.grants) {
    if (!record(grant) || !id(grant.id) || !id(grant.grantId) || !text(grant.email, 254)) return null;
    grants.push({ id: grant.id, email: grant.email, grantId: grant.grantId });
  }
  return grants;
}

export function parseReceivedBooks(value: unknown): ReceivedBooks | null {
  if (!record(value) || !Array.isArray(value.incoming)) return null;
  const books = value.incoming.map(parseSharedBook);
  return books.every((book): book is SharedBook => book !== null) ? { incoming: books } : null;
}

export function parseInbox(value: unknown): { incoming: InboxBook[] } | null {
  if (!record(value) || !Array.isArray(value.incoming)) return null;
  const incoming: InboxBook[] = [];
  for (const row of value.incoming) {
    const book = parseSharedBook(row);
    if (!book || !record(row) || !text(row.folder, 512) || !text(row.modified_at, 100)
        || !Array.isArray(row.tags) || !row.tags.every(tag => typeof tag === 'string')
        || typeof row.clipCount !== 'number' || typeof row.clipCountRevision !== 'number') return null;
    incoming.push({ ...book, folder: row.folder, modified_at: row.modified_at, tags: row.tags,
      clipCount: row.clipCount, clipCountRevision: row.clipCountRevision });
  }
  return { incoming };
}

export function parseShareBooksResponse(value: unknown): ShareBooksResponse | null {
  return record(value) && typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count > 0
    ? { count: value.count } : null;
}

export function parseSharedBookProgress(value: unknown): SharedBookProgress | null {
  if (!record(value)) return null;
  if (value.page === null || (typeof value.page === 'number' && Number.isInteger(value.page) && value.page > 0 && value.page <= 2147483647)) {
    return { page: value.page };
  }
  return null;
}
