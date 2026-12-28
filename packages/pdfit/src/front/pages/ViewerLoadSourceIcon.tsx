import { useSyncExternalStore } from 'react';
import { Box, Tooltip } from '@mui/material';
import MemoryOutlinedIcon from '@mui/icons-material/MemoryOutlined';
import StorageOutlinedIcon from '@mui/icons-material/StorageOutlined';
import LayersOutlinedIcon from '@mui/icons-material/LayersOutlined';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import type { DocumentLoadSource } from '../viewer/documentLoadSource.js';
import { viewerLoadSourceResource as RSC } from './resource.js';

const appearances = {
  memory: { Icon: MemoryOutlinedIcon, color: 'success.main', label: RSC.memory },
  disk: { Icon: StorageOutlinedIcon, color: 'info.main', label: RSC.disk },
  miss: { Icon: InsertDriveFileOutlinedIcon, color: 'text.secondary', label: RSC.original },
} as const;

export function ViewerLoadSourceIcon({ model }: { model: DocumentLoadSource }) {
  const { t } = usePdfitI18n();
  const source = useSyncExternalStore(model.subscribe, model.getSource);
  const chunks = useSyncExternalStore(model.subscribe, model.getChunkProgress);
  const appearance = source && appearances[source];
  if (!appearance && !chunks) return null;
  const Icon = appearance?.Icon ?? LayersOutlinedIcon;
  const color = appearance?.color ?? (chunks?.loaded === chunks?.total ? 'success.main' : 'info.main');
  const label = chunks ? t(RSC.chunks, chunks) : t(appearance!.label);

  return <Tooltip title={label} arrow>
    <Box component="span" role="img" aria-label={label} tabIndex={0}
      sx={{ display: 'inline-grid', placeItems: 'center', width: 28, height: 28, color, flexShrink: 0, borderRadius: 1 }}>
      <Icon sx={{ fontSize: 19 }} />
    </Box>
  </Tooltip>;
}
