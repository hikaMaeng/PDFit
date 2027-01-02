import { Box, Button, List, ListItem, ListItemButton, ListItemIcon, ListItemText, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import GridViewIcon from '@mui/icons-material/GridView';
import ViewListIcon from '@mui/icons-material/ViewList';
import { Link } from 'react-router-dom';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import RootFolderBadge from './RootFolderBadge.js';

export function LibraryFolderTitle({ name, parent, isRoot }: { name: string; parent?: { name: string; href: string }; isRoot?: boolean }) {
  return <Box data-testid="folder-title-row" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    <FolderOpenIcon sx={{ fontSize: 32, color: 'primary.main' }} />
    <Box data-testid="folder-title-summary" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
      {parent && <Button component={Link} to={parent.href} size="small" translate="no">{parent.name}</Button>}
      <Typography component="h1" variant="h5" fontWeight={700} translate="no">{name}</Typography>
      {isRoot && <RootFolderBadge />}
    </Box>
  </Box>;
}

export function LibrarySubfolders({ folders }: { folders: { name: string; href: string; count?: number }[] }) {
  const { t } = usePdfitI18n();
  if (!folders.length) return null;
  return <List dense aria-label={t('folders')} sx={{ mb: 2 }}>
    {folders.map(({ name, href, count }) => <ListItem key={href} disablePadding>
      <ListItemButton component={Link} to={href}>
        <ListItemIcon><FolderOpenIcon fontSize="small" /></ListItemIcon>
        <ListItemText primary={name} primaryTypographyProps={{ translate: 'no' }} />
        {count !== undefined && <Typography variant="caption" color="text.secondary">{t('pdfCount', { count })}</Typography>}
      </ListItemButton>
    </ListItem>)}
  </List>;
}

export type LibraryView = 'list' | 'covers';

export function LibraryViewToggle({ view, onChange }: { view: LibraryView; onChange: (view: LibraryView) => void }) {
  const { t } = usePdfitI18n();
  return <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, value: LibraryView | null) => {
    if (value) onChange(value);
  }} aria-label={t(view === 'list' ? 'listView' : 'coverView')} sx={{
    ml: 1.5, p: 0.25, flexShrink: 0, borderRadius: 1.25, bgcolor: 'action.hover',
    '& .MuiToggleButton-root': { px: 1, border: 0, borderRadius: 1, color: 'text.secondary' },
    '& .Mui-selected': { bgcolor: 'rgba(148, 163, 184, 0.18)', color: 'text.primary' },
  }}>
    <ToggleButton value="list" aria-label={t('listView')}>
      <Tooltip title={t('listView')} arrow><Box component="span" sx={{ display: 'flex' }}><ViewListIcon fontSize="small" /></Box></Tooltip>
    </ToggleButton>
    <ToggleButton value="covers" aria-label={t('coverView')}>
      <Tooltip title={t('coverView')} arrow><Box component="span" sx={{ display: 'flex' }}><GridViewIcon fontSize="small" /></Box></Tooltip>
    </ToggleButton>
  </ToggleButtonGroup>;
}
