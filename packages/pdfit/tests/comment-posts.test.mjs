import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createPostgresBookComments, bookCommentsSchema } from '../dist/server/postgres/bookComments.js';
import { addReply, configurePost, deleteReply, driveCommentSchema, postBoard, readThread, validSettings } from '../dist/server/postgres/commentPosts.js';
import { LIBRARY_BOARD, parseBookComment } from '../dist/common/protocol/book-comments/index.js';
import { schemaPool } from './fixtures/schemaPool.mjs';
import { listPublications, removePublication, recordPostView, publicationSchema } from '../dist/server/postgres/commentPosts.js';
import { pageNumbers, PublishedComments } from '../dist/front/model/publishedComments.js';

test('publication pages show up to five consecutive numbers and ignore stale requests', async t => {
  assert.deepEqual(pageNumbers(1, 9), [1,2,3,4,5]);
  assert.deepEqual(pageNumbers(5, 9), [3,4,5,6,7]);
  assert.deepEqual(pageNumbers(8, 9), [5,6,7,8,9]);
  assert.deepEqual(pageNumbers(2, 2), [1,2]);
  const model = new PublishedComments();
  const pending = [];
  t.mock.method(globalThis, 'fetch', url => new Promise(resolve => pending.push({url, resolve})));
  const first = model.load(3);
  const sorted = model.load(1, 'oldest');
  assert.match(pending[1].url, /page=1&order=oldest/);
  pending[1].resolve(Response.json({page:1, total:81, items:[]}));
  await sorted;
  pending[0].resolve(Response.json({page:3, total:50, items:[]}));
  await first;
  assert.equal(model.pages, 9);
  assert.equal(model.result.page, 1);
});

