export const favoritePagesSchema = `
  ALTER TABLE viewer_state ADD COLUMN IF NOT EXISTS favorite_pages INTEGER[] NOT NULL DEFAULT '{}';
  ALTER TABLE viewer_state ADD COLUMN IF NOT EXISTS favorite_page_colors JSONB NOT NULL DEFAULT '{}';
`;
