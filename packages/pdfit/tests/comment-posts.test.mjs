import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createPostgresBookComments, bookCommentsSchema } from '../dist/server/postgres/bookComments.js';
import { addReply, configurePost, deleteReply, driveCommentSchema, postBoard, readThread, validSettings } from '../dist/server/postgres/commentPosts.js';
import { LIBRARY_BOARD, parseBookComment } from '../dist/common/protocol/book-comments/index.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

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
      const set = (visibility,policy) => configurePost(pool,board,id,visibility,policy);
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
      assert.equal(await addReply(pool,owner,'own'),201);
      assert.equal((await readThread(pool,member)).status,404);
      await set('public','anyone');
      assert.notEqual((await settings()).postId,postId);
      assert.equal((await readThread(pool,guest,imageId)).status,404);
      const current = {...guest,id:(await settings()).postId};
      await store.deleteBookComment(key,id);
      assert.equal((await readThread(pool,current)).status,404);
    }
  });
