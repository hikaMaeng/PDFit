import type { ReadingBook } from '../../../common/protocol/calendar/index.js';
import { driveIdPattern, freeDriveViewerHref } from '../../../common/protocol/free-drive/index.js';
import { viewerUrl, type OpenViewerRequest } from '../../viewer/openViewer.js';
import { accountScopedResourceUrl } from '../browserAccount.js';

/**
 * Where a book in the reading record opens, matching the library card of the same book.
 * `request` is absent for a mounted Drive book, which opens in a new tab through its href alone.
 */
export function readingBookLink({ folder, filename, source, mountId }: ReadingBook): { href: string; request?: OpenViewerRequest } {
  const sample = source.startsWith('sample:');
  const id = sample ? source.slice(7) : source.startsWith('drive:') ? source.slice(6) : '';
  // The viewer records a sample without a Drive id as "sample:undefined".
  const driveFileId = id && id !== 'undefined' ? id : undefined;
  if (mountId && driveFileId && !sample && driveIdPattern.test(driveFileId)) {
    return { href: accountScopedResourceUrl(freeDriveViewerHref({ mountId, fileId: driveFileId }, folder, filename)) };
  }
  const request = { folder, filename, driveFileId, sample };
  return { href: viewerUrl(request), request };
}
