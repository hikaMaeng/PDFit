import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { Pool } from 'pg';
import { TOKEN_DAYS, TOKEN_NAME_LIMIT, TOKEN_PATH, type ApiTokenInfo, type IssuedToken } from '@pdfit/pdfit/common/protocol/library-api';

export const apiTokenSchema = `
  CREATE TABLE IF NOT EXISTS library_api_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    digest bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  );
`;

const fields = 'id, name, created_at AS "createdAt", expires_at AS "expiresAt"';
const digest = (value: string) => createHash('sha256').update(value).digest();

// Authenticate the account hint before opening any account database. The
// per-account digest check below is still required on every request.
function signature(secret: string, value: string) {
  return createHmac('sha256', secret).update('pdfit library api v1\0').update(value).digest('base64url');
}

export function readBearer(secret: string, header = '') {
  const match = /^Bearer +(pdfit_([a-zA-Z0-9_-]{1,128})\.[a-zA-Z0-9_-]{43})\.([a-zA-Z0-9_-]{43})$/i.exec(header);
  if (!match || !timingSafeEqual(Buffer.from(match[3]), Buffer.from(signature(secret, match[1])))) return null;
  return { accountId: match[2], hash: digest(match[1] + '.' + match[3]) };
}

export async function activeToken(pool: Pool, hash: Buffer) {
  const result = await pool.query<{ id: string }>(
    'SELECT id FROM library_api_tokens WHERE digest=$1 AND expires_at > now()', [hash]);
  return result.rows[0]?.id;
}

export function tokenSettings(pool: Pool, accountId: string, secret: string) {
  const router = Router();
  router.get(TOKEN_PATH, (_req, res, next) => {
    void pool.query<ApiTokenInfo>('SELECT ' + fields + ' FROM library_api_tokens WHERE expires_at > now() ORDER BY created_at DESC')
      .then(({ rows }) => res.json(rows), next);
  });
  router.post(TOKEN_PATH, (req, res, next) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > TOKEN_NAME_LIMIT || /[\0-\x1f]/.test(name)) { res.sendStatus(400); return; }
    const raw = 'pdfit_' + accountId + '.' + randomBytes(32).toString('base64url');
    const token = raw + '.' + signature(secret, raw);
    void pool.query<ApiTokenInfo>(
      "WITH expired AS (DELETE FROM library_api_tokens WHERE expires_at <= now()) " +
      "INSERT INTO library_api_tokens(name,digest,expires_at) VALUES($1,$2,now()+$3 * interval '1 day') RETURNING " + fields,
      [name, digest(token), TOKEN_DAYS],
    ).then(({ rows }) => res.status(201).json({ info: rows[0], token } satisfies IssuedToken), next);
  });
  router.delete(TOKEN_PATH + '/:id', (req, res, next) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(req.params.id)) { res.sendStatus(400); return; }
    void pool.query('DELETE FROM library_api_tokens WHERE id=$1', [req.params.id])
      .then(() => res.status(204).end(), next);
  });
  return router;
}
