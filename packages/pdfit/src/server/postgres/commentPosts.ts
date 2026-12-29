import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { BOOK_COMMENT_ID, isBookCommentImageType, PUBLISHED_PAGE_SIZE,
  type PublishedPage, type PublicationOrder } from '../../common/protocol/book-comments/index.js';

const tables = { library: 'library_comments', book: 'book_comments', drive: 'free_drive_book_comments' } as const;
export type Board = keyof typeof tables;
const boards: Board[] = ['library', 'book', 'drive'];

const publicationColumns = (table: string) => `
  ALTER TABLE ${table}_posts ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS views BIGINT NOT NULL DEFAULT 0;
`;
export const publicationSchema = boards.map(board => publicationColumns(tables[board])).join('');

function schema(table: string) {
  return `
    CREATE TABLE IF NOT EXISTS ${table}_posts (
      comment_id UUID PRIMARY KEY REFERENCES ${table}(id) ON DELETE CASCADE,
      post_id UUID UNIQUE,
      visibility TEXT NOT NULL CHECK (visibility IN ('off','public','private')),
      policy TEXT NOT NULL CHECK (policy IN ('none','anyone','members'))
    );
    ${publicationColumns(table)}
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

async function transaction<T>(db: Pool, run: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    committed = true;
    return result;
  } finally {
    if (committed) client.release();
    else await client.query('ROLLBACK').then(() => client.release(), () => client.release(true));
  }
}

export async function configurePost(db: Pool, board: Board, id: string, visibility: string, policy: string,
  expectedPostId: string | null) {
  if (!validSettings(visibility, policy)) return false;
  const link = '-' + boards.indexOf(board) + randomUUID().slice(10);
  const table = tables[board];
  if (visibility === 'off') {
    return transaction(db, async client => {
      // An unpublished comment can still have its own discussion. Only clear a live publication.
      if (expectedPostId) {
        const removed = await client.query(`UPDATE ${table}_posts SET visibility='off', policy=$2,
          post_id=NULL, published_at=NULL, views=0 WHERE comment_id=$1 AND post_id=$3`, [id, policy, expectedPostId]);
        if (!removed.rowCount) return false;
        await client.query(`DELETE FROM ${table}_replies WHERE comment_id=$1`, [id]);
        return true;
      }
      const saved = await client.query(`INSERT INTO ${table}_posts AS p (comment_id, visibility, policy)
        SELECT id, 'off', $2 FROM ${table} WHERE id=$1
        ON CONFLICT (comment_id) DO UPDATE SET policy=$2 WHERE p.post_id IS NULL`, [id, policy]);
      return saved.rowCount === 1;
    });
  }
  const result = await db.query(`
    INSERT INTO ${table}_posts AS p (comment_id, post_id, visibility, policy, published_at)
    SELECT id, (left(md5(current_database()),8) || $4)::uuid, $2, $3, now() FROM ${table} WHERE id=$1
    ON CONFLICT (comment_id) DO UPDATE SET visibility=$2, policy=$3,
      published_at=CASE WHEN p.post_id IS NULL THEN now() ELSE p.published_at END,
      post_id=COALESCE(p.post_id, EXCLUDED.post_id)
  `, [id, visibility, policy, link]);
  return result.rowCount === 1;
}

export type Audience = 'guest' | 'member' | 'owner';
export type ThreadTarget = { board: Board; id: string; viaLink: boolean; audience: Audience };
type Query = Pick<PoolClient, 'query'>;

export async function recordPostView(db: Query, target: ThreadTarget) {
  if (!target.viaLink) return false;
  const { rowCount } = await db.query(`UPDATE ${tables[target.board]}_posts SET views=views+1
    WHERE post_id=$1 AND (visibility='public' OR (visibility='private' AND $2))`,
  [target.id, target.audience !== 'guest']);
  return rowCount === 1;
}

const driveOwner = (param: string) => `EXISTS (SELECT 1 FROM free_drive_book_details d
  WHERE (d.folder,d.filename)=(c.folder,c.filename) AND d.owner=${param})`;

export async function removePublication(db: Pool, owner: string, postId: string) {
  const board = postBoard(postId);
  if (!board) return false;
  const table = tables[board];
  return transaction(db, async client => {
    // Lock the same row as addReply before deleting replies in a fresh statement snapshot.
    const { rows: [removed] } = await client.query(`DELETE FROM ${table}_posts p USING ${table} c
      WHERE c.id=p.comment_id AND p.post_id=$1 ${board === 'drive' ? 'AND ' + driveOwner('$2') : ''}
      RETURNING p.comment_id`, board === 'drive' ? [postId, owner] : [postId]);
    if (!removed) return false;
    await client.query(`DELETE FROM ${table}_replies WHERE comment_id=$1`, [removed.comment_id]);
    return true;
  });
}

export async function listPublications(db: Query, owner: string, page: number, order: PublicationOrder): Promise<PublishedPage> {
  const direction = order === 'oldest' ? 'ASC' : 'DESC';
  const sort = `stamp ${direction}, post_id ${direction}`;
  const sources = boards.map(board => `
    SELECT '${board}' AS board, p.comment_id, p.post_id, p.visibility, p.views, p.published_at,
      c.created_at, COALESCE(p.published_at,c.created_at) AS stamp
    FROM ${tables[board]}_posts p JOIN ${tables[board]} c ON c.id=p.comment_id
    WHERE p.post_id IS NOT NULL AND p.visibility <> 'off' ${board === 'drive' ? 'AND ' + driveOwner('$1') : ''}
  `).join(' UNION ALL ');
  // Only fetch titles, cover keys and reply counts for the selected page.
  const details = boards.map(board => `
    SELECT s.*, CASE WHEN btrim(c.body, E' \\t\\r\\n')='' THEN c.images->0->>'name'
      ELSE left(ltrim(c.body, E' \\t\\r\\n'), 300) END AS title,
      (SELECT count(*) FROM ${tables[board]}_replies r WHERE r.comment_id=c.id) AS replies,
      ${board === 'library' ? 'NULL::jsonb' : board === 'book'
        ? "jsonb_build_object('folder',c.folder,'filename',c.filename)"
        : "jsonb_build_object('folder',COALESCE(mount.id::text,''),'filename',COALESCE(mount.name,c.filename),'freeDrive',true,'driveFileId',c.filename)"} AS book
    FROM selected s JOIN ${tables[board]} c ON c.id=s.comment_id
    ${board === 'drive' ? `LEFT JOIN LATERAL (
      SELECT m.id,e.name FROM free_drive_mounts m JOIN free_drive_entries e ON (e.owner,e.mount_id)=(m.owner,m.id)
      WHERE m.owner=$1 AND m.owner||':'||m.account_id=c.folder AND e.id=c.filename AND e.kind='pdf'
      ORDER BY m.id LIMIT 1
    ) mount ON true` : ''}
    WHERE s.board='${board}'
  `).join(' UNION ALL ');
  const { rows: [result] } = await db.query<PublishedPage>(`
    WITH posts AS (${sources}), bounds AS (
      SELECT count(*)::int AS total, LEAST($2::int, GREATEST(1, CEIL(count(*)::numeric/$3::int)::int)) AS page FROM posts
    ), selected AS (
      SELECT * FROM posts ORDER BY ${sort} LIMIT $3::int OFFSET (SELECT (page-1)*$3::int FROM bounds)
    ), details AS (${details})
    SELECT bounds.*, COALESCE((SELECT json_agg(json_build_object(
      'postId',post_id, 'book',book, 'title',title, 'visibility',visibility, 'replies',replies,
      'views',views, 'publishedAt',published_at, 'createdAt',created_at) ORDER BY ${sort}) FROM details),'[]') AS items
    FROM bounds`, [owner, page, PUBLISHED_PAGE_SIZE]);
  for (const item of result.items) {
    const first = item.title?.split(/[\r\n]/, 1)[0].trim() ?? '';
    item.title = first.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1') || first;
  }
  return result;
}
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
  return transaction(db, async client => {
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
    return rowCount ? 201 : 429;
  });
}

export async function deleteReply(db: Pool, board: Board, id: string, reply: string) {
  await db.query(`DELETE FROM ${tables[board]}_replies WHERE comment_id=$1 AND id=$2`, [id, reply]);
}
