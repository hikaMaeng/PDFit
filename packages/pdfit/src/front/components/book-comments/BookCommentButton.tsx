import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { IconButton, SvgIcon, Tooltip } from '@mui/material';
import type { CommentBook } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import BookCommentsDialog from './BookCommentsDialog.js';
import { bookCommentCountModel } from './countModel.js';
import { bookCommentsModel } from './model.js';
import { COMMENT } from './resource.js';
import type { AssistantPanelControls } from '../../assistantHost.js';

function BookCommentIcon({ count }: { count?: number }) {
  return <SvgIcon fontSize="small" viewBox="0 0 24 24">
    <path d="M5 3h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2Z"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    {count !== undefined && <text x="12" y="14" textAnchor="middle" fontFamily="Arial, sans-serif"
      fontSize="11" fontWeight="bold">{count > 9 ? '9+' : count}</text>}
  </SvgIcon>;
}

const emptySnapshot = () => undefined;
const noopUnsubscribe = () => {};

export default function BookCommentButton({ book, disabled, registerControls }: { book: CommentBook; disabled: boolean; registerControls?: (controls: AssistantPanelControls) => () => void }) {
  const { folder, filename, driveFileId, freeDrive } = book;
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const subscribe = useCallback((listener: () => void) => disabled ? noopUnsubscribe :
    bookCommentCountModel.subscribe({ folder, filename, driveFileId, freeDrive }, listener), [disabled, folder, filename, driveFileId, freeDrive]);
  const count = useSyncExternalStore(subscribe, () => bookCommentCountModel.get(book), emptySnapshot);
  const label = t(COMMENT.BUTTON);
  const countLabel = count === undefined ? undefined : t(COMMENT.COUNT, { count });
  const openComments = useCallback(() => {
    if (disabled) return false;
    bookCommentsModel.open(book); setOpen(true); return true;
  }, [book, disabled]);
  useEffect(() => registerControls?.({
    open: openComments,
    state: () => ({ open, mode: bookCommentsModel.mode, loading: bookCommentsModel.loading, error: bookCommentsModel.error }),
    close: () => {
      if (bookCommentsModel.saving) throw new Error('The comment is being saved.');
      if (open) { bookCommentsModel.close(); setOpen(false); }
      return { open: false };
    },
    refresh: async () => {
      if (!open || bookCommentsModel.mode !== 'read') throw new Error('Comment panel refresh is unavailable.');
      await bookCommentsModel.load(bookCommentsModel.page?.page ?? 1);
      return { open, loading: bookCommentsModel.loading, error: bookCommentsModel.error };
    },
  }), [registerControls, openComments, open]);

  return <>
    <Tooltip title={countLabel ?? label}><span>
      <IconButton aria-label={label} aria-description={countLabel} aria-haspopup="dialog" size="small" disabled={disabled}
        onClick={openComments} sx={{ color: theme => {
          if (count === undefined) return theme.palette.primary.main;
          const dark = theme.palette.mode === 'dark';
          if (count === 0) return dark ? '#a9b8cb' : '#626975';
          return dark ? '#ffd353' : '#986500';
        } }}>
        <BookCommentIcon count={count} />
      </IconButton>
    </span></Tooltip>
    {open && <BookCommentsDialog book={book} onClose={() => { bookCommentsModel.close(); setOpen(false); }} />}
  </>;
}
