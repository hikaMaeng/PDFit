import type { Pool } from 'pg';
import { type Sticker, type StickerCount, type StickerPages } from '../../common/protocol/stickers/index.js';

// Separate placements keep the existing annotations type constraint and older readers intact.
export const stickerSchema = `
  CREATE TABLE IF NOT EXISTS sticker_assets (
    id text PRIMARY KEY, width integer NOT NULL, height integer NOT NULL,
    default_tags text[]
  );
  ALTER TABLE sticker_assets ADD COLUMN IF NOT EXISTS removed boolean NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS sticker_tags (
    sticker_id text PRIMARY KEY, tags text[] NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sticker_placements (
    id text PRIMARY KEY, document_id text NOT NULL, page_index integer NOT NULL CHECK (page_index >= 0),
    type text NOT NULL CHECK (type = 'sticker'), geometry jsonb NOT NULL, style jsonb NOT NULL,
    sticker_id text GENERATED ALWAYS AS (geometry->>'stickerId') STORED NOT NULL REFERENCES sticker_assets(id),
    created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS sticker_book_pages ON sticker_placements(document_id, sticker_id, page_index);
`;

export function postgresStickers(db: Pool) {
  return {
    async list(defaults: Sticker[]): Promise<Sticker[]> {
      const result = await db.query<Sticker>(`SELECT id, width, height, tags FROM (
        SELECT id, width, height FROM sticker_assets WHERE id LIKE 'private-%' AND NOT removed
        UNION ALL SELECT id, width, height FROM jsonb_to_recordset($1::jsonb) AS d(id text,width int,height int)
      ) a LEFT JOIN sticker_tags t ON t.sticker_id=a.id ORDER BY id`, [JSON.stringify(defaults)]);
      const tags = new Map(defaults.map(item => [item.id, item.tags]));
      return result.rows.map(row => ({ ...row, tags: row.tags ?? tags.get(row.id) ?? [] }));
    },
    async register({ id, width, height, tags }: Sticker) {
      if (id.startsWith('private-')) {
        // Upload and tag assignment are one statement. Re-importing without tags preserves the prior selection.
        await db.query(`WITH asset AS (
          INSERT INTO sticker_assets(id,width,height,default_tags) VALUES ($1,$2,$3,'{}')
          ON CONFLICT (id) DO UPDATE SET removed=false RETURNING id
        ) INSERT INTO sticker_tags(sticker_id,tags)
          SELECT id,$4::text[] FROM asset WHERE cardinality($4::text[]) > 0
          ON CONFLICT (sticker_id) DO UPDATE SET tags=excluded.tags`, [id, width, height, tags]);
        return;
      }
      await db.query(`INSERT INTO sticker_assets(id,width,height,default_tags) VALUES ($1,$2,$3,$4)
        ON CONFLICT (id) DO UPDATE SET default_tags=excluded.default_tags
        WHERE sticker_assets.default_tags IS DISTINCT FROM excluded.default_tags`, [id, width, height, tags]);
    },
    // Keep the asset for pages that reference it, including undo in an open reader.
    async remove(id: string) {
      if (!id.startsWith('private-')) return false;
      const result = await db.query('UPDATE sticker_assets SET removed=true WHERE id=$1', [id]);
      return result.rowCount === 1;
    },
    async tag(id: string, tags: string[]) {
      await db.query(`INSERT INTO sticker_tags(sticker_id,tags) VALUES ($1,$2)
        ON CONFLICT (sticker_id) DO UPDATE SET tags=excluded.tags`, [id, tags]);
    },
    async counts(ids: string[]): Promise<StickerCount[]> {
      return (await db.query<StickerCount>(`SELECT document_id AS "documentId", count(*)::int AS count
        FROM sticker_placements WHERE document_id=ANY($1::text[]) GROUP BY document_id`, [ids])).rows;
    },
    async pages(document: string): Promise<StickerPages[]> {
      return (await db.query<StickerPages>(`SELECT p.sticker_id AS id, coalesce(a.width,256) AS width,
        coalesce(a.height,256) AS height, coalesce(t.tags,a.default_tags) AS tags, p.pages, p.count FROM (
          SELECT sticker_id, array_agg(DISTINCT page_index+1 ORDER BY page_index+1) AS pages, count(*)::int AS count
          FROM sticker_placements WHERE document_id=$1 GROUP BY sticker_id
        ) p LEFT JOIN sticker_assets a ON a.id=p.sticker_id LEFT JOIN sticker_tags t USING(sticker_id)`, [document])).rows;
    },
  };
}
