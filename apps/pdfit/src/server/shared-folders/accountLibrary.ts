import type { AccountScope } from '../accounts/index.js';
import { createAccountCache } from '../accounts/cacheFiles.js';
import { listSharedFiles, setSharedFileLabel } from './projection.js';
import type { createSharedFolderJournal } from './journal.js';
import { assertPath, assertPrefix } from './validation.js';

interface SourceGrant {
  prefix: string;
  writable: boolean;
}

interface AccountLibraryOptions {
  rootId: string;
  journal: ReturnType<typeof createSharedFolderJournal>;
  accountScope(accountId: string): Promise<AccountScope>;
  grantFor(accountId: string): Promise<SourceGrant | null>;
}

export class SharedSourceForbiddenError extends Error {}

export function createAccountLibrary(options: AccountLibraryOptions) {
  async function grant(accountId: string): Promise<SourceGrant> {
    const result = await options.grantFor(accountId);
    if (!result) throw new SharedSourceForbiddenError('Shared source is not granted.');
    assertPrefix(result.prefix);
    return result;
  }

  function includes(prefix: string, file: string) {
    return prefix === '' || file.startsWith(prefix + '/');
  }

  return {
    async read(accountId: string, cacheKey: string) {
      const access = await grant(accountId);
      const scope = await options.accountScope(accountId);
      await options.journal.sync({ pool: scope.pool, rootId: options.rootId, prefix: access.prefix });
      const files = await listSharedFiles(scope.pool, options.rootId);
      return {
        files: files.filter(({ path }) => includes(access.prefix, path)),
        cache: await createAccountCache(scope.cacheRoot).read(cacheKey),
      };
    },
    async writeCache(accountId: string, key: string, value: Uint8Array) {
      const scope = await options.accountScope(accountId);
      await createAccountCache(scope.cacheRoot).write(key, value);
    },
    async setLabel(accountId: string, file: string, value: string) {
      assertPath(file);
      const access = await grant(accountId);
      if (!includes(access.prefix, file)) throw new SharedSourceForbiddenError('Shared file is not granted.');
      const scope = await options.accountScope(accountId);
      return setSharedFileLabel(scope.pool, options.rootId, file, value);
    },
    async authorizeSourceWrite(accountId: string, file: string) {
      assertPath(file);
      const access = await grant(accountId);
      if (!access.writable || !includes(access.prefix, file)) {
        throw new SharedSourceForbiddenError('Shared file cannot be changed.');
      }
    },
  };
}