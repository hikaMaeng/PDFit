import { randomUUID } from 'node:crypto';
import pg from 'pg';

export async function schemaPool(t) {
  const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
  if (!connectionString) throw new Error('Missing test database URL');
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, max: 2, options: '-c search_path=' + schema });
  t.after(async () => {
    try {
      await pool.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await admin.end();
    }
  });
  await admin.query('CREATE SCHEMA ' + schema);
  return pool;
}
