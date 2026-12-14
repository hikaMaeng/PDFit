import { useState } from 'react';
import { Box, List, ListItem, ListItemButton, Typography, type SxProps, type Theme } from '@mui/material';
import FolderSharedOutlinedIcon from '@mui/icons-material/FolderSharedOutlined';
import { Link, useLocation } from 'react-router-dom';
import { SidebarFolderSection, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { useSharedInbox } from './inbox';
import { senderPath } from './paths';

export default function SharedInboxSidebar({ onNavigate, rowSx }: { onNavigate: () => void; rowSx: SxProps<Theme> }) {
  const { language } = usePdfitI18n();
  const { pathname } = useLocation();
  const { senders, loading, failed } = useSharedInbox();
  const [open, setOpen] = useState(true);
  const korean = language === 'ko';
  return <SidebarFolderSection label={korean ? '공유함' : 'Shared inbox'} testId="lnb-shared-inbox" open={open}
    onToggle={() => setOpen(value => !value)}
    icon={<FolderSharedOutlinedIcon aria-hidden sx={{ fontSize: 16, color: 'primary.main' }} />}>
    {senders.length > 0 ? <List dense disablePadding>
      {senders.map(({ id, email, books }) => {
        const path = senderPath(id);
        const selected = path === pathname;
        return <ListItem key={id} disablePadding>
          <ListItemButton component={Link} to={path} title={email} selected={selected} onClick={onNavigate}
            aria-current={selected ? 'page' : undefined} data-testid="shared-sender-row" sx={rowSx}>
            <Box sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
              <Typography noWrap translate="no" variant="body2" sx={{ fontSize: '0.8rem', flex: 1 }}>{email}</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>{books.length}</Typography>
            </Box>
          </ListItemButton>
        </ListItem>;
      })}
    </List> : <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2, pb: 1 }}>
      {failed ? (korean ? '공유함을 불러오지 못했습니다.' : 'Could not load shared books.')
        : loading ? (korean ? '불러오는 중' : 'Loading') : (korean ? '받은 책이 없습니다.' : 'No shared books.')}
    </Typography>}
  </SidebarFolderSection>;
}
