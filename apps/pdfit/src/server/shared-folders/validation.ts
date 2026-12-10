// Conservative limits. Byte limits are UTF-8 bytes and keep every key within a PostgreSQL btree entry.
export const MAX_ID_BYTES = 128;
export const MAX_PATH_BYTES = 1024;
export const MAX_SEGMENT_BYTES = 255;
export const MAX_REVISION_BYTES = 256;
export const MAX_LABEL_BYTES = 1024;
export const MAX_BATCH_CHANGES = 10_000;

export type SharedChange = { path: string; revision: string | null };

// NUL cannot be stored in text, and a lone surrogate would be re-encoded as U+FFFD and collide.
function assertText(value: unknown, name: string, maxBytes: number): asserts value is string {
  if (typeof value !== 'string' || value.includes('\0') || /\p{Surrogate}/u.test(value)
    || Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw new TypeError(`Invalid ${name}`);
  }
}

export function assertId(value: unknown, name: string): asserts value is string {
  assertText(value, name, MAX_ID_BYTES);
  if (!value) throw new TypeError(`Invalid ${name}`);
}

export function assertPath(value: unknown, name = 'path'): asserts value is string {
  assertText(value, name, MAX_PATH_BYTES);
  // An empty segment covers the empty string, a leading or trailing slash and "//".
  if (value.includes('\\') || /^[A-Za-z]:(\/|$)/.test(value) || value.split('/').some((segment) =>
    !segment || segment === '.' || segment === '..' || Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES)) {
    throw new TypeError(`Invalid ${name}`);
  }
}

export function assertPrefix(value: unknown): asserts value is string {
  if (value !== '') assertPath(value, 'prefix');
}

export function assertLabel(value: unknown): asserts value is string {
  assertText(value, 'label', MAX_LABEL_BYTES);
}

// Returns a private copy so a caller mutating its array during an await cannot change what is written.
export function copyChanges(changes: ReadonlyArray<SharedChange>): SharedChange[] {
  if (!Array.isArray(changes) || changes.length > MAX_BATCH_CHANGES) throw new TypeError('Invalid changes');
  const paths = new Set<string>();
  return Array.from(changes as ReadonlyArray<SharedChange>, (change) => {
    const { path, revision } = change;
    assertPath(path);
    if (paths.has(path)) throw new TypeError('Duplicate path in changes');
    paths.add(path);
    if (revision !== null) {
      assertText(revision, 'revision', MAX_REVISION_BYTES);
      if (!revision) throw new TypeError('Invalid revision');
    }
    return { path, revision };
  });
}
