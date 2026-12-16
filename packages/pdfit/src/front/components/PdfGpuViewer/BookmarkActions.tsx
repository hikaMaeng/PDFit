import { Box, IconButton } from '@mui/material';
import BorderColorOutlinedIcon from '@mui/icons-material/BorderColorOutlined';
import FormatColorFillIcon from '@mui/icons-material/FormatColorFill';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import ChatBubbleIcon from '@mui/icons-material/ChatBubble';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import type { BookmarkRecord, BookmarkCaptureUpdate } from '../../../common/protocol/bookmarks/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

export type ClipAction = 'borderColor' | 'fillInside' | 'comment' | 'delete';
export type ClipTools = {
  edit: (item: BookmarkRecord, action: ClipAction, anchor: HTMLElement) => void;
  recapture?: (item: BookmarkRecord, read: () => Promise<Omit<BookmarkCaptureUpdate, 'previousRect'>>) => Promise<void>;
  canDelete: boolean;
  busy: boolean;
};

export function BookmarkActions({ item, tools, overlay = false }: {
  item: BookmarkRecord; tools: ClipTools; overlay?: boolean;
}) {
  const { t, ui } = usePdfitI18n();
  const button = (action: ClipAction, icon: React.ReactNode) => {
    const label = action === 'delete' ? ui('북마크 삭제') : t(action);
    const testId = overlay ? 'bookmark-overlay-' : 'viewer-bookmark-card-';
    return <IconButton size="small" data-testid={testId + action} title={label} aria-label={label}
      aria-haspopup="dialog" disabled={tools.busy || item.id.startsWith('pending-bookmark-')}
      color={action === 'delete' ? 'error' : 'default'}
      onClick={(event) => { event.stopPropagation(); tools.edit(item, action, event.currentTarget); }}
      sx={{ width: 27, height: 28, p: 0.375, '& svg': { fontSize: 18 } }}>{icon}</IconButton>;
  };
  return <Box dir="ltr" onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}
    sx={{ display: 'flex', flexShrink: 0, alignItems: 'center', pointerEvents: 'auto' }}>
    {tools.recapture && <>
      {button('borderColor', <BorderColorOutlinedIcon sx={{ color: item.borderColor }} />)}
      {button('fillInside', <FormatColorFillIcon sx={{ color: item.fillColor ?? 'text.secondary' }} />)}
      {button('comment', item.comment ? <ChatBubbleIcon color="primary" /> : <ChatBubbleOutlineIcon />)}
    </>}
    {tools.canDelete && button('delete', <DeleteOutlineIcon />)}
  </Box>;
}
