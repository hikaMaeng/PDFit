import { uiText } from '../i18n/uiText.js';
import {
  FAVORITES_API_PATH,
  FAVORITES_BOOKS_ROUTE,
  favoriteBookApiPath,
  type FavoriteBookKey,
  type FavoriteBookRecord,
  type FavoriteErrorResponse,
  type FavoriteMutationResponse,
} from '../../common/protocol/favorites/index.js';

/** 즐겨찾기 API(`/api/favorites`). 서버는 DB만 읽고 쓰며 로컬 메타데이터 캐시를 거치지 않는다. */
async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error((data as Partial<FavoriteErrorResponse>).error ?? uiText('요청 실패')) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return data as T;
}

export const favoritesApi = {
  /** 즐겨찾기한 책의 (folder, filename) 목록 */
  listKeys: () => request<FavoriteBookKey[]>(FAVORITES_API_PATH),
  /** 즐겨찾기한 책의 전체 레코드("즐겨찾기" 보기) */
  listBooks: () => request<FavoriteBookRecord[]>(FAVORITES_API_PATH + FAVORITES_BOOKS_ROUTE),
  set: (folder: string, filename: string, favorite: boolean) =>
    request<FavoriteMutationResponse>(favoriteBookApiPath(folder, filename), { method: favorite ? 'PUT' : 'DELETE' }),
};
