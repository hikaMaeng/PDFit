// New rows are checked immediately. Existing rows from older versions may violate
// the restored checks; never delete or rewrite user data during startup.
export const bookmarkSchema = `
  CREATE TABLE IF NOT EXISTS bookmarks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    page_index INTEGER NOT NULL CHECK (page_index >= 0),
    x DOUBLE PRECISION NOT NULL,
    y DOUBLE PRECISION NOT NULL,
    width DOUBLE PRECISION NOT NULL,
    height DOUBLE PRECISION NOT NULL,
    border_color TEXT NOT NULL,
    fill_color TEXT,
    fill_opacity DOUBLE PRECISION NOT NULL DEFAULT 0.2 CHECK (fill_opacity >= 0 AND fill_opacity <= 1),
    comment TEXT,
    image_mime_type TEXT NOT NULL DEFAULT 'image/jpeg' CHECK (image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    image_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT bookmarks_absolute_rect_check CHECK (x >= 0 AND y >= 0 AND width > 0 AND height > 0)
  );
  CREATE TABLE IF NOT EXISTS deleted_bookmark_operations (id UUID PRIMARY KEY);

  DO $$
  DECLARE legacy_name text;
  BEGIN
    INSERT INTO schema_migrations (id) VALUES ('bookmark-absolute-v2') ON CONFLICT DO NOTHING;
    IF FOUND THEN
      -- Only the legacy fraction-based checks are obsolete. Preserve independent
      -- constraints and repair checks dropped by earlier installations.
      FOR legacy_name IN
        SELECT c.conname FROM pg_constraint c
        WHERE c.conrelid='bookmarks'::regclass AND c.contype='c'
          AND c.conname IN ('bookmarks_x_check','bookmarks_y_check','bookmarks_width_check',
                            'bookmarks_height_check','bookmarks_check','bookmarks_check1')
          AND cardinality(c.conkey)>0 AND c.conkey <@ ARRAY(
            SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname IN ('x','y','width','height')
          )
          AND pg_get_expr(c.conbin,c.conrelid) ~ '<= *[(]?1([^0-9.]|$)'
      LOOP
        EXECUTE format('ALTER TABLE bookmarks DROP CONSTRAINT %I', legacy_name);
      END LOOP;
      IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_absolute_rect_check') THEN
        ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_absolute_rect_check CHECK (x >= 0 AND y >= 0 AND width > 0 AND height > 0) NOT VALID;
      END IF;
      IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_page_index_check') THEN
        ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_page_index_check CHECK (page_index >= 0) NOT VALID;
      END IF;
      IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_fill_opacity_check') THEN
        ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_fill_opacity_check CHECK (fill_opacity >= 0 AND fill_opacity <= 1) NOT VALID;
      END IF;
      IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_image_mime_type_check') THEN
        ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_image_mime_type_check CHECK (image_mime_type IN ('image/jpeg','image/png','image/webp')) NOT VALID;
      END IF;
    END IF;
  END $$;
`;
