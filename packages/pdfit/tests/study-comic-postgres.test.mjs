import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { Pool } from 'pg';
import { createStudyComicStore, createStudyEducationStore } from '../dist/server/postgres/index.js';

const database = process.env.PDFIT_TEST_DATABASE_URL;

it('preserves published images across draft edits, and stores ordered profiles with multiple photos', { skip: !database }, async () => {
  const schema = `study_comic_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: database });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  try {
    await pool.query('CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY (folder, filename))');
    await pool.query('INSERT INTO books VALUES ($1, $2)', ['test', 'book.pdf']);
    const comic = createStudyComicStore(pool);
    const education = createStudyEducationStore(pool);
    await Promise.all([comic.ensureSchema(), education.ensureSchema()]);
    const first = await education.get();
    assert.deepEqual(first.characters.slice(0, 2).map(({ name }) => name), ['아스나', '키리토']);
    const newId = await education.saveCharacter({ name: 'Test actor', importance: 101, persona: 'Learner', appearance: '' });
    const one = await education.addPhoto(newId, Buffer.from([1]));
    const two = await education.addPhoto(newId, Buffer.from([2]));
    assert.deepEqual((await education.get()).characters[0].photos, [one, two]);
    assert.deepEqual(await education.photo(newId, two), Buffer.from([2]));
    await education.setBackground('New world');
    await education.ensureSchema();
    assert.equal((await education.get()).background, 'New world');
    assert.equal((await education.get()).characters.length, first.characters.length + 1);
    assert.equal(await education.removePhoto(first.characters[0].id, one), false);
    assert.equal(await education.removeCharacter(newId), true);
    assert.equal(await education.photo(newId, two), null);

    const book = { folder: 'test', filename: 'book.pdf', key: '0' };
    const story = { title: 'Original', characters: [], background: '', panels: [] };
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x5c, 0x00]);
    const revOne = await comic.save(book, null, 'source', story);
    assert.deepEqual(await comic.publishedSections(book), []);
    assert.equal(await comic.save(book, null, 'source', story), null);
    const publishedRev = await comic.save(book, revOne, 'source', story, { storyboard: story, images: [pngBytes] });
    assert.deepEqual(await comic.publishedSections(book), [book.key]);
    assert.deepEqual(await comic.publishedSections({ ...book, filename: 'other.pdf' }), []);
    assert.deepEqual(await comic.image(book, publishedRev, 0), pngBytes);
    const edited = { ...story, title: 'Edited' };
    const revision = await comic.save(book, publishedRev, 'new-source', edited);
    const record = await comic.get(book);
    assert.equal(record.draft.title, 'Edited');
    assert.equal(record.published.title, 'Original');
    assert.equal(record.publishedSource, 'source');
    assert.deepEqual(await comic.image(book, revision, 0), pngBytes);
    assert.equal(await comic.remove(book, publishedRev), false);
    assert.equal(await comic.remove(book, revision), true);
    assert.equal(await comic.get(book), null);
    assert.deepEqual(await comic.publishedSections(book), []);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
