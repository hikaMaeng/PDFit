import { accountScopedName } from './browserAccount.js';
import type { TagDetailsChange } from '../../shared/tagDetails.js';
import { publishWindowSyncMessage, subscribeWindowSyncMessage } from './windowSync.js';

const topic = 'tag-details-changed';
const tagChangeTopic = 'book-tags.changed';
type TagChangeTarget = { folder: string; filename?: string; driveFileId?: string };
type TagChange = { scope: string; target?: TagChangeTarget };

export function publishTagChange(target?: TagChangeTarget) {
  publishWindowSyncMessage<TagChange>(tagChangeTopic, { scope: accountScopedName(''), target });
}

export function subscribeTagChanges(listener: (target?: TagChangeTarget) => void) {
  return subscribeWindowSyncMessage<TagChange>(tagChangeTopic, (event) => {
    if (event?.scope === accountScopedName('')) listener(event.target);
  });
}

export function publishTagDetailsChange(change: TagDetailsChange): void {
  publishWindowSyncMessage(topic, change);
}

export function subscribeTagDetailsChanges(listener: (change: TagDetailsChange) => void): () => void {
  return subscribeWindowSyncMessage(topic, listener);
}

export function tagPath(name: string): string {
  return `/tag/${encodeURIComponent(name)}`;
}

export function tagNameFromPath(pathname: string): string | undefined {
  const segment = /^\/tag\/([^/]+)\/?$/.exec(pathname)?.[1];
  if (!segment) return undefined;
  try { return decodeURIComponent(segment); } catch { return undefined; }
}
