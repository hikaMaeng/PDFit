import type { EventEmitter } from 'node:events';
import { FAVORITES_API_PATH } from '../../../common/protocol/favorites/index.js';
import { createFavoritesRouter } from '../../routes/favorites.js';
import type { MetadataStoreResolver } from '../../routes/metadataStoreResolver.js';

export { createFavoritesRouter };

export function createFavoritesMount(metadataStore: MetadataStoreResolver, eventBus: EventEmitter) {
  return { path: FAVORITES_API_PATH, router: createFavoritesRouter(metadataStore, eventBus) };
}
