import { driveCommentSchema } from '../postgres/commentPosts.js';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import sharp from 'sharp';
import type { BookmarkRecord, CreateBookmarkRequest, UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { FREE_DRIVE_PATH, freeDriveBookPath, type DriveBookChange, type DriveBookCollection, type DriveBookDetails, type DriveEntry } from '../../common/protocol/free-drive/index.js';
import { DriveRouteError } from './drive.js';
import { distinctTagColor } from '../../shared/tagColor.js';

export const drivePositionSchema = `
  ALTER TABLE free_drive_book_details ADD COLUMN IF NOT EXISTS last_page integer;
  ALTER TABLE free_drive_book_details ADD COLUMN IF NOT EXISTS last_page_at timestamptz;
  ALTER TABLE free_drive_book_details ADD COLUMN IF NOT EXISTS show_indicators boolean;
  ALTER TABLE free_drive_book_details ADD COLUMN IF NOT EXISTS indicators_at timestamptz;
  CREATE INDEX IF NOT EXISTS free_drive_positions ON free_drive_book_details(filename,last_page_at DESC)
    WHERE last_page IS NOT NULL;
`;

export const driveBookDetailsSchema = `
  CREATE TABLE IF NOT EXISTS free_drive_book_details (
    folder text NOT NULL, filename text NOT NULL,
    owner text NOT NULL, account_id uuid NOT NULL,
    favorite boolean NOT NULL DEFAULT false, tags text[] NOT NULL DEFAULT '{}',
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(owner,account_id) REFERENCES free_drive_accounts(owner,id) ON DELETE CASCADE
  );
  ${drivePositionSchema}
  CREATE INDEX IF NOT EXISTS free_drive_book_details_account ON free_drive_book_details(owner,account_id);
  CREATE TABLE IF NOT EXISTS free_drive_book_tags (
    folder text NOT NULL, filename text NOT NULL, tag_id bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY(folder,filename,tag_id),
    FOREIGN KEY(folder,filename) REFERENCES free_drive_book_details(folder,filename) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS free_drive_tags_by_tag ON free_drive_book_tags(tag_id,folder,filename);
  DO $$
  BEGIN
    INSERT INTO schema_migrations(id) VALUES ('free-drive-shared-tags-v1') ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO tags(name) SELECT DISTINCT unnest(tags) FROM free_drive_book_details ON CONFLICT(name) DO NOTHING;
      INSERT INTO free_drive_book_tags(folder,filename,tag_id)
        SELECT detail.folder,detail.filename,tag.id
        FROM free_drive_book_details detail JOIN tags tag ON tag.name=ANY(detail.tags)
        ON CONFLICT DO NOTHING;
    END IF;
  END $$;
  CREATE TABLE IF NOT EXISTS free_drive_book_comments (
    id uuid PRIMARY KEY, folder text NOT NULL, filename text NOT NULL,
    body text NOT NULL CHECK (length(body) <= 10000),
    images jsonb NOT NULL DEFAULT '[]', reference_pages int[],
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(folder,filename) REFERENCES free_drive_book_details(folder,filename) ON DELETE CASCADE
  );
  ALTER TABLE free_drive_book_comments ADD COLUMN IF NOT EXISTS quiz jsonb;
  ALTER TABLE free_drive_book_comments ADD COLUMN IF NOT EXISTS source text;
  ${driveCommentSchema}
  CREATE INDEX IF NOT EXISTS free_drive_comment_pages ON free_drive_book_comments(folder,filename,created_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS free_drive_book_clips (
    folder text NOT NULL, filename text NOT NULL, id uuid NOT NULL,
    page_index int NOT NULL, rect jsonb NOT NULL,
    border_color text NOT NULL, fill_color text, fill_opacity double precision NOT NULL, comment text,
    image bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(folder,filename,id),
    FOREIGN KEY(folder,filename) REFERENCES free_drive_book_details(folder,filename) ON DELETE CASCADE
  );
`;

export interface DriveBookKey {
  folder: string;
  filename: string;
  owner: string;
  accountId: string;
  mountId: string;
  name: string;
}
type ClipRow = Pick<BookmarkRecord, 'id' | 'pageIndex' | 'rect' | 'borderColor' | 'fillColor' | 'fillOpacity' | 'comment'>
  & { createdAt: Date; updatedAt: Date };
const clipColumns = `id,page_index AS "pageIndex",rect,border_color AS "borderColor",fill_color AS "fillColor",
  fill_opacity AS "fillOpacity",comment,created_at AS "createdAt",updated_at AS "updatedAt"`;
const record = (key: DriveBookKey, row: ClipRow): BookmarkRecord => ({
  ...row, folder: key.mountId, filename: key.name,
  createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), imageMimeType: 'image/jpeg',
  imageUrl: FREE_DRIVE_PATH + freeDriveBookPath(key.mountId, key.filename) + '/clips/' + row.id + '/image',
});

