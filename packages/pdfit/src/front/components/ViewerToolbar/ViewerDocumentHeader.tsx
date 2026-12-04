import type { ReactNode } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

export default function ViewerDocumentHeader({ folder, filename, onBack, tags, children }: {
  folder: string;
  filename: string;
  onBack: () => void;
  tags?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = usePdfitI18n();
  return <Box component="header" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, py: 1,
    bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
    <Tooltip title={t('backToList')} arrow>
      <IconButton size="small" aria-label={t('backToList')} onClick={onBack}><ArrowBackIcon fontSize="small" /></IconButton>
    </Tooltip>
    <FolderOpenIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
    <Typography component="button" type="button" variant="caption" color="text.secondary" translate="no" onClick={onBack}
      sx={{ p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer', '&:hover': { color: 'primary.main' } }}>
      {folder}
    </Typography>
    <Typography variant="caption" color="text.disabled" aria-hidden="true">/</Typography>
    <Typography component="h1" variant="body2" fontWeight={600} noWrap translate="no" title={filename}
      sx={{ minWidth: 0, maxWidth: { xs: '34vw', md: '42vw' } }}>{filename}</Typography>
    {tags}
    <Box sx={{ flex: 1 }} />
    {children}
  </Box>;
}
