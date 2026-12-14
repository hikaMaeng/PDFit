import { accountScopedResourceUrl } from '@pdfit/pdfit/client/viewer';
import {
  BOOK_SHARING_PATH, SHARED_BOOK_VIEWER, SHARED_INBOX_PATH, type SharedBook,
} from '@pdfit/pdfit/common/protocol/book-sharing';

export const senderPath = (senderId: string) => SHARED_INBOX_PATH + '/' + encodeURIComponent(senderId);
export const sharedViewerHref = (id: string) => accountScopedResourceUrl('/viewer' + SHARED_BOOK_VIEWER + '/' + id);
export const sharedVersionQuery = (book: SharedBook) => book.versionId ? '?version=' + encodeURIComponent(book.versionId) : '';
export const sharedPdfUrl = (book: SharedBook) =>
  accountScopedResourceUrl(BOOK_SHARING_PATH + '/books/' + book.id + '/pdf' + sharedVersionQuery(book));
