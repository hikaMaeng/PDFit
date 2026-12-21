export enum RSC {
  REMOVE_INCOMING = 'book.share.remove.message',
  LIBRARY_RECENT_TITLE_TEXT = 'library.recent.title.text',
  LIBRARY_RECENT_EMPTY_MESSAGE = 'library.recent.empty.message',
}

export const viewerLoadSourceResource = {
  memory: 'viewerPdfFromMemory',
  disk: 'viewerPdfFromDisk',
  original: 'viewerPdfFromOriginal',
} as const;
