import path from 'node:path';
import type { Pool } from 'pg';
import { createFreeDriveStore, EmbeddingStore } from '@pdfit/pdfit/server';
import { createPostgresMetadataStore, createStudyComicStore, createStudyEducationStore } from '@pdfit/pdfit/server/postgres';
import { initializeBookSharingAccount } from '../book-sharing/schema.js';
import { PostgresSettingsStore } from '../services/settingsStore.js';

export async function initializeAccountSchema(pool: Pool, assetsRoot: string): Promise<void> {
  await pool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS vector;');
  const language = await pool.query("SELECT 1 FROM pg_available_extensions WHERE name = 'textsearch_ko'");
  if (language.rowCount) await pool.query('CREATE EXTENSION IF NOT EXISTS textsearch_ko');
  await createPostgresMetadataStore(pool, path.join(assetsRoot, 'bookmarks'));
  await Promise.all([
    initializeBookSharingAccount(pool),
    new PostgresSettingsStore(pool).ensureSchema(),
    createStudyComicStore(pool).ensureSchema(),
    createStudyEducationStore(pool).ensureSchema(),
    new EmbeddingStore(pool).ensureSchema(),
    createFreeDriveStore(pool).ensureSchema(),
  ]);
}
