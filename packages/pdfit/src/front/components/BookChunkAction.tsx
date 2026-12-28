import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Box, CircularProgress, IconButton, Tooltip } from '@mui/material';
import QueueOutlinedIcon from '@mui/icons-material/QueueOutlined';
import LibraryAddCheckOutlinedIcon from '@mui/icons-material/LibraryAddCheckOutlined';
import LayersClearOutlinedIcon from '@mui/icons-material/LayersClearOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { chunkStatusModel as model } from '../model/chunkStatusModel.js';
import { RSC } from './resource.js';

const labels = {
  missing: RSC.CHUNK_START, pending: RSC.CHUNK_PENDING, ready: RSC.CHUNK_READY,
  failed: RSC.CHUNK_RETRY, unsupported: RSC.CHUNK_UNSUPPORTED, unavailable: RSC.CHUNK_REFRESH,
} as const;

export default function BookChunkAction({ folder, filename, modifiedAt, size }: {
  folder: string; filename: string; modifiedAt?: string; size?: number;
}) {
  const { t } = usePdfitI18n();
  const book = useMemo(() => ({ folder, filename }), [folder, filename]);
  const subscribe = useCallback((listener: () => void) => model.subscribe(book, listener), [book, modifiedAt, size]);
  useSyncExternalStore(subscribe, () => model.version(book), () => 0);
  const state = model.state(book);
  const slot = { width: 36, height: 36, flexShrink: 0, display: 'grid', placeItems: 'center', cursor: 'default' };
  if (state === 'checking') return <Box component="span" sx={slot} />;
  const label = t(labels[state]);
  const action = state === 'missing' || state === 'failed' || state === 'unavailable';
  return <Tooltip title={label} describeChild>
    {action
      ? <IconButton aria-label={label} data-testid="book-chunk-start" data-state={state}
          color={state === 'missing' ? 'primary' : 'warning'} size="small"
          sx={{ width: 36, height: 36, flexShrink: 0 }} onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            void model.activate(book);
          }}>
          {state === 'missing' ? <QueueOutlinedIcon fontSize="small" /> : <ReplayIcon fontSize="small" />}
        </IconButton>
      : <Box component="span" role="img" aria-label={label} data-testid="book-chunk-status" data-state={state} sx={slot}>
          {state === 'ready' ? <LibraryAddCheckOutlinedIcon color="success" fontSize="small" />
            : state === 'pending' ? <CircularProgress aria-hidden size={18} />
            : <LayersClearOutlinedIcon color="disabled" fontSize="small" />}
        </Box>}
  </Tooltip>;
}
