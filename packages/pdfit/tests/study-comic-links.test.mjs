import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { createComicAiLinks } from '../dist/server/study-comic/comicAiLinks.js';

const database = process.env.PDFIT_TEST_DATABASE_URL;

test('listing no explicit or current comic jobs needs no query', async () => {
  const links = createComicAiLinks({ query: () => assert.fail('unexpected query') });
  assert.deepEqual(await links.list('a', [], false), []);
});

test('comic job listing applies endpoint and import filters after choosing section maxima', { skip: !database }, async () => {
  const client = new Client({ connectionString: database });
  await client.connect();
  try {
    await client.query('BEGIN');
    const schema = 'comic_links_' + randomUUID().replaceAll('-', '');
    await client.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path TO ${schema};
      CREATE TABLE books (folder text, filename text, PRIMARY KEY (folder, filename));
      INSERT INTO books VALUES ('a','1.pdf'), ('b','1.pdf'), ('a','2.pdf')`);
    const links = createComicAiLinks(client);
    await links.ensureSchema();
    const add = async (key, order, { url = 'a', imported = false, folder = 'a', filename = '1.pdf' } = {}) => {
      const id = randomUUID();
      await client.query(`INSERT INTO study_comicai_jobs
        (id, folder, filename, section_key, job_order, url, imported, section, language, source)
        OVERRIDING SYSTEM VALUE VALUES ($1,$2,$3,$4,$5,$6,$7,'{}','ko','test')`,
      [id, folder, filename, key, order, url, imported]);
      return id;
    };
    const old = await add('s', 1);
    const otherUrl = await add('s', 2, { url: 'b' });
    await add('t', 3);
    const imported = await add('t', 4, { imported: true });
    const otherFolder = await add('s', 5, { folder: 'b' });
    const otherBook = await add('s', 6, { filename: '2.pdf' });
    const ids = async (requested, latest) => (await links.list('a', requested, latest)).map(row => row.id);
    assert.deepEqual(await ids([], true), [otherBook, otherFolder]);
    assert.deepEqual(await ids([old, otherUrl, imported, old], false), [imported, old]);
    assert.deepEqual(await ids([old, otherUrl, imported, otherBook], true), [otherBook, otherFolder, imported, old]);
    const ties = [await add('u', 7), await add('u', 7)];
    await add('u', 7, { imported: true });
    const latest = await ids([], true);
    assert.deepEqual(latest.slice(0, 2).sort(), ties.sort());
    assert.deepEqual(latest.slice(2), [otherBook, otherFolder]);

    const { rows } = await client.query(`INSERT INTO study_comicai_jobs
        (id, folder, filename, section_key, job_order, url, section, language, source)
        OVERRIDING SYSTEM VALUE SELECT gen_random_uuid(), 'a', '1.pdf', n::text, n, 'a', '{}', 'ko', 'test'
        FROM generate_series(10, 110) n RETURNING id, job_order`);
    const ordered = rows.sort((a, b) => b.job_order - a.job_order).map(row => row.id);
    assert.deepEqual(await ids([old, imported], true), ordered.slice(0, 100));
    assert.deepEqual(await ids([...ordered].reverse(), false), ordered.slice(0, 100));
  } finally {
    try { await client.query('ROLLBACK'); } finally { await client.end(); }
  }
});
