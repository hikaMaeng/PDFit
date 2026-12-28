import { memo, useSyncExternalStore } from 'react';
import { Box, Typography } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { DocumentLoadSource } from '../../viewer/documentLoadSource.js';
import { RSC } from './resource.js';

export const ChunkLoadingProgress = memo(function ChunkLoadingProgress({ model }: { model: DocumentLoadSource }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getChunkVersion);
  const count = model.getChunkProgress();
  if (!count || count.loaded === count.total) return null;
  const { loaded, total } = count;
  const label = t(RSC.chunks, count);
  return <Box data-testid="viewer-load-progress-panel" sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
    <Box role="progressbar" aria-label={label} aria-valuenow={loaded} aria-valuemin={0} aria-valuemax={total}
      data-testid="viewer-load-progress-bar" sx={{
        display: 'flex', flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'flex-end',
        columnGap: `min(2px, calc(20% / ${total}))`,
        '& > span': { flex: '1 1 12px', maxWidth: 12, height: 10, borderRadius: 0.25, bgcolor: 'action.disabled' },
        '& > span:hover': { height: 14 },
        '& [data-state="loading"]': { bgcolor: 'warning.light' },
        '& [data-state="received"]': { bgcolor: 'success.main' },
        '& [data-state="failed"]': { bgcolor: 'error.main' },
      }}>
      {model.chunkBlocks.map(({ id, start, end, state }) =>
        <span key={id} data-chunk-id={id} data-state={state} title={`${start}–${end} · ${t(RSC[state])}`} />)}
    </Box>
    <Typography data-testid="viewer-load-progress" variant="caption" noWrap title={label}
      sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{loaded}/{total}</Typography>
  </Box>;
});
