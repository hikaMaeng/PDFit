import { SHARED_INBOX_PATH } from '@pdfit/pdfit/common/protocol/book-sharing';

export const senderPath = (senderId: string) => SHARED_INBOX_PATH + '/' + encodeURIComponent(senderId);
