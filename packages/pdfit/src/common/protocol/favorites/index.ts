import type { BookClipCount } from '../bookmarks/index.js';

export const FAVORITES_API_PATH = '/api/favorites';
export const FAVORITES_BOOKS_ROUTE = '/books';
export const FAVORITE_BOOK_ROUTE = '/:folder/:filename';

export function favoriteBookApiPath(folder: string, filename: string): string {
  return `${FAVORITES_API_PATH}/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
}

export interface FavoriteBookKey {
  folder: string;
  filename: string;
}

export interface FavoriteBookRecord extends FavoriteBookKey, Partial<BookClipCount> {
  driveFileId?: string;
  size: number;
  modified_at: string;
  tags: string[];
}

export interface FavoriteMutationResponse {
  ok: boolean;
  favorite: boolean;
}

export interface FavoriteErrorResponse {
  error: string;
}
