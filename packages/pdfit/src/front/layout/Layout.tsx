import React, { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { Box, Button, CircularProgress, Fade, IconButton, Stack, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import MenuIcon from '@mui/icons-material/Menu';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import LNB from './LNB';
import { UNTAGGED_PATH } from '../model/untagged.js';
import { FAVORITES_PATH } from '../model/favorites.js';
import { RECENT_BOOKS_PATH } from '../model/recentBooks.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { usePdfitFrontConfig } from '../context.js';
import { assistantTabId, invalidateAssistantContent, uploadAssistantCover, runAssistantPreferenceAction, openAssistantDriveBook, type AssistantHost } from '../assistantHost.js';
import { openViewer } from '../viewer/openViewer.js';
import { freeDriveFolderHref, freeDriveLibrary } from '../model/freeDriveModel.js';

function RouteErrorState() {
  const { t } = usePdfitI18n();
  return (
    <Stack minHeight="60vh" alignItems="center" justifyContent="center" spacing={2} textAlign="center">
      <Typography variant="h6">{t('routeLoadFailed')}</Typography>
      <Typography color="text.secondary">{t('reloadAndRetry')}</Typography>
      <Button variant="contained" onClick={() => window.location.reload()}>{t('retry')}</Button>
    </Stack>
  );
}

class RouteContentBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('PDFit route rendering failed.', error, info);
  }

  render(): ReactNode {
    if (this.state.error) {
      return <RouteErrorState />;
    }

    return this.props.children;
  }
}

function RouteLoadingState() {
  const { t } = usePdfitI18n();
  return (
    <Stack minHeight="60vh" alignItems="center" justifyContent="center" spacing={2}>
      <CircularProgress size={32} />
      <Typography color="text.secondary">{t('loadingScreen')}</Typography>
    </Stack>
  );
}

