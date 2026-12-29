import type { Pool, PoolClient } from 'pg';
import { distinctTagColor, type BookTagChange } from '../../shared/index.js';
import { bookWrite } from './retirement.js';

async function addTag(client: PoolClient, folder: string, filename: string, tag: string): Promise<void> {
  const colors = await client.query('SELECT color FROM tags');
  const color = distinctTagColor(tag, colors.rows.map((row) => String(row.color)));
  await client.query('INSERT INTO tags (name, color) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [tag, color]);
  const tagRow = await client.query('SELECT id FROM tags WHERE name = $1', [tag]);
  if (!tagRow.rows[0]) throw new Error('Tag was not created.');
  await client.query(`
    INSERT INTO book_tags (folder, filename, tag_id)
    VALUES ($1, $2, $3)
    ON CONFLICT (folder, filename, tag_id) DO NOTHING
  `, [folder, filename, (tagRow.rows[0] as { id: string }).id]);
}

async function removeTag(client: PoolClient, folder: string, filename: string, tag: string): Promise<void> {
  await client.query(`
    DELETE FROM book_tags
    WHERE folder = $1 AND filename = $2
      AND tag_id = (SELECT id FROM tags WHERE name = $3)
  `, [folder, filename, tag]);
}

// Classification happens without a connection. A manual edit made in the
// meantime takes precedence over a suggestion based on an older tag set.
export function changeBookTags(db: Pool, folder: string, filename: string, change: BookTagChange) {
  return bookWrite(db, folder, filename, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 422))', [JSON.stringify([folder, filename])]);
    if (change.expected) {
      const { rows } = await client.query<{ name: string }>(`
        SELECT t.name FROM book_tags bt JOIN tags t ON t.id=bt.tag_id
        WHERE bt.folder=$1 AND bt.filename=$2 FOR UPDATE OF bt
      `, [folder, filename]);
      const expected = new Set(change.expected);
      if (rows.length !== expected.size || rows.some(row => !expected.has(row.name))) {
        throw Object.assign(new Error('Book tags changed during classification.'), { status: 409, statusCode: 409 });
      }
    }
    for (const name of [...change.addedTags].sort()) await addTag(client, folder, filename, name);
    for (const name of change.removedTags) await removeTag(client, folder, filename, name);
  });
}
