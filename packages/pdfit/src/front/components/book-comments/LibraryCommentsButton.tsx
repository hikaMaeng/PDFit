import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { LIBRARY_BOARD } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { FloatingBookComments } from './BookCommentsDialog.js';
import { libraryCommentsModel as model } from './model.js';
import { COMMENT } from './resource.js';

type PanelProps = { panelId: string; launcher: RefObject<HTMLButtonElement> };
const isOpen = () => model.library;

export function LibraryCommentsButton({ color, panelId, launcher, onMobileClose }: PanelProps & {
  color: string; onMobileClose: () => void;
}) {
  const { t } = usePdfitI18n();
  const open = useSyncExternalStore(model.subscribe, isOpen);
  return <Tooltip title={t(COMMENT.LIBRARY)} placement="bottom" arrow>
    <IconButton ref={launcher} size="small" aria-label={t(COMMENT.LIBRARY)} aria-haspopup="dialog"
      aria-controls={open ? panelId : undefined} aria-expanded={open} sx={{ color }}
      onClick={() => {
        if (open && model.saving) return;
        if (open) model.close();
        else model.open(LIBRARY_BOARD);
        onMobileClose();
      }}>
      <ForumOutlinedIcon fontSize="small" />
    </IconButton>
  </Tooltip>;
}

// Keep the panel mounted independently of the temporary navigation drawer.
export function LibraryCommentsPopup({ panelId, launcher }: PanelProps) {
  const open = useSyncExternalStore(model.subscribe, isOpen);
  useEffect(() => () => model.close(), []);
  return open ? <FloatingBookComments id={panelId} book={LIBRARY_BOARD} onClose={() => {
    if (model.saving) return;
    model.close();
    launcher.current?.focus({ preventScroll: true });
  }} /> : null;
}