export default function Layout() {
  const { t, ui } = usePdfitI18n();
  const theme = useTheme();
  const isTabletDrawer = useMediaQuery('(min-width: 720px) and (max-width: 899.95px) and (pointer: coarse)');
  const location = useLocation();
  const navigate = useNavigate();
  const { AssistantExtension } = usePdfitFrontConfig();
  const assistantLocation = React.useRef(location);
  assistantLocation.current = location;
  const assistantHost = React.useMemo<AssistantHost>(() => ({
    snapshot: () => ({ tabId: assistantTabId(), surface: 'library', location: assistantLocation.current.pathname + assistantLocation.current.search }),
    async execute(action, args) {
      if (action === 'host.invalidate') return invalidateAssistantContent(args);
      if (action === 'cover.upload') return uploadAssistantCover(args);
      if (action === 'drive.open_book') return openAssistantDriveBook(args);
      if (['library.preferences', 'settings.media', 'host.gesture_refresh'].includes(action)) return runAssistantPreferenceAction(action, args);
      if (action === 'settings.account_open') { navigate('/settings?tab=account'); return { destination: '/settings?tab=account' }; }
      if (['drive.connect', 'drive.cancel_connect', 'drive.connection_state'].includes(action)) {
        freeDriveLibrary.initialize();
        await freeDriveLibrary.load();
        if (action !== 'drive.connection_state' && freeDriveLibrary.busy) throw new Error('Drive connection is already being updated.');
        if (action === 'drive.connect') {
          navigate('/drive');
          if (!freeDriveLibrary.waiting) {
            const popup = window.open('about:blank', '_blank');
            await freeDriveLibrary.connect(url => { if (popup && !popup.closed) popup.location.replace(url); });
            if (!freeDriveLibrary.authorizationUrl) popup?.close();
          }
        } else if (action === 'drive.cancel_connect') await freeDriveLibrary.cancel();
        return { waiting: freeDriveLibrary.waiting, busy: freeDriveLibrary.busy, error: freeDriveLibrary.error,
          accounts: freeDriveLibrary.state?.accounts.map(account => ({ id: account.id })) ?? [],
          status: freeDriveLibrary.error ? 'failed' : freeDriveLibrary.waiting ? 'pending' : 'done' };
      }
      if (action === 'library.navigate') {
        const name = typeof args.name === 'string' ? args.name : undefined;
        const destinations: Record<string, string> = { home: '/', recent: RECENT_BOOKS_PATH, favorites: FAVORITES_PATH, tags: '/tag-index', calendar: '/calendar',
          bookmarks: '/bookmarks', untagged: UNTAGGED_PATH, drive: '/drive',
          search: '/search?' + new URLSearchParams({ q: typeof args.query === 'string' ? args.query : '' }),
          shared: '/shared-books' + (typeof args.senderId === 'string' ? '/' + encodeURIComponent(args.senderId) : ''),
          settings: '/settings' + (typeof args.tab === 'string' && ['account', 'ai', 'mcp', 'education', 'media'].includes(args.tab) ? '?tab=' + args.tab : '') };
        if (name) { destinations.folder = '/folder/' + encodeURIComponent(name); destinations.tag = '/tag/' + encodeURIComponent(name); }
        if (typeof args.mountId === 'string') destinations['drive-mount'] = freeDriveFolderHref(args.mountId, typeof args.folderId === 'string' ? args.folderId : null);
        if (args.screen === 'shared-book') {
          if (typeof args.bookId !== 'string' || !args.bookId) throw new Error('The shared book is required.');
          const path = '/viewer/shared-books/' + encodeURIComponent(args.bookId);
          if (!window.open(path, '_blank')) throw new Error('The reader tab could not be opened.');
          return { opened: path };
        }
        const path = typeof args.screen === 'string' ? destinations[args.screen] : undefined;
        if (!path) throw new Error('Invalid library destination.');
        navigate(path);
        return { destination: path };
      }
      if (action === 'library.open_book') {
        const { folder, filename, driveFileId, page } = args;
        if (typeof folder !== 'string' || typeof filename !== 'string' || !filename) throw new Error('Book is required.');
        if (!openViewer({ folder, filename, driveFileId: typeof driveFileId === 'string' ? driveFileId : undefined, page: typeof page === 'number' ? page : undefined })) throw new Error('The reader tab could not be opened.');
        return { opened: filename };
      }
      throw new Error('Action unavailable on this surface.');
    },
  }), [navigate]);
  const isLibraryList = location.pathname.startsWith('/folder/') || location.pathname.startsWith('/tag/') || location.pathname === UNTAGGED_PATH || location.pathname === FAVORITES_PATH || location.pathname === RECENT_BOOKS_PATH || location.pathname === '/bookmarks';
  const mainBackground = 'background.default';
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const closeMobileMenu = React.useCallback(() => setMobileMenuOpen(false), []);
  const [showScrollTop, setShowScrollTop] = React.useState(false);
  const mainRef = React.useRef<HTMLElement | null>(null);

  return (
    <Box sx={{ display: 'flex', height: '100dvh', overflow: 'hidden', backgroundColor: mainBackground }}>
      <LNB mobileOpen={mobileMenuOpen} onMobileClose={closeMobileMenu} />
      <Box
        component="main"
        ref={mainRef}
        onScroll={(event) => setShowScrollTop(event.currentTarget.scrollTop > 480)}
        sx={{
          flexGrow: 1,
          height: '100%',
          boxSizing: 'border-box',
          px: { xs: 2, md: 2.5 },
          '--pdfit-main-padding-y': { xs: '6px', md: '12px' },
          py: 'var(--pdfit-main-padding-y)',
          overflow: 'auto',
          minWidth: 0,
          backgroundColor: mainBackground,
        }}
      >
        <Box sx={{ display: { xs: 'flex', md: 'none' }, alignItems: 'center', gap: 1, mb: 1.5, minHeight: 40, ...(isTabletDrawer ? { position: 'sticky', top: 0, zIndex: theme.zIndex.appBar, bgcolor: mainBackground, borderBottom: '1px solid', borderColor: 'divider' } : {}) }}>
          <IconButton aria-label={t('openMenu')} onClick={() => setMobileMenuOpen(true)} size="small">
            <MenuIcon />
          </IconButton>
          <Box component="img" src="/brand/pdfit-logo-dark.png" alt="" aria-hidden="true" sx={{ width: 36, height: 36, objectFit: 'contain' }} />
          <Typography variant="subtitle1" fontWeight={700}>PDFit</Typography>
        </Box>
        <Box sx={{ width: '100%', maxWidth: 1680, mx: 'auto' }}>
          <RouteContentBoundary>
            <Suspense fallback={<RouteLoadingState />}>
              <Outlet />
            </Suspense>
          </RouteContentBoundary>
        </Box>
        <Fade in={showScrollTop}>
          <Box sx={{ position: 'fixed', right: { xs: 18, md: 28 }, bottom: { xs: 18, md: 28 }, zIndex: 20 }}>
            <Tooltip title={ui("맨 위로")} placement="left" arrow>
              <IconButton
                data-testid="scroll-to-top"
                aria-label={ui("맨 위로")}
                onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
                sx={{
                  width: 46,
                  height: 46,
                  color: 'primary.main',
                  bgcolor: 'background.paper',
                  border: '2px solid',
                  borderColor: 'primary.main',
                  borderRadius: '50%',
                  boxShadow: '0 6px 18px rgba(0, 0, 0, .24)',
                  '&:hover': { color: 'primary.dark', bgcolor: 'action.hover', borderColor: 'primary.dark', transform: 'translateY(-2px)', boxShadow: '0 8px 22px rgba(0, 0, 0, .3)' },
                  '&:focus-visible': { outline: '3px solid', outlineColor: 'primary.light', outlineOffset: 2 },
                  '& svg': { fontSize: 28, stroke: 'currentColor', strokeWidth: 0.5 },
                }}
              >
                <KeyboardArrowUpIcon />
              </IconButton>
            </Tooltip>
          </Box>
        </Fade>
      </Box>
      {AssistantExtension && <AssistantExtension host={assistantHost} surface="library" />}
    </Box>
  );
}
