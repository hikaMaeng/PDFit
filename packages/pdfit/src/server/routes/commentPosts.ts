import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { BOOK_COMMENT_ID } from '../../common/protocol/book-comments/index.js';
import { createPostgresBookComments } from '../postgres/bookComments.js';
import { addReply, configurePost, deleteReply, readThread, recordPostView, validSettings,
  type Board, type ThreadTarget } from '../postgres/commentPosts.js';
import { createBookCommentsRouter } from './bookComments.js';

export async function serveCommentPost(db: Pool, target: ThreadTarget, image: string | undefined, req: Request, res: Response) {
  if (!target.viaLink || (image && !BOOK_COMMENT_ID.test(image))) return false;
  if (req.method === 'POST') {
    if (req.body?.view === true && !image) {
      if (!await recordPostView(db, target)) return false;
      res.status(204).end();
      return true;
    }
    const status = await addReply(db, target, req.body?.body);
    if (status === 404) return false;
    res.status(status).end();
    return true;
  }
  const result = await readThread(db, target, image);
  if (result.status === 404) return false;
  if (result.image) res.type(result.image.mime).send(result.image.bytes);
  else res.status(result.status).json(result.data);
  return true;
}

export function createThreadRouter(db: Pool, board: Board, authorize?: (req: Request, id: string) => Promise<boolean>) {
  const router = Router();
  router.all('/:id', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    void (async () => {
      const { id } = req.params;
      if (!BOOK_COMMENT_ID.test(id) || (authorize && !await authorize(req, id))) { res.sendStatus(404); return; }
      const target: ThreadTarget = { board, id, viaLink: false, audience: 'owner' };
      if (req.method === 'PUT') {
        const { visibility, policy, postId = null } = req.body ?? {};
        if (!validSettings(visibility, policy) ||
            (postId !== null && (typeof postId !== 'string' || !BOOK_COMMENT_ID.test(postId)))) {
          res.sendStatus(400);
          return;
        }
        if (!await configurePost(db, board, id, visibility, policy, postId)) { res.sendStatus(404); return; }
      } else if (req.method === 'POST') {
        const status = await addReply(db, target, req.body?.body);
        if (status !== 201) { res.status(status).end(); return; }
      } else if (req.method === 'DELETE') {
        const reply = req.query.reply;
        if (typeof reply !== 'string' || !BOOK_COMMENT_ID.test(reply)) { res.sendStatus(400); return; }
        await deleteReply(db, board, id, reply);
      } else if (req.method !== 'GET') { res.sendStatus(405); return; }
      const result = await readThread(db, target);
      res.status(result.status).json(result.data);
    })().catch(next);
  });
  return router;
}

export function createLibraryCommentsRouter(db: Pool) {
  const router = Router();
  router.use('/thread', createThreadRouter(db, 'library'));
  router.use('/book-thread', createThreadRouter(db, 'book'));
  router.get('/assets', (req, res, next) => {
    const { kind, q = '' } = req.query;
    if (typeof q !== 'string' || q.length > 200 || q.includes('\0')) { res.sendStatus(400); return; }
    const sql = kind === 'book' ? `SELECT folder, filename FROM books WHERE available
      AND strpos(lower(folder||'/'||filename),lower($1))>0 ORDER BY registered_at DESC NULLS LAST, filename`
      : kind === 'clip' ? `SELECT b.filename, b.image_path AS path, b.page_index+1 AS page, b.comment AS body FROM bookmarks b
        JOIN books USING (folder,filename) WHERE available AND strpos(lower(b.filename||' '||coalesce(b.comment,'')),lower($1))>0 ORDER BY b.created_at DESC`
      : kind === 'comment' ? `SELECT id, filename, body, created_at, images->0->>'id' AS image, folder, library FROM (
          SELECT id,filename,folder,body,created_at,images,true AS library FROM library_comments UNION ALL
          SELECT id,filename,folder,body,created_at,images,false FROM book_comments
        ) c WHERE strpos(lower(coalesce(filename,'')||' '||body),lower($1))>0 ORDER BY created_at DESC` : null;
    if (!sql) { res.sendStatus(400); return; }
    void db.query(sql + ' LIMIT 40', [q]).then(({ rows }) => {
      res.set('Cache-Control','private, no-store').json(rows);
    }).catch(next);
  });
  router.use(createBookCommentsRouter({ bookComments: createPostgresBookComments(db, 'library') }, undefined, true));
  return router;
}
