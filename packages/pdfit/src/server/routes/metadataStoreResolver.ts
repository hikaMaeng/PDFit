import type { Request } from 'express';
import type { MetadataStore } from '../../shared/index.js';

/** Resolves shared metadata operations globally or from an authenticated request. */
export type MetadataStoreResolver<Store = MetadataStore> = Store | ((request: Request) => Store | Promise<Store>);

/** Returns the metadata store that owns the current request. */
export async function resolveMetadataStore<Store extends object>(resolver: MetadataStoreResolver<Store>, request: Request): Promise<Store> {
  return typeof resolver === 'function' ? (resolver as (request: Request) => Store | Promise<Store>)(request) : resolver;
}
