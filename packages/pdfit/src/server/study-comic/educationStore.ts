import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { EducationCharacter, EducationCharacterInput, EducationSettings } from '../../common/protocol/study-comic/index.js';
import { DEFAULT_EDUCATION_BACKGROUND, DEFAULT_EDUCATION_CHARACTERS } from './personas.js';
import { createEducationLibraryStore } from './educationLibraryStore.js';

export function createStudyEducationStore(db: Pool) {
  const library = createEducationLibraryStore(db);
  return {
    library,
    async ensureSchema() {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query(`
          CREATE TABLE IF NOT EXISTS study_education (
            singleton BOOLEAN PRIMARY KEY CHECK (singleton), background TEXT NOT NULL
          );
          ALTER TABLE study_education ADD COLUMN IF NOT EXISTS comicai_url TEXT NOT NULL DEFAULT '';
          CREATE TABLE IF NOT EXISTS study_characters (
            id UUID PRIMARY KEY, position BIGSERIAL UNIQUE, name TEXT NOT NULL, persona TEXT NOT NULL,
            appearance TEXT NOT NULL, importance BIGINT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS study_character_photos (
            id UUID PRIMARY KEY, position BIGSERIAL UNIQUE,
            character_id UUID NOT NULL REFERENCES study_characters(id) ON DELETE CASCADE, photo BYTEA NOT NULL
          );
          CREATE INDEX IF NOT EXISTS study_character_photos_character ON study_character_photos(character_id, position)
        `);
        await library.ensureSchema(client);
        const seeded = await client.query(`INSERT INTO study_education (singleton, background)
          VALUES (TRUE, $1) ON CONFLICT DO NOTHING`, [DEFAULT_EDUCATION_BACKGROUND]);
        if (seeded.rowCount) {
          for (const { name, persona, appearance, importance } of DEFAULT_EDUCATION_CHARACTERS) {
            await client.query(`INSERT INTO study_characters (id, name, persona, appearance, importance) VALUES ($1, $2, $3, $4, $5)`,
              [randomUUID(), name, persona, appearance, importance]);
          }
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async get(): Promise<EducationSettings> {
      const { rows: [row] } = await db.query<{ background: string; characters: EducationCharacter[] }>(`
        SELECT background, COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', c.id, 'name', c.name, 'persona', c.persona, 'appearance', c.appearance, 'importance', c.importance,
          'photos', COALESCE((SELECT jsonb_agg(p.id ORDER BY p.position) FROM study_character_photos p WHERE p.character_id = c.id), '[]')
        ) ORDER BY c.importance DESC, c.position) FROM study_characters c), '[]') AS characters
        FROM study_education WHERE singleton`);
      return row;
    },
    async comicAiUrl(): Promise<string> {
      const { rows } = await db.query<{ comicai_url: string }>('SELECT comicai_url FROM study_education WHERE singleton');
      return rows[0]?.comicai_url ?? '';
    },
    async setComicAiUrl(url: string) {
      await db.query('UPDATE study_education SET comicai_url = $1 WHERE singleton', [url]);
    },
    async setBackground(background: string) {
      await db.query('UPDATE study_education SET background = $1 WHERE singleton', [background]);
    },
    async saveCharacter(input: EducationCharacterInput, id?: string) {
      const { name, persona, appearance, importance } = input;
      const values = [id ?? randomUUID(), name, persona, appearance, importance];
      const result = id
        ? await db.query('UPDATE study_characters SET name = $2, persona = $3, appearance = $4, importance = $5 WHERE id = $1', values)
        : await db.query('INSERT INTO study_characters (id, name, persona, appearance, importance) VALUES ($1, $2, $3, $4, $5)', values);
      return result.rowCount ? values[0] : null;
    },
    async removeCharacter(id: string) {
      return (await db.query('DELETE FROM study_characters WHERE id = $1', [id])).rowCount === 1;
    },
    async addPhoto(id: string, photo: Buffer) {
      const photoId = randomUUID();
      const result = await db.query(`INSERT INTO study_character_photos (id, character_id, photo)
        SELECT $1, id, $3 FROM study_characters WHERE id = $2`, [photoId, id, photo]);
      return result.rowCount ? photoId : null;
    },
    async photo(character: string, id: string) {
      const { rows } = await db.query<{ photo: Buffer }>('SELECT photo FROM study_character_photos WHERE character_id = $1 AND id = $2', [character, id]);
      return rows[0]?.photo ?? null;
    },
    async removePhoto(character: string, id: string) {
      return (await db.query('DELETE FROM study_character_photos WHERE character_id = $1 AND id = $2', [character, id])).rowCount === 1;
    },
  };
}

export type StudyEducationStore = ReturnType<typeof createStudyEducationStore>;
