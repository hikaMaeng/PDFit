import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import ImageSearchIcon from '@mui/icons-material/ImageSearch';
import { coversAvailable, ensureCoverOverrides, loadDriveCover, subscribeCovers } from '../api/covers.js';
import type { FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { closeRealCoverDialog, getRealCoverDialog, openRealCoverDialog } from '../model/realCoverDialog.js';
import RealCoverDialog from './RealCoverDialog.js';

export default function BookCoverReplaceButton({ folder, filename, driveBook }: { folder: string; filename: string; driveBook?: FreeDriveBookReference }) {
  const { t } = usePdfitI18n();
  const available = useSyncExternalStore(subscribeCovers, coversAvailable, () => false);
  const id = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => () => closeRealCoverDialog(id), [id]);
  if (!available && !driveBook) return null;
  const model = open ? getRealCoverDialog(id) : undefined;
  const label = t('realCover');
  return <>
    <Tooltip title={label}><span>
      <IconButton aria-label={label} aria-haspopup="dialog" data-testid="pdf-cover-real-cover" size="small"
        onClick={() => {
          if (driveBook) void loadDriveCover(driveBook).catch(() => {});
          else ensureCoverOverrides();
          openRealCoverDialog(id, folder, filename, driveBook);
          setOpen(true);
        }} sx={{ color: 'primary.main' }}>
        <ImageSearchIcon fontSize="small" />
      </IconButton>
    </span></Tooltip>
    {model ? <RealCoverDialog model={model} onClose={() => { closeRealCoverDialog(id); setOpen(false); }} /> : null}
  </>;
}