test('combined publications are scoped, sorted and revoked by link with the original intact',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const pool = await schemaPool(t);
    const mount = randomUUID(), account = randomUUID();
    await pool.query(`
      CREATE TABLE books(folder text, filename text, available boolean default true, PRIMARY KEY(folder,filename));
      CREATE TABLE schema_migrations(id text primary key);
      INSERT INTO schema_migrations VALUES ('book-file-relocation-v1');
      INSERT INTO books(folder,filename) VALUES ('F','a.pdf');
      ${bookCommentsSchema}
      CREATE TABLE free_drive_book_details (folder text, filename text, owner text);
      CREATE TABLE free_drive_mounts (owner text, id uuid, account_id uuid);
      CREATE TABLE free_drive_entries (owner text, mount_id uuid, id text, name text, kind text);
      INSERT INTO free_drive_mounts VALUES ('mine','${mount}','${account}');
      INSERT INTO free_drive_entries VALUES ('mine','${mount}','file','drive.pdf','pdf');
      INSERT INTO free_drive_book_details VALUES ('mine:${account}','file','mine');
      CREATE TABLE free_drive_book_comments (LIKE book_comments INCLUDING ALL);
      ${driveCommentSchema}
      ${publicationSchema}
      INSERT INTO library_comments(id,body) SELECT gen_random_uuid(), 'draft' FROM generate_series(1,2);
    `);
    const list = (owner='mine', page=1, order='latest') => listPublications(pool, owner, page, order);
    assert.deepEqual(await list(), {items:[], total:0, page:1});
    const links = [];
    for (let i=0; i<11; i++) {
      const id = randomUUID();
      const [board, table, folder, filename] = i === 0 ? ['drive','free_drive_book_comments','mine:'+account,'file']
        : i === 1 ? ['book','book_comments','F','a.pdf'] : ['library','library_comments','F','a.pdf'];
      await pool.query(`INSERT INTO ${table}(id,folder,filename,body) VALUES ($1,$2,$3,$4)`,
        [id,folder,filename,'## **Note '+i+'**\nnext line']);
      await configurePost(pool, board, id, 'private','anyone',null);
      const { rows:[row] } = await pool.query(`UPDATE ${table}_posts SET published_at=current_date-20+$1::int
        WHERE comment_id=$2 RETURNING post_id`, [i,id]);
      links.push({board,id:row.post_id,viaLink:true,audience:'guest',comment:id});
    }
    const oldest = await list('mine',1,'oldest');
    assert.equal(oldest.total,11);
    assert.equal(oldest.items.length,10);
    assert.deepEqual(oldest.items[0].book,{folder:mount,filename:'drive.pdf',freeDrive:true,driveFileId:'file'});
    assert.deepEqual(oldest.items[1].book,{folder:'F',filename:'a.pdf'});
    assert.equal(oldest.items[2].book,null);
    assert.equal(oldest.items[0].title,'Note 0');
    assert.equal((await list('other')).total,10);
    assert.equal(await removePublication(pool,'other',links[0].id),false);
    assert.equal((await list('mine',2)).items[0].postId,links[0].id);
    const last = links[10];
    assert.equal(await recordPostView(pool,last),false);
    assert.equal(await recordPostView(pool,{...last,viaLink:false,audience:'owner'}),false);
    const member = {...last,audience:'member'};
    await Promise.all(Array.from({length:5}, () => recordPostView(pool,member)));
    await addReply(pool, member,'reply');
    await configurePost(pool,'library',last.comment,'public','members',last.id);
    assert.equal(await recordPostView(pool,last),true);
    const item = (await list()).items[0];
    assert.equal(item.postId,last.id);
    assert.equal(item.replies,1);
    assert.equal(item.views,6);
    assert.equal(item.visibility,'public');
    assert.equal(item.publishedAt,(await list('mine',2,'oldest')).items[0].publishedAt);
    assert.equal(await removePublication(pool,'',last.id),true);
    assert.equal((await readThread(pool,member)).status,404);
    assert.equal(await recordPostView(pool,member),false);
    assert.equal((await list('mine',2)).page,1);
    await configurePost(pool,'library',last.comment,'public','anyone',null);
    assert.equal(await removePublication(pool,'',last.id),false);
    assert.equal(await configurePost(pool,'library',last.comment,'off','none',last.id),false);
    assert.equal(await configurePost(pool,'library',last.comment,'off','none',null),false);
    const fresh = (await list()).items[0];
    assert.notEqual(fresh.postId,last.id);
    assert.equal(fresh.title,'Note 10');
    assert.equal(fresh.views,0);
    assert.equal(fresh.replies,0);
    assert.equal(await removePublication(pool,'mine',links[0].id),true);
    await pool.query(`UPDATE library_comments SET body='', images='[{"name":"diagram.png"}]',
      created_at=current_date-30 WHERE id=$1`,[last.comment]);
    await pool.query('UPDATE library_comments_posts SET published_at=NULL WHERE comment_id=$1',[last.comment]);
    const legacy = (await list('mine',1,'oldest')).items[0];
    assert.equal(legacy.title,'diagram.png');
    assert.equal(legacy.publishedAt,null);
    assert.equal(legacy.postId,fresh.postId);
    assert.equal(await removePublication(pool,'',links[1].id),true);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM book_comments')).rows[0].n,1);
  });

test('invalid post settings and malformed link identifiers fail closed', () => {
  assert.equal(validSettings('private','members'), true);
  assert.equal(validSettings('private','public'), false);
  assert.equal(validSettings('friends','none'), false);
  assert.equal(postBoard('not-an-id'), undefined);
});

