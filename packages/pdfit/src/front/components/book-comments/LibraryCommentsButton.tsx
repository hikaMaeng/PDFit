import { useState } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { LIBRARY_BOARD } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import BookCommentsDialog from './BookCommentsDialog.js';
import { bookCommentsModel } from './model.js';
import { COMMENT } from './resource.js';

export function LibraryCommentsButton({ color }: { color: string }) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  return <>
    <Tooltip title={t(COMMENT.LIBRARY)} placement="bottom" arrow>
      <IconButton size="small" aria-label={t(COMMENT.LIBRARY)} aria-haspopup="dialog" sx={{ color }}
        onClick={() => { bookCommentsModel.open(LIBRARY_BOARD); setOpen(true); }}>
        <ForumOutlinedIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    {open && <BookCommentsDialog book={LIBRARY_BOARD} onClose={() => { bookCommentsModel.close(); setOpen(false); }} />}
  </>;
}
