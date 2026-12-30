import { PopupDialog } from '../viewer-popup/Popup.js';
import { memo, useId, useSyncExternalStore } from 'react';
import { Box, DialogContent, DialogTitle, LinearProgress, Typography } from '@mui/material';
import type { ViewerOpeningModel } from '../../model/viewerOpening.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';

export const ChunkPreparationDialog = memo(function ChunkPreparationDialog({ opening, filename }: {
  opening: ViewerOpeningModel;
  filename?: string;
}) {
  const { t } = usePdfitI18n();
  const title = useId();
  const detail = useId();
  const progress = useSyncExternalStore(opening.subscribeProgress, opening.getProgress);
  if (!progress) return null;
  const counts = 'total' in progress ? progress : undefined;
  const percent = counts && Math.floor(100 * counts.completed / counts.total);
  return <PopupDialog open fullWidth maxWidth="xs" aria-labelledby={title} aria-describedby={detail}
    data-testid="pdf-preparation" disableEscapeKeyDown>
    <DialogTitle id={title} sx={{ pb: 0.5 }}>{t(RSC.preparing)}</DialogTitle>
    <DialogContent>
      <Typography color="text.secondary" variant="body2" translate="no" sx={{ overflowWrap: 'anywhere' }}>
        {filename}
      </Typography>
      <Box role="status" id={detail} sx={{ mt: 3 }}>
        <Typography variant="body2">{t(RSC[progress.stage], progress)}</Typography>
        <LinearProgress aria-labelledby={title} variant={counts ? 'determinate' : 'indeterminate'} value={percent}
          sx={{ my: 1.25, height: 6, borderRadius: 1, '& .MuiLinearProgress-bar': { transitionDuration: '100ms' } }} />
        {counts && <Box sx={{ display: 'flex', justifyContent: 'space-between', fontVariantNumeric: 'tabular-nums' }}>
          <Typography variant="caption" color="text.secondary">{t(RSC.completed, counts)}</Typography>
          <Typography variant="caption" fontWeight={600}>{percent}%</Typography>
        </Box>}
      </Box>
    </DialogContent>
  </PopupDialog>;
});