test('library, book and Drive posts enforce the same reply, revocation and attachment rules',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const pool = await schemaPool(t);
    await pool.query(`
      CREATE TABLE books(folder text,filename text,available boolean default true,PRIMARY KEY(folder,filename));
      CREATE TABLE schema_migrations(id text primary key);
      INSERT INTO schema_migrations VALUES ('book-file-relocation-v1');
      INSERT INTO books(folder,filename) VALUES ('F','a.pdf');
      ${bookCommentsSchema}
      CREATE TABLE free_drive_book_details AS TABLE books;
      CREATE TABLE free_drive_book_comments (LIKE book_comments INCLUDING ALL);
      ${driveCommentSchema}
    `);
    const book = { folder:'F', filename:'a.pdf' };
    for (const [board,source] of [['library','library'],['book','local'],['drive','free-drive']]) {
      const store = createPostgresBookComments(pool, source);
      const key = board === 'library' ? LIBRARY_BOARD : book;
      const id = randomUUID(), imageId = randomUUID();
      const saved = await store.createBookComment(key, { id, body:'note', images:[
        {id:imageId,name:'private.png',mimeType:'image/png',data:Buffer.from('image')} ] });
      assert.equal(saved.body,'note');
      assert.equal((await store.listBookComments(key,1)).total,1);
      assert.equal((await store.readBookCommentImage(key,id,imageId)).data.toString(),'image');
      if (board === 'library') {
        assert.equal(saved.referenceBook, undefined);
        const edited = await store.updateBookComment(key,{id,body:'linked',referenceBook:book,referencePages:[2]});
        assert.equal(parseBookComment(edited).referenceBook.filename,'a.pdf');
        assert.equal((await store.readBookComment(key,id)).referencePages[0],2);
        assert.equal(await store.createBookComment(key,{id:randomUUID(),body:'missing',referenceBook:{...book,filename:'missing.pdf'}}),null);
        assert.equal((await store.updateBookComment(key,{id,body:'note',referenceBook:null})).referenceBook,undefined);
      }
      const owner = { board, id, viaLink:false, audience:'owner' };
      const settings = () => readThread(pool,owner).then(result=>result.data);
      const set = async (visibility,policy) => configurePost(pool,board,id,visibility,policy,(await settings()).postId);
      const summary = async () => parseBookComment((await store.listBookComments(key, 1)).comments[0]).discussion;
      assert.deepEqual(await summary(), { visibility: 'off', count: 0 });
      assert.equal((await settings()).postId,null);
      assert.equal(await set('public','anyone'),true);
      const postId = (await settings()).postId;
      assert.equal(postBoard(postId),board);
      const guest = {board,id:postId,viaLink:true,audience:'guest'};
      const member = {...guest,audience:'member'};
      const {data} = await readThread(pool,guest);
      assert.equal(data.body,'note');
      assert.deepEqual(data.images,[imageId]);
      assert.equal(JSON.stringify(data).includes('private.png'),false);
      assert.equal((await readThread(pool,guest,imageId)).image.bytes.toString(),'image');
      assert.equal(await addReply(pool,guest,'  '),400);
      assert.equal(await addReply(pool,guest,'hello'),201);
      assert.deepEqual(await summary(), { visibility: 'public', count: 1 });
      assert.deepEqual((await store.readBookComment(key, id)).discussion, await summary());
      assert.equal((await settings()).replies[0].author,'guest');
      await set('private','anyone');
      assert.equal((await settings()).postId,postId);
      assert.equal((await readThread(pool,guest)).status,401);
      assert.equal((await readThread(pool,guest,imageId)).status,401);
      assert.equal(await addReply(pool,guest,'denied'),401);
      assert.equal((await readThread(pool,member)).status,200);
      await set('public','members');
      assert.equal(await addReply(pool,guest,'denied'),401);
      assert.equal(await addReply(pool,member,'member'),201);
      await set('public','none');
      assert.equal((await readThread(pool,guest)).data.replies.length,0);
      assert.equal(await addReply(pool,member,'denied'),403);
      const replies = (await settings()).replies;
      assert.equal(replies.length,2);
      await deleteReply(pool,board,id,replies[0].id);
      await set('off','members');
      assert.equal((await settings()).replies.length,0);
      assert.equal(await addReply(pool,owner,'own'),201);
      await set('off','anyone');
      assert.equal((await settings()).replies.length,1);
      assert.equal((await readThread(pool,member)).status,404);
      await set('public','anyone');
      assert.notEqual((await settings()).postId,postId);
      assert.equal((await readThread(pool,guest,imageId)).status,404);
      const current = {...guest,id:(await settings()).postId};
      await store.deleteBookComment(key,id);
      assert.equal((await readThread(pool,current)).status,404);
    }
  });
