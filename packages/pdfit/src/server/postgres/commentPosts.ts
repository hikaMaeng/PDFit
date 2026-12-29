import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { BOOK_COMMENT_ID, isBookCommentImageType } from '../../common/protocol/book-comments/index.js';

const tables = { library: 'library_comments', book: 'book_comments', drive: 'free_drive_book_comments' } as const;
export type Board = keyof typeof tables;
const boards: Board[] = ['library', 'book', 'drive'];

function schema(table: string) {
  return `
    CREATE TABLE IF NOT EXISTS ${table}_posts (
      comment_id UUID PRIMARY KEY REFERENCES ${table}(id) ON DELETE CASCADE,
      post_id UUID UNIQUE,
      visibility TEXT NOT NULL CHECK (visibility IN ('off','public','private')),
      policy TEXT NOT NULL CHECK (policy IN ('none','anyone','members'))
    );
    CREATE TABLE IF NOT EXISTS ${table}_replies (
      id UUID PRIMARY KEY, comment_id UUID NOT NULL REFERENCES ${table}(id) ON DELETE CASCADE,
      author TEXT NOT NULL CHECK (author IN ('owner','member','guest')),
      body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS ${table}_reply_order ON ${table}_replies (comment_id, created_at);
  `;
}

export const localCommentSchema = `
  CREATE TABLE IF NOT EXISTS library_comments (
    id UUID PRIMARY KEY, folder TEXT, filename TEXT, body TEXT NOT NULL CHECK (length(body) <= 10000),
    images JSONB NOT NULL DEFAULT '[]', reference_pages INTEGER[], quiz JSONB, source TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (folder, filename) REFERENCES books(folder, filename) ON UPDATE CASCADE ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS library_comments_recent ON library_comments(created_at DESC, id DESC);
  ${schema(tables.library)}
  ${schema(tables.book)}
`;
export const driveCommentSchema = schema(tables.drive);
export const commentFeatureSchema = localCommentSchema + driveCommentSchema;

// The account database name contains a digest. A short prefix routes a link without
// a second publication registry. A collision still requires a full post_id match.
export function postBoard(id: string) {
  return BOOK_COMMENT_ID.test(id) && /^[012]$/.test(id[9]) ? boards[Number(id[9])] : undefined;
}
export function validSettings(visibility: unknown, policy: unknown) {
  return (visibility === 'public' || visibility === 'private' || visibility === 'off') &&
    (policy === 'none' || policy === 'anyone' || policy === 'members');
}

export async function configurePost(db: Pool, board: Board, id: string, visibility: string, policy: string) {
  if (!validSettings(visibility, policy)) return false;
  const link = '-' + boards.indexOf(board) + randomUUID().slice(10);
  const table = tables[board];
  const result = await db.query(`
    INSERT INTO ${table}_posts AS p (comment_id, post_id, visibility, policy)
    SELECT id, CASE WHEN $2='off' THEN NULL ELSE (left(md5(current_database()),8) || $4)::uuid END, $2, $3 FROM ${table} WHERE id=$1
    ON CONFLICT (comment_id) DO UPDATE SET visibility=$2, policy=$3,
      post_id=CASE WHEN $2='off' THEN NULL ELSE COALESCE(p.post_id, EXCLUDED.post_id) END
  `, [id, visibility, policy, link]);
  return result.rowCount === 1;
}

export type Audience = 'guest' | 'member' | 'owner';
export type ThreadTarget = { board: Board; id: string; viaLink: boolean; audience: Audience };
type Query = Pick<PoolClient, 'query'>;
const match = (target: ThreadTarget) => target.viaLink ? 'p.post_id=$1 AND p.visibility <> \'off\'' : 'c.id=$1';

export async function readThread(db: Query, target: ThreadTarget, imageId?: string) {
  const table = tables[target.board];
  if (target.viaLink && target.audience === 'guest') {
    const { rows: [row] } = await db.query(`SELECT visibility FROM ${table}_posts WHERE post_id=$1`, [target.id]);
    if (!row) return { status: 404 };
    if (row.visibility === 'private') return { status: 401 };
  }
  const content = target.viaLink ? `c.body, c.reference_pages AS "referencePages", c.quiz, c.updated_at AS "updatedAt",
    (SELECT jsonb_agg(im->>'id') FROM jsonb_array_elements(c.images) im) AS images,` : '';
  // Check visibility again in the statement returning the content.
  const { rows: [data] } = await db.query(`
    SELECT ${imageId ? `(SELECT im FROM jsonb_array_elements(c.images) im WHERE im->>'id'=$4) AS image` : `
      ${content} p.post_id AS "postId", COALESCE(p.visibility,'off') AS visibility, COALESCE(p.policy,'none') AS policy,
      COALESCE((SELECT json_agg(r ORDER BY r."createdAt", r.id) FROM (
        SELECT id, body, author, created_at AS "createdAt" FROM ${table}_replies
        WHERE comment_id=c.id AND (NOT $2 OR p.policy <> 'none')
      ) r), '[]') AS replies`}
    FROM ${table} c LEFT JOIN ${table}_posts p ON c.id=p.comment_id WHERE ${match(target)}
      AND (NOT $2 OR p.visibility='public' OR $3)
  `, [target.id, target.viaLink, target.audience !== 'guest', ...(imageId ? [imageId] : [])]);
  if (!data) return { status: 404 };
  if (imageId) {
    if (!isBookCommentImageType(data.image?.mimeType)) return { status: 404 };
    return { status: 200, image: { mime: data.image.mimeType, bytes: Buffer.from(data.image.base64, 'base64') } };
  }
  return { status: 200, data: { ...data, signedIn: target.audience !== 'guest' } };
}

export async function addReply(db: Pool, target: ThreadTarget, body: unknown) {
  if (typeof body !== 'string' || !body.trim() || body.length > 2000 || body.includes('\0')) return 400;
  const table = tables[target.board];
  const client = await db.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    const { rows: [post] } = await client.query(`
      SELECT p.* FROM ${table}_posts p JOIN ${table} c ON c.id=p.comment_id WHERE ${match(target)} FOR UPDATE OF p
    `, [target.id]);
    if (!post) return 404;
    if (target.audience === 'guest' && (post.visibility === 'private' || post.policy === 'members')) return 401;
    if (post.policy === 'none') return 403;
    const { rowCount } = await client.query(`
      INSERT INTO ${table}_replies (id, comment_id, author, body)
      SELECT $1, $2, $3, $4 WHERE (SELECT count(*) < 500 AND
        count(*) FILTER (WHERE created_at > now()-interval '1 minute') < 15
        FROM ${table}_replies WHERE comment_id=$2)
    `, [randomUUID(), post.comment_id, target.audience, body.trim()]);
    await client.query('COMMIT');
    committed = true;
    return rowCount ? 201 : 429;
  } finally {
    if (committed) client.release();
    else await client.query('ROLLBACK').then(() => client.release(), () => client.release(true));
  }
}

export async function deleteReply(db: Pool, board: Board, id: string, reply: string) {
  await db.query(`DELETE FROM ${tables[board]}_replies WHERE comment_id=$1 AND id=$2`, [id, reply]);
}
