import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export interface SourceFileRevision {
  path: string;
  revision: string;
}

export interface SourceFileChange {
  path: string;
  revision: string | null;
}

export async function readPdfSource(root: string, contents = true): Promise<SourceFileRevision[]> {
  const resolved = await realpath(root);
  const rootHandle = await stat(resolved, { bigint: true });
  if (!rootHandle.isDirectory()) throw new Error('The shared source is not a directory.');

  const revisions: SourceFileRevision[] = [];
  const pending = [''];
  while (pending.length > 0) {
    const prefix = pending.pop()!;
    const directory = path.join(resolved, prefix);
    const target = await realpath(directory);
    if (target !== directory) throw new Error('The shared source contains an indirect directory.');
    const entries = await readdir(target, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        pending.push(relative);
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.pdf') {
        const file = path.join(target, entry.name);
        const before = await lstat(file, { bigint: true });
        if (!before.isFile() || await realpath(file) !== file) {
          throw new Error('A shared file changed type during the scan.');
        }
        const hash = createHash('sha256');
        if (contents) for await (const chunk of createReadStream(file)) hash.update(chunk);
        else hash.update([before.size, before.mtimeNs, before.ctimeNs, before.ino].join(':'));
        const after = await lstat(file, { bigint: true });
        if (before.dev !== after.dev || before.ino !== after.ino ||
            before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
          throw new Error('A shared file changed during the scan.');
        }
        revisions.push({ path: relative, revision: hash.digest('hex') });
      }
    }
  }

  const after = await stat(resolved, { bigint: true });
  if (resolved !== await realpath(root) || rootHandle.dev !== after.dev || rootHandle.ino !== after.ino) {
    throw new Error('The shared source changed during the scan.');
  }
  return revisions.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

export function diffPdfSource(
  previous: readonly SourceFileRevision[],
  current: readonly SourceFileRevision[],
): SourceFileChange[] {
  const remaining = new Map(previous.map(({ path, revision }) => [path, revision]));
  const changes: SourceFileChange[] = [];
  for (const file of current) {
    if (remaining.get(file.path) !== file.revision) changes.push(file);
    remaining.delete(file.path);
  }
  for (const path of remaining.keys()) changes.push({ path, revision: null });
  return changes;
}