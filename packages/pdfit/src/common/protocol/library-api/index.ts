import { FILE_RENAME_PATH } from '../file-rename/index.js';

export { isLibraryFolderPath } from '../library-folder/index.js';
export { isValidPdfFilename } from '../file-rename/index.js';

export const TOKEN_PATH = '/api/settings/api-tokens';
export const LIBRARY_API = '/api/v1';
export const TOKEN_DAYS = 90;
export const TOKEN_NAME_LIMIT = 64;

export interface ApiTokenInfo {
  id: string;
  name: string;
  createdAt: string;
  expiresAt: string;
}

export interface IssueToken { name: string }
export interface IssuedToken { info: ApiTokenInfo; token: string }

export function isTokenInfo(value: unknown): value is ApiTokenInfo {
  return !!value && typeof value === 'object' &&
    'id' in value && typeof value.id === 'string' &&
    'name' in value && typeof value.name === 'string' &&
    'createdAt' in value && typeof value.createdAt === 'string' &&
    'expiresAt' in value && typeof value.expiresAt === 'string';
}

export function isIssuedToken(value: unknown): value is IssuedToken {
  return !!value && typeof value === 'object' && 'info' in value && isTokenInfo(value.info)
    && 'token' in value && typeof value.token === 'string' && value.token.startsWith('pdfit_');
}

// The external router and the examples in Settings use the same allowlist.
const files = '/folders/:folder/files';
const tags = '/tags/book/:folder/:filename';
export const libraryMethods = [
  ['folders', 'get', '/folders'],
  ['create', 'post', '/folders'],
  ['files', 'get', files],
  ['upload', 'post', files],
  ['cover', 'put', '/covers/image'],
  ['reset', 'delete', '/covers'],
  ['tags', 'get', tags],
  ['add', 'post', tags],
  ['remove', 'delete', tags + '/:tag'],
  ['rename', 'patch', '/folders' + FILE_RENAME_PATH],
  ['move', 'post', '/folders/move'],
  ['delete', 'delete', files + '/:filename'],
] as const;
export type LibraryAction = typeof libraryMethods[number][0];