export const freeDriveTagNames = (folder: string, filename: string) => `ARRAY(
  SELECT tag.name FROM free_drive_book_tags assignment JOIN tags tag ON tag.id=assignment.tag_id
  WHERE (assignment.folder,assignment.filename)=(${folder},${filename}) ORDER BY tag.name
)`;

async function clipJpeg(data: string) {
  try {
    return await sharp(Buffer.from(data.replace(/^data:[^,]+,/, ''), 'base64'), {
      limitInputPixels: 24_000_000,
    }).jpeg({ quality: 90 }).toBuffer();
  } catch { throw new DriveRouteError(400); }
}

export function createDriveBookDetails(pool: Pool) {
  return {
    async collection(owner: string, collection: DriveBookCollection, tag?: string) {
      const { rows } = await pool.query<DriveEntry>(`
        SELECT DISTINCT ON (detail.folder,detail.filename)
          entry.id,entry.name,entry.kind,entry.size::double precision,entry.modified_at AS "modifiedAt",
          entry.parent_id AS "parentId",COALESCE(parent.name,mount.name) AS "parentName",mount.id AS "mountId",
          jsonb_build_object('favorite',detail.favorite,'tags',assigned.names,'clipCount',clips.total) AS details
        FROM free_drive_book_details detail
        JOIN free_drive_mounts mount ON (mount.owner,mount.account_id)=(detail.owner,detail.account_id)
        JOIN free_drive_entries entry ON (entry.owner,entry.mount_id,entry.id)=(mount.owner,mount.id,detail.filename) AND entry.kind='pdf'
        LEFT JOIN free_drive_entries parent ON (parent.owner,parent.mount_id,parent.id)=(entry.owner,entry.mount_id,entry.parent_id)
        CROSS JOIN LATERAL (SELECT count(*)::int AS total FROM free_drive_book_clips clip
          WHERE (clip.folder,clip.filename)=(detail.folder,detail.filename)) clips
        CROSS JOIN LATERAL (SELECT ${freeDriveTagNames('detail.folder', 'detail.filename')} AS names) assigned
        WHERE detail.owner=$1
          AND CASE $2 WHEN 'favorites' THEN detail.favorite WHEN 'tags' THEN cardinality(assigned.names)>0 ELSE clips.total>0 END
          AND ($3::text IS NULL OR $3=ANY(assigned.names))
        ORDER BY detail.folder,detail.filename,mount.id`, [owner, collection, tag ?? null]);
      return rows.map((row) => ({
        ...row, size: row.size ?? undefined, modifiedAt: row.modifiedAt ?? undefined, parentId: row.parentId ?? undefined,
      }));
    },
    async tagSummaries(owner: string) {
      return (await pool.query<{ id: string; name: string; color: string; icon: string; bookCount: number }>(`
        SELECT tag.id::text,tag.name,tag.color,tag.icon,count(*)::int AS "bookCount"
        FROM free_drive_book_tags assignment JOIN tags tag ON tag.id=assignment.tag_id
        JOIN free_drive_book_details detail USING(folder,filename)
        WHERE detail.owner=$1 AND EXISTS(
          SELECT 1 FROM free_drive_mounts mount JOIN free_drive_entries entry
            ON (entry.owner,entry.mount_id)=(mount.owner,mount.id) AND entry.id=detail.filename AND entry.kind='pdf'
          WHERE (mount.owner,mount.account_id)=(detail.owner,detail.account_id)
        ) GROUP BY tag.id ORDER BY tag.name`, [owner])).rows;
    },
    async keys(owner: string, books: Array<{ mountId: string; fileId: string }>) {
      const { rows } = await pool.query<DriveBookKey | { folder: null }>(`
        SELECT mount.owner || ':' || mount.account_id AS folder, entry.id AS filename,
          mount.owner, mount.account_id AS "accountId", mount.id AS "mountId", entry.name
        FROM unnest($2::uuid[],$3::text[]) WITH ORDINALITY AS input(mount_id,file_id,position)
        LEFT JOIN free_drive_mounts mount ON mount.owner=$1 AND mount.id=input.mount_id
        LEFT JOIN free_drive_entries entry ON entry.owner=mount.owner AND entry.mount_id=mount.id
          AND entry.id=input.file_id AND entry.kind='pdf'
        ORDER BY input.position`, [owner, books.map((book) => book.mountId), books.map((book) => book.fileId)]);
      return rows.map((row) => row.folder && 'filename' in row && row.filename ? row : null);
    },
    async ensure(key: DriveBookKey) {
      await pool.query(`
        INSERT INTO free_drive_book_details(folder,filename,owner,account_id)
        SELECT $1,$2,owner,id FROM free_drive_accounts WHERE (owner,id)=($3,$4)
        ON CONFLICT(folder,filename) DO NOTHING`, [key.folder, key.filename, key.owner, key.accountId]);
    },
    // Mount IDs and account row IDs are browser-specific. Only the verified Google
    // subject and file ID are stable across mounts in this PDFit account database.
    async position(key: DriveBookKey) {
      // A different browser may have changed the eye without turning a page.
      const { rows } = await pool.query<{ page: number; showIndicators: boolean | null }>(`
        SELECT COALESCE((array_agg(d.last_page ORDER BY d.last_page_at DESC NULLS LAST)
                 FILTER (WHERE d.last_page IS NOT NULL))[1], 1) AS page,
          (array_agg(d.show_indicators ORDER BY d.indicators_at DESC NULLS LAST)
                 FILTER (WHERE d.show_indicators IS NOT NULL))[1] AS "showIndicators"
        FROM free_drive_book_details d
        JOIN free_drive_accounts a ON (a.owner,a.id)=(d.owner,d.account_id)
        JOIN free_drive_accounts current_account ON current_account.subject=a.subject
        WHERE (current_account.owner,current_account.id)=($1,$2) AND d.filename=$3
          AND (d.last_page IS NOT NULL OR d.show_indicators IS NOT NULL)
        HAVING count(*) > 0`, [key.owner, key.accountId, key.filename]);
      const row = rows[0];
      return row ? { page: row.page, showIndicators: row.showIndicators ?? undefined } : null;
    },
    async saveIndicators(key: DriveBookKey, visible: boolean) {
      const result = await pool.query(`
        INSERT INTO free_drive_book_details(folder,filename,owner,account_id,show_indicators,indicators_at)
        SELECT $1,$2,owner,id,$5,clock_timestamp() FROM free_drive_accounts WHERE (owner,id)=($3,$4)
        ON CONFLICT(folder,filename) DO UPDATE SET show_indicators=EXCLUDED.show_indicators,indicators_at=clock_timestamp()`,
        [key.folder, key.filename, key.owner, key.accountId, visible]);
      if (!result.rowCount) throw new DriveRouteError(404);
    },
    async savePosition(key: DriveBookKey, page: number) {
      const result = await pool.query(`
        INSERT INTO free_drive_book_details(folder,filename,owner,account_id,last_page,last_page_at)
        SELECT $1,$2,owner,id,$5,clock_timestamp() FROM free_drive_accounts WHERE (owner,id)=($3,$4)
        ON CONFLICT(folder,filename) DO UPDATE SET last_page=EXCLUDED.last_page,last_page_at=clock_timestamp()`,
        [key.folder, key.filename, key.owner, key.accountId, page]);
      if (!result.rowCount) throw new DriveRouteError(404);
    },
    async read(key: DriveBookKey): Promise<DriveBookDetails> {
      const { rows: [row] } = await pool.query<DriveBookDetails>(`
        SELECT favorite,${freeDriveTagNames('$1', '$2')} AS tags,(SELECT count(*)::int FROM free_drive_book_clips
          WHERE (folder,filename)=($1,$2)) AS "clipCount"
        FROM free_drive_book_details WHERE (folder,filename)=($1,$2)`, [key.folder, key.filename]);
      return row ?? { favorite: false, tags: [], clipCount: 0 };
    },
    async change(key: DriveBookKey, change: DriveBookChange) {
      const params = [key.folder, key.filename];
      if ('favorite' in change) {
        await pool.query('UPDATE free_drive_book_details SET favorite=$3 WHERE (folder,filename)=($1,$2)', [...params, change.favorite]);
      } else if (change.assigned) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const { rows } = await client.query<{ color: string }>('SELECT color FROM tags');
          await client.query('INSERT INTO tags(name,color) VALUES($1,$2) ON CONFLICT(name) DO NOTHING',
            [change.tag, distinctTagColor(change.tag, rows.map(({ color }) => color))]);
          await client.query(`INSERT INTO free_drive_book_tags(folder,filename,tag_id)
            SELECT detail.folder,detail.filename,tag.id FROM free_drive_book_details detail CROSS JOIN tags tag
            WHERE (detail.folder,detail.filename)=($1,$2) AND tag.name=$3 ON CONFLICT DO NOTHING`, [...params, change.tag]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally { client.release(); }
      } else {
        await pool.query(`DELETE FROM free_drive_book_tags assignment USING tags tag
          WHERE assignment.tag_id=tag.id AND (assignment.folder,assignment.filename)=($1,$2) AND tag.name=$3`, [...params, change.tag]);
      }
    },
    async clips(key: DriveBookKey) {
      const { rows } = await pool.query<ClipRow>(`SELECT ${clipColumns} FROM free_drive_book_clips
        WHERE (folder,filename)=($1,$2) ORDER BY page_index,created_at,id`, [key.folder, key.filename]);
      return rows.map((row) => record(key, row));
    },
    async createClip(key: DriveBookKey, input: CreateBookmarkRequest) {
      const id = input.operationId?.toLowerCase() ?? randomUUID();
      if (input.pageIndex > 2147483647 || input.imageBase64.length > 16 * 1024 * 1024 ||
          (input.comment != null && (typeof input.comment !== 'string' || input.comment.length > 10000 || input.comment.includes('\0')))) {
        throw new DriveRouteError(400);
      }
      const image = await clipJpeg(input.imageBase64);
      const { rows: [row] } = await pool.query<ClipRow>(`
        INSERT INTO free_drive_book_clips AS current(folder,filename,id,page_index,rect,border_color,fill_color,fill_opacity,comment,image)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(folder,filename,id) DO UPDATE SET id=current.id
          WHERE (current.page_index,current.rect,current.border_color,current.fill_color,current.fill_opacity,current.comment,current.image)
          IS NOT DISTINCT FROM (EXCLUDED.page_index,EXCLUDED.rect,EXCLUDED.border_color,EXCLUDED.fill_color,
            EXCLUDED.fill_opacity,EXCLUDED.comment,EXCLUDED.image)
        RETURNING ${clipColumns}`, [key.folder, key.filename, id, input.pageIndex, JSON.stringify(input.rect),
        input.borderColor, input.fillColor ?? null, input.fillOpacity ?? 0.2, input.comment ?? null, image]);
      if (!row) throw new DriveRouteError(409);
      return record(key, row);
    },
    async updateClip(key: DriveBookKey, id: string, input: UpdateBookmarkRequest) {
      if (input.capture) {
        const { pageIndex, previousRect, rect, imageBase64 } = input.capture;
        const { rows: [saved] } = await pool.query<ClipRow>(`UPDATE free_drive_book_clips
          SET rect=$6,image=$7,updated_at=now()
          WHERE (folder,filename,id)=($1,$2,$3) AND page_index=$4 AND rect=$5::jsonb
          RETURNING ${clipColumns}`, [key.folder, key.filename, id, pageIndex, JSON.stringify(previousRect),
          JSON.stringify(rect), await clipJpeg(imageBase64)]);
        if (!saved) throw new DriveRouteError(409);
        return record(key, saved);
      }
      const { rows: [row] } = await pool.query<ClipRow>(`UPDATE free_drive_book_clips
        SET border_color=COALESCE($4,border_color),fill_color=CASE WHEN $5 THEN $6 ELSE fill_color END,
          fill_opacity=COALESCE($7,fill_opacity),comment=CASE WHEN $8 THEN $9 ELSE comment END,updated_at=now()
        WHERE (folder,filename,id)=($1,$2,$3) RETURNING ${clipColumns}`, [key.folder, key.filename, id,
        input.borderColor ?? null, input.fillColor !== undefined, input.fillColor ?? null, input.fillOpacity ?? null,
        input.comment !== undefined, input.comment ?? null]);
      if (!row) throw new DriveRouteError(404);
      return record(key, row);
    },
    async deleteClip(key: DriveBookKey, id: string) {
      await pool.query('DELETE FROM free_drive_book_clips WHERE (folder,filename,id)=($1,$2,$3)', [key.folder, key.filename, id]);
    },
    async clipImage(key: DriveBookKey, id: string) {
      const { rows: [row] } = await pool.query<{ image: Buffer }>(
        'SELECT image FROM free_drive_book_clips WHERE (folder,filename,id)=($1,$2,$3)', [key.folder, key.filename, id]);
      if (!row) throw new DriveRouteError(404);
      return row.image;
    },
  };
}
