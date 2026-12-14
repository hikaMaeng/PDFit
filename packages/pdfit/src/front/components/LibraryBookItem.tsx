import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { CommentBook } from '../../common/protocol/book-comments/index.js';
import type { BookClipCount } from '../../common/protocol/bookmarks/index.js';
import type { TagIconName } from '../../shared/tagDetails.js';
import { foldersApi } from '../api/folders.js';
import type { BookThumbnailProps } from './BookThumbnail.js';
import PdfCoverItem from './PdfCoverItem.js';
import PdfListItem from './PdfListItem.js';

type LibraryView = 'list' | 'covers';

export type LibraryBookProps = BookThumbnailProps & Partial<BookClipCount> & {
  size?: number;
  tags: string[];
  tagColors: Record<string, string>;
  tagIcons: Record<string, TagIconName | undefined>;
  hideFileActions?: boolean;
  readOnlySource?: {
    url: string;
    viewerHref: string;
    viewerTarget?: '_self' | '_blank';
    preview?: boolean;
    thumbnailUrl?: string;
    commentBook?: CommentBook;
    favorite?: { value: boolean; disabled: boolean; toggle: () => void };
    clipButton?: ReactNode;
    coverButton?: ReactNode;
    coverIdentity?: { folder: string; filename: string };
  };
  autoTagging?: boolean;
  autoTagPhase?: import('../../common/protocol/ai-model/index.js').AiModelProgress;
  autoTagDisabled?: boolean;
  onTagDelete?: (folder: string, filename: string, tag: string) => void;
  onManageTags?: (folder: string, filename: string) => void;
  onAutoTag?: (folder: string, filename: string) => void;
  onEditMetadata?: (folder: string, filename: string) => void;
  onMove?: (folder: string, filename: string) => void;
  onDelete?: (folder: string, filename: string) => void;
  onOpenFolder?: (folder: string, event: React.MouseEvent) => void;
};

type Props = Omit<LibraryBookProps, 'url' | 'thumbnailUrl'> & { view: LibraryView; coverVersion?: number };

function LibraryBookSurface({ view, coverVersion, ...book }: Props) {
  const { folder, filename, driveFileId, serverCover, modifiedAt, size } = book;
  const url = book.readOnlySource?.url ?? foldersApi.fileUrl(folder, filename, driveFileId);
  let thumbnailUrl = book.readOnlySource ? book.readOnlySource.thumbnailUrl : serverCover && !driveFileId
    ? foldersApi.localThumbnailUrl(folder, filename, modifiedAt, size)
    : foldersApi.thumbnailUrl(driveFileId, serverCover ? modifiedAt : undefined, serverCover ? size : undefined);
  if (thumbnailUrl && driveFileId && coverVersion) {
    thumbnailUrl += `${thumbnailUrl.includes('?') ? '&' : '?'}cover=${coverVersion}`;
  }
  const Item = view === 'list' ? PdfListItem : PdfCoverItem;
  return <Item {...book} url={url} thumbnailUrl={thumbnailUrl}
    coverIdentity={book.readOnlySource?.coverIdentity}
    serverCover={serverCover || Boolean(book.readOnlySource?.thumbnailUrl)}
    previewDisabled={Boolean(book.readOnlySource && !thumbnailUrl && !book.readOnlySource.preview)} />;
}

const MemoizedLibraryBook = memo(LibraryBookSurface, (before, after) => {
  const keys = Object.keys(after) as (keyof Props)[];
  if (keys.length !== Object.keys(before).length) return false;
  for (const key of keys) {
    if (Object.is(before[key], after[key])) continue;
    if (key === 'tags' && before.tags.length === after.tags.length && before.tags.every((tag, index) => tag === after.tags[index])) continue;
    if ((key === 'tagColors' || key === 'tagIcons') && after.tags.every((tag) => before[key][tag] === after[key][tag])) continue;
    return false;
  }
  return true;
});

type BookActions = Pick<Props, 'onTagDelete' | 'onManageTags' | 'onAutoTag' | 'onEditMetadata' | 'onMove' | 'onDelete' | 'onOpenFolder' | 'onCoverVisible'>;

export default function LibraryBookItem(props: Props) {
  const committed = useRef(props);
  useLayoutEffect(() => { committed.current = props; }, [props]);
  // Keep handlers current even when this card's presentation has not changed.
  const actions = useMemo<Required<BookActions>>(() => ({
    onTagDelete: (...args) => committed.current.onTagDelete?.(...args),
    onManageTags: (...args) => committed.current.onManageTags?.(...args),
    onAutoTag: (...args) => committed.current.onAutoTag?.(...args),
    onEditMetadata: (...args) => committed.current.onEditMetadata?.(...args),
    onMove: (...args) => committed.current.onMove?.(...args),
    onDelete: (...args) => committed.current.onDelete?.(...args),
    onOpenFolder: (...args) => committed.current.onOpenFolder?.(...args),
    onCoverVisible: (...args) => committed.current.onCoverVisible?.(...args),
  }), []);
  return <MemoizedLibraryBook {...props}
    onTagDelete={props.onTagDelete && actions.onTagDelete}
    onManageTags={props.onManageTags && actions.onManageTags}
    onAutoTag={props.onAutoTag && actions.onAutoTag}
    onEditMetadata={props.onEditMetadata && actions.onEditMetadata}
    onMove={props.onMove && actions.onMove}
    onDelete={props.onDelete && actions.onDelete}
    onOpenFolder={props.onOpenFolder && actions.onOpenFolder}
    onCoverVisible={props.onCoverVisible && actions.onCoverVisible} />;
}
