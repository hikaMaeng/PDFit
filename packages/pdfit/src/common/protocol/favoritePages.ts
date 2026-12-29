export const favoritePalette = {
  orange: '#ffa726', red: '#f05252', green: '#28bd86',
  blue: '#409cff', violet: '#ac80ff', pink: '#f363af',
} as const;

export type FavoriteColor = keyof typeof favoritePalette;
export type FavoritePagesState = { pages: number[]; colors: Partial<Record<number, FavoriteColor>> };

export function isFavoriteColor(value: unknown): value is FavoriteColor {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(favoritePalette, value);
}

export function favoriteInk(color?: FavoriteColor) {
  return favoritePalette[isFavoriteColor(color) ? color : 'orange'];
}
