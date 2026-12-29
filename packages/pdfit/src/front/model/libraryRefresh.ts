import { foldersApi } from '../api/folders.js';
import { refreshCoverOverrides } from '../api/covers.js';
import { bookCommentCountModel } from '../components/book-comments/countModel.js';
import { favoritesModel } from './favoritesModel.js';
import { folderLibraryModel } from './folderLibraryModel.js';
import { refreshStickerCounts } from './stickers.js';
import { bookstoreLinksModel } from '../components/bookstore-links/model.js';
import { tagFoldersModel } from './tagFoldersModel.js';

// Search, the tag index and the sharing inbox already listen for folder changes.
// Mounted pages can also register their reads so the button waits for them.
export class LibraryRefreshEvent extends Event {
  readonly reads: Promise<unknown>[] = [];
  constructor() { super('folders-changed'); }
}

export async function reloadLibrary() {
  const event = new LibraryRefreshEvent();
  window.dispatchEvent(event);
  bookCommentCountModel.refreshLibrary();
  refreshStickerCounts();
  bookstoreLinksModel.refreshVisible();
  await Promise.all([
    folderLibraryModel.refresh(), favoritesModel.load(), tagFoldersModel.load(),
    refreshCoverOverrides(), ...event.reads,
  ]);
}

let refreshing: Promise<void> | undefined;
export function refreshLibrary(): Promise<void> {
  return refreshing ??= foldersApi.refresh().then(reloadLibrary).finally(() => { refreshing = undefined; });
}
