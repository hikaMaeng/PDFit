import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function createAccountCache(cacheRoot: string) {
  return {
    async read(key: string): Promise<Buffer | null> {
      const name = createHash('sha256').update(key).digest('hex');
      try {
        return await readFile(path.join(cacheRoot, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(key: string, data: Uint8Array): Promise<void> {
      const name = createHash('sha256').update(key).digest('hex');
      await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
      const temporary = path.join(cacheRoot, '.' + randomUUID());
      try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
        await rename(temporary, path.join(cacheRoot, name));
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}