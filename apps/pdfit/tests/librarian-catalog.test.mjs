import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { EmbeddingStore } from '@pdfit/pdfit/server';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { createLibrarianCatalog } from '../dist/server/services/librarianCatalog.js';

test('librarian overlaps independent sources for one term at a time', async () => {
  const reads = [];
  const catalog = createLibrarianCatalog({ query: () => new Promise(resolve => reads.push(resolve)) }, async () => []);
  const result = catalog.topicHits(['alpha', 'beta']);
  assert.equal(reads.length, 4);
  for (const resolve of reads.splice(0).reverse()) resolve({ rows: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 4);
  for (const resolve of reads) resolve({ rows: [] });
  assert.deepEqual(await result, []);
});

const connectionString = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('the librarian reads the shelf, and tag folders keep the order the user gave', { skip: !connectionString }, async () => {
  const schema = 'test_librarian_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  await admin.query('CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema + ',public' });
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-librarian-'));
  try {
    const store = await createPostgresMetadataStore(pool, path.join(root, 'bookmarks'));
    const modified = '2026-01-01T00:00:00.000Z';
    const file = (folder, filename, size) => ({ folder, filename, size, modified_at: modified });
    await store.syncBooks([file('AI', '어텐션 입문.pdf', 100), file('AI', '복사본.pdf', 100), file('AI', 'Graph Theory.pdf', 300), file('수학', 'graph_theory.pdf', 301)]);
    for (const tag of ['가', '나', '다']) await store.addTag('AI', '어텐션 입문.pdf', tag);
    await store.createTagFolder('_묶음');
    for (const tag of ['다', '가', '나']) await store.addTagToTagFolder('_묶음', tag);
    assert.deepEqual((await store.listTagFolders())[0].tags, ['가', '나', '다']);
    assert.equal(await store.orderTagFolder('_묶음', ['다', '가', '나']), 'ordered');
    assert.deepEqual((await store.listTagFolders())[0].tags, ['다', '가', '나']);
    assert.equal(await store.orderTagFolder('_묶음', ['다', '가']), 'stale');
    assert.equal(await store.orderTagFolder('없음', ['다']), 'missing');
    // A tag added later has no place yet and follows the ordered ones.
    await store.addTag('AI', '복사본.pdf', '강');
    await store.addTagToTagFolder('_묶음', '강');
    assert.deepEqual((await store.listTagFolders())[0].tags, ['다', '가', '나', '강']);

    await pool.query(`INSERT INTO book_outlines(folder,filename,entries,source_size,source_modified_at)
      VALUES('AI','어텐션 입문.pdf',$1,100,$2)`, [JSON.stringify([{ key: '0', title: '어텐션 메커니즘', depth: 0, page: 3 }]), modified]);
    await pool.query(`INSERT INTO book_page_ocr_search(folder,filename,page_index,source_size,source_modified_at,body) VALUES
      ('AI','어텐션 입문.pdf',4,100,$1,'트랜스포머는 어텐션을 사용한다'), ('AI','어텐션 입문.pdf',7,100,$1,'다른 주제의 쪽'),
      ('AI','복사본.pdf',0,999,$1,'어텐션 지난 파일')`, [modified]);

    // The place the reader saves is what the librarian reports.
    await store.setViewerState('AI', '복사본.pdf', { page: 9, scale: 1, fitMode: 'none', viewMode: 'single', inverted: false, uiHidden: false, scrollTop: 0 });
    const catalog = createLibrarianCatalog(pool, () => store.listTagFolders());
    assert.deepEqual((await catalog.select({ reading: 'reading' })).books.map(book => [book.filename, book.page]), [['복사본.pdf', 9]]);
    const status = await catalog.status();
    assert.equal(status.books, 4);
    assert.equal(status.untagged, 2);
    assert.equal(status.withoutOutline, 3);
    assert.equal(status.withoutOcr, 3);
    assert.equal(status.withEmbeddings, null);
    assert.deepEqual(status.folders, [{ name: 'AI', books: 3 }, { name: '수학', books: 1 }]);
    assert.deepEqual(status.duplicates.map(group => [group.reason, group.books.map(book => book.filename).sort()]),
      [['size', ['복사본.pdf', '어텐션 입문.pdf']], ['title', ['Graph Theory.pdf', 'graph_theory.pdf']]]);
    assert.equal((await catalog.select({ untagged: true })).total, 2);
    assert.deepEqual((await catalog.select({ tag: '강' })).books.map(book => book.filename), ['복사본.pdf']);
    assert.equal((await catalog.select({ folder: 'AI', reading: 'unread', limit: 1, offset: 1 })).books.length, 1);
    assert.equal((await catalog.select({ title: 'graph theory' })).total, 2);
    const card = await catalog.card({ folder: 'AI', filename: '어텐션 입문.pdf' });
    assert.deepEqual([card.tags.length, card.outlineEntries, card.ocrPages, card.outline[0].page], [3, 1, 2, 3]);
    assert.equal(await catalog.card({ folder: 'AI', filename: '없는 책.pdf' }), null);

    // Meaning search counts a book once it has an indexed page; other scopes hold ids, not JSON.
    await new EmbeddingStore(pool).ensureSchema();
    await pool.query("INSERT INTO embedding_profiles VALUES ('p1','emb_p1','model'); UPDATE embedding_control SET profile = 'p1'");
    const { rows: [source] } = await pool.query(`INSERT INTO embedding_sources(scope, refid) VALUES ('page-ocr', $1) RETURNING id, revision`,
      [JSON.stringify(['AI', '어텐션 입문.pdf', 4])]);
    await pool.query("INSERT INTO embedding_sources(scope, refid) VALUES ('clip-ocr', $1)", [randomUUID()]);
    await pool.query("INSERT INTO embedding_work(profile, source, revision, ready) VALUES ('p1', $1, $2, true)", [source.id, source.revision]);
    await pool.query("INSERT INTO embedding_chunks(profile, source, revision, id, start_pos, end_pos) VALUES ('p1', $1, $2, $3, 0, 5)",
      [source.id, source.revision, randomUUID()]);
    assert.equal((await catalog.status()).withEmbeddings, 1);

    const hits = await catalog.topicHits(['어텐션']);
    assert.ok(hits.some(hit => hit.source === 'title'));
    assert.ok(hits.some(hit => hit.source === 'outline' && hit.page === 3));
    // A word with a particle is found, and text of a replaced file is not.
    assert.deepEqual(hits.filter(hit => hit.source === 'page').map(hit => [hit.filename, hit.page]), [['어텐션 입문.pdf', 5]]);
    assert.deepEqual((await catalog.pages({ folder: 'AI', filename: '어텐션 입문.pdf' }, { terms: ['트랜스포머'], pages: [8] }, 4)).map(page => page.page), [5, 8]);
    assert.deepEqual(await catalog.pages({ folder: 'AI', filename: '어텐션 입문.pdf' }, { terms: ["'); DROP TABLE books;--"], pages: [] }, 4), []);
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
    await rm(root, { recursive: true, force: true });
  }
});
