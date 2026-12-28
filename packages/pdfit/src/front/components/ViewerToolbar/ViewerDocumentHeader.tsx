import type { ReactNode } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { VIEWER_FULLSCREEN_ENTER_BUTTON, VIEWER_FULLSCREEN_EXIT_BUTTON } from './resource.js';

export default function ViewerDocumentHeader({ folder, filename, onBack, fullscreen, onToggleFullscreen, progressRef, tags, children }: {
  folder: string;
  filename: string;
  onBack: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  progressRef: (host: HTMLDivElement | null) => void;
  tags?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = usePdfitI18n();
  const fullscreenLabel = t(fullscreen ? VIEWER_FULLSCREEN_EXIT_BUTTON : VIEWER_FULLSCREEN_ENTER_BUTTON);
  return <Box component="header" dir="ltr" role={fullscreen ? 'presentation' : undefined} sx={fullscreen ? { display: 'contents' } : {
    display: 'flex', alignItems: 'center', gap: { xs: 0.5, sm: 1.5 }, px: { xs: 1, sm: 2 },
    height: 25, boxSizing: 'border-box',
    '& > .MuiIconButton-root': { width: 28, height: 24, p: 0 },
    '& > .MuiButton-root': { height: 24, py: 0 },
    bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
    {!fullscreen && <>
      <Tooltip title={t('backToList')} arrow>
        <IconButton size="small" aria-label={t('backToList')} onClick={onBack}><ArrowBackIcon fontSize="small" /></IconButton>
      </Tooltip>
      <FolderOpenIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
      <Typography component="button" type="button" variant="caption" color="text.secondary" dir="auto" noWrap translate="no" onClick={onBack}
        sx={{ minWidth: 0, p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer', '&:hover': { color: 'primary.main' } }}>
        {folder}
      </Typography>
      <Typography variant="caption" color="text.disabled" aria-hidden="true">/</Typography>
      <Typography component="h1" variant="body2" fontWeight={600} dir="auto" noWrap translate="no" title={filename}
        sx={{ minWidth: 0, maxWidth: { xs: '34vw', md: '42vw' } }}>{filename}</Typography>
      {tags}
      <Box sx={{ flex: 1 }} />
      <Box ref={progressRef} data-testid="viewer-header-progress" sx={{
        display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1,
        flex: '0 1 min(24vw, 380px)', minWidth: 0, overflow: 'hidden', containerType: 'inline-size',
        '&:empty': { display: 'none' },
        '@container (width < 180px)': { '& [role="status"]': { display: 'none' } },
        '@container (width < 100px)': { '& [data-testid="viewer-load-progress"]': { display: 'none' } },
      }} />
      {children}
    </>}
    <Tooltip title={fullscreenLabel} arrow>
      <IconButton size="small" aria-label={fullscreenLabel} onClick={onToggleFullscreen}
        sx={fullscreen ? (theme) => ({
          position: 'fixed', top: theme.spacing(1), right: theme.spacing(2), zIndex: 30, bgcolor: 'background.paper', boxShadow: 2,
          '&:hover': { bgcolor: 'background.paper', boxShadow: 4 },
        }) : { alignSelf: 'flex-start', flexShrink: 0 }}>
        {fullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />}
      </IconButton>
    </Tooltip>
  </Box>;
}
