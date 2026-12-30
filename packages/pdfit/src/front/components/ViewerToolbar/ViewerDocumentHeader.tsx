import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { alpha, Box, ClickAwayListener, IconButton, Tooltip, Typography, useMediaQuery } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import MenuIcon from '@mui/icons-material/Menu';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { toolbarLabels } from './resource.js';

export function usePhoneViewer() {
  const compact = useMediaQuery('(max-width: 479.95px), (max-width: 959.95px) and (max-height: 479.95px)');
  const ipad = typeof navigator !== 'undefined' && (/iPad/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  return compact && !ipad;
}

// Keep the controls in the reader's React tree while rendering them beside the title.
export const ViewerToolbarTarget = createContext<RefObject<HTMLDivElement> | null>(null);

export function ViewerMain({ children }: { children: ReactNode }) {
  const target = useRef<HTMLDivElement>(null);
  return <ViewerToolbarTarget.Provider value={target}>
    <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100vh',
      '@supports (height: 100dvh)': { height: '100dvh' }, minHeight: 0, overflow: 'hidden' }}>
      {children}
    </Box>
  </ViewerToolbarTarget.Provider>;
}

export default function ViewerDocumentHeader({ folder, filename, onBack, progressRef, tags, children }: {
  folder: string;
  filename: string;
  onBack: () => void;
  progressRef: (host: HTMLDivElement | null) => void;
  tags?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = usePdfitI18n();
  const target = useContext(ViewerToolbarTarget);
  const phone = usePhoneViewer();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!phone) setOpen(false); }, [phone]);

  return <ClickAwayListener onClickAway={() => setOpen(false)}>
    <Box component="header" dir="ltr" onKeyDown={event => {
      if (open && event.key === 'Escape') { setOpen(false); toggle.current?.focus(); }
    }} sx={phone ? {
      position: 'fixed', right: 'max(8px, env(safe-area-inset-right))', top: 'max(8px, env(safe-area-inset-top))',
      zIndex: 30, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5,
    } : { flexShrink: 0, position: 'relative', zIndex: 10 }}>
      {phone && <IconButton ref={toggle} aria-label={open ? t('close') : t('openMenu')} aria-expanded={open}
        aria-controls={menuId} onClick={() => setOpen(value => !value)}
        sx={{ width: 44, height: 44, bgcolor: theme => alpha(theme.palette.background.paper, 0.72),
          color: 'text.primary', boxShadow: 1, '@media (hover: hover)': { '&:hover': { bgcolor: 'background.paper' } } }}>
        <MenuIcon />
      </IconButton>}
      <Box id={menuId} role="toolbar" aria-label={toolbarLabels.controls} sx={{
        display: phone && !open ? 'none' : 'grid', alignItems: 'center', bgcolor: 'background.paper',
        borderBottom: '1px solid', borderColor: 'divider', px: { xs: 1, md: 2 },
        ...(phone ? { width: 'min(360px, calc(100vw - 16px))', maxHeight: 'calc(100dvh - 72px)',
          overflowY: 'auto', boxSizing: 'border-box', borderRadius: 1, boxShadow: 4, py: 1 }
          : { gridTemplateColumns: 'minmax(min(30%, 180px), 1fr) minmax(0, max-content)', columnGap: 1 }),
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 0.5, md: 1.5 }, minWidth: 0,
          overflow: 'hidden', height: phone ? 40 : 24,
          '& > .MuiIconButton-root': { width: 28, height: 24, p: 0 },
          '& > .MuiButton-root': { height: 24, py: 0 },
        }}>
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
            '@container (width < 100px)': { '& [data-testid="viewer-load-progress"]': { display: 'none' } },
          }} />
          {children}
        </Box>
        <Box ref={target} sx={{ display: 'contents' }} />
      </Box>
    </Box>
  </ClickAwayListener>;
}
