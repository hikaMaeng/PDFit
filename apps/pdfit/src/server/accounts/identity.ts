import { createHash, createHmac } from 'node:crypto';

export function databaseIdentity(accountId: string, secret: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new Error('Invalid account identity');
  if (Buffer.byteLength(secret, 'utf8') < 32) throw new Error('Account database secret must be at least 32 bytes');

  const namespace = createHash('sha256').update(accountId).digest('hex').slice(0, 40);
  return {
    database: 'pdfit_a_' + namespace,
    owner: 'pdfit_o_' + namespace,
    role: 'pdfit_r_' + namespace,
    password: createHmac('sha256', secret).update('pdfit account database\0').update(accountId).digest('hex'),
  };
}

export const accountDatabasesTable = 'public.pdfit_account_databases';


export const accountMountsTable = 'public.pdfit_account_mounts';

export interface AccountMountGrant {
  accountId: string;
  mountId: string;
  prefix: string;
  writable: boolean;
}

export function validateMountGrant(mountId: string, prefix = ''): void {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(mountId) || prefix !== '') throw new Error('Invalid account mount scope');
}
