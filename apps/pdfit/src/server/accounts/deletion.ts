import { createHash } from 'node:crypto';

export type CleanupResult = Readonly<Record<string, number>>;
export type CleanupReport = {
  account: string;
  feature: string;
  status: 'done' | 'failed';
  counts?: CleanupResult;
};

type Cleanup<T> = (context: T) => Promise<CleanupResult>;

// A registry belongs to one process and lifecycle phase. A retry starts at the
// first handler, so every participant must also accept already-removed data.
export function accountDeletion<T extends { accountId: string }>(
  report: (result: CleanupReport) => void = result => console.info('[account deletion]', JSON.stringify(result)),
) {
  const handlers = new Map<string, Cleanup<T>>();
  let started = false;
  return {
    register(feature: string, clean: Cleanup<T>) {
      if (started || !/^[a-z][a-z0-9-]*$/.test(feature) || handlers.has(feature)) {
        throw new Error('Invalid or duplicate account cleanup registration: ' + feature);
      }
      handlers.set(feature, clean);
    },
    async run(context: T) {
      started = true;
      const account = createHash('sha256').update(context.accountId).digest('hex').slice(0, 16);
      const failed: string[] = [];
      for (const [feature, clean] of handlers) {
        try {
          const counts = await clean(context);
          report({ account, feature, status: 'done', counts });
        } catch {
          // Errors can contain paths, database values or OAuth credentials.
          report({ account, feature, status: 'failed' });
          failed.push(feature);
        }
      }
      if (failed.length) throw new Error('Account cleanup incomplete: ' + failed.join(', '));
    },
  };
}

export type AccountCleanup<T extends { accountId: string } = { accountId: string }> = ReturnType<typeof accountDeletion<T>>;
