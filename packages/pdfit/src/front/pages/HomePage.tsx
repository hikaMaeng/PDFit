import { useSyncExternalStore, type ReactNode } from 'react';
import { Box, Button, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import ArticleOutlined from '@mui/icons-material/ArticleOutlined';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import BookmarksOutlined from '@mui/icons-material/BookmarksOutlined';
import ChatBubbleOutline from '@mui/icons-material/ChatBubbleOutline';
import AddToDriveOutlined from '@mui/icons-material/AddToDriveOutlined';
import DriveFileMoveOutlined from '@mui/icons-material/DriveFileMoveOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import FindInPageOutlined from '@mui/icons-material/FindInPageOutlined';
import FolderOpenOutlined from '@mui/icons-material/FolderOpenOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import GitHub from '@mui/icons-material/GitHub';
import GridViewOutlined from '@mui/icons-material/GridViewOutlined';
import HistoryOutlined from '@mui/icons-material/HistoryOutlined';
import LabelOutlined from '@mui/icons-material/LabelOutlined';
import ManageSearchOutlined from '@mui/icons-material/ManageSearchOutlined';
import MenuBookOutlined from '@mui/icons-material/MenuBookOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import TextSnippetOutlined from '@mui/icons-material/TextSnippetOutlined';
import TranslateOutlined from '@mui/icons-material/TranslateOutlined';
import { Link, useSearchParams } from 'react-router-dom';
import { usePdfitFrontConfig } from '../context';
import type { PdfitMessageKey } from '../i18n/messages';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { FAVORITES_PATH } from '../model/favorites';
import { libraryFoldersModel } from '../model/libraryFoldersModel';
import { RECENT_BOOKS_PATH } from '../model/recentBooks';
import { TAG_INDEX_PATH } from '../model/tagIndex';
import { UNTAGGED_PATH } from '../model/untagged';
import { RSC } from './home/resource';
import { HomePreview } from './home/Preview';

type Feature = { icon: ReactNode; title: PdfitMessageKey; description: PdfitMessageKey };
const tabs = [
  { id: 'library', label: RSC.libraryTab, title: RSC.libraryTitle, icon: <FolderOutlined /> },
  { id: 'reading', label: RSC.readingTab, title: RSC.readingTitle, icon: <MenuBookOutlined /> },
  { id: 'notes', label: RSC.notesTab, title: RSC.notesTitle, icon: <BookmarksOutlined /> },
  { id: 'ocr', label: RSC.ocrTab, title: RSC.ocrTitle, icon: <TextSnippetOutlined /> },
  { id: 'ai', label: RSC.aiTab, title: RSC.aiTitle, icon: <AutoAwesomeOutlined /> },
  { id: 'drive', label: RSC.driveTab, title: RSC.driveTitle, icon: <AddToDriveOutlined /> },
] as const;
type TabId = typeof tabs[number]['id'];

const buttonLayout = {
  minHeight: 42,
  textAlign: 'start',
  whiteSpace: 'normal',
  '& .MuiButton-startIcon': { marginInlineStart: '-4px', marginInlineEnd: '8px' },
} as const;

function FeatureList({ features }: { features: Feature[] }) {
  const { t } = usePdfitI18n();
  return <Box component="ul" role="list" sx={{
    listStyle: 'none', p: 0, m: 0, display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)', gap: 1,
  }}>
    {features.map(({ icon, title, description }) => <Box key={title} component="li" sx={{
      display: 'flex', alignItems: 'flex-start', gap: 1.25, p: 1.5, minWidth: 0,
      border: '1px solid', borderColor: 'divider', borderRadius: 2, bgcolor: 'background.default',
    }}>
      <Box aria-hidden="true" sx={{
        display: 'grid', flexShrink: 0, placeItems: 'center', width: 34, height: 34, borderRadius: 1,
        color: 'primary.main', bgcolor: (theme) => alpha(theme.palette.primary.main, 0.11),
      }}>{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography component="h3" fontSize="1rem" fontWeight={750}>{t(title)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.4, lineHeight: 1.65 }}>{t(description)}</Typography>
      </Box>
    </Box>)}
  </Box>;
}

export default function HomePage() {
  const { t } = usePdfitI18n();
  const { extraRoutes, navigationGuard, recentBooks } = usePdfitFrontConfig();
  const hasLocalAi = extraRoutes.some(({ path }) => path === '/settings');
  const hasDrive = extraRoutes.some(({ path }) => path === '/drive');
  const availableTabs = tabs.filter(({ id }) => {
    if (id === 'drive') return hasDrive;
    return hasLocalAi || (id !== 'ocr' && id !== 'ai');
  });
  const [params, setParams] = useSearchParams();
  const selectedTab = availableTabs.find(({ id }) => id === params.get('features')) ?? tabs[0];
  useSyncExternalStore(libraryFoldersModel.subscribe, libraryFoldersModel.version, libraryFoldersModel.version);
  const { folders, loadFailed } = libraryFoldersModel;
  const rootFolder = folders.find(({ isRoot }) => isRoot) ?? folders[0];

  const destination = (path: string) => navigationGuard?.(path) ?? path;
  const libraryButton = rootFolder ? (
    <Button component={Link} to={destination('/folder/' + encodeURIComponent(rootFolder.name))} variant="contained"
      startIcon={<FolderOpenOutlined />} sx={buttonLayout}>{t(RSC.openLibrary)}</Button>
  ) : loadFailed ? (
    <Button variant="outlined" onClick={() => void libraryFoldersModel.load()} startIcon={<FolderOpenOutlined />} sx={buttonLayout}>
      {t(RSC.retryLibrary)}
    </Button>
  ) : (
    <Button variant="contained" disabled startIcon={<FolderOpenOutlined />} sx={buttonLayout}>{t(RSC.openLibrary)}</Button>
  );

  const features: Record<TabId, Feature[]> = {
    library: [
      { icon: <DriveFileMoveOutlined fontSize="small" />, title: RSC.organizeTitle, description: RSC.organizeDescription },
      { icon: <ManageSearchOutlined fontSize="small" />, title: RSC.findTitle, description: RSC.findDescription },
      { icon: <GridViewOutlined fontSize="small" />, title: RSC.browseTitle, description: hasLocalAi ? RSC.browseLocalDescription : RSC.browseDescription },
      ...(recentBooks ? [{ icon: <HistoryOutlined fontSize="small" />, title: RSC.recentTitle, description: RSC.recentDescription }] : []),
    ],
    reading: [
      { icon: <MenuBookOutlined fontSize="small" />, title: RSC.viewerTitle, description: RSC.viewerDescription },
      { icon: <FindInPageOutlined fontSize="small" />, title: RSC.outlineTitle, description: hasLocalAi ? RSC.outlineDescription : RSC.outlineCommonDescription },
      ...(hasLocalAi ? [{ icon: <EditOutlined fontSize="small" />, title: RSC.pageEditTitle, description: RSC.pageEditDescription }] : []),
    ],
    notes: [
      { icon: <BookmarksOutlined fontSize="small" />, title: RSC.clipsTitle, description: RSC.clipsDescription },
      { icon: <EditOutlined fontSize="small" />, title: RSC.annotationTitle, description: RSC.annotationDescription },
      { icon: <ChatBubbleOutline fontSize="small" />, title: RSC.commentTitle, description: RSC.commentDescription },
    ],
    ocr: [
      { icon: <TextSnippetOutlined fontSize="small" />, title: RSC.scanTitle, description: RSC.scanDescription },
      { icon: <ArticleOutlined fontSize="small" />, title: RSC.batchScanTitle, description: RSC.batchScanDescription },
      { icon: <TranslateOutlined fontSize="small" />, title: RSC.pageTranslationTitle, description: RSC.pageTranslationDescription },
    ],
    ai: [
      { icon: <FindInPageOutlined fontSize="small" />, title: RSC.bookSearchTitle, description: RSC.bookSearchDescription },
      { icon: <ManageSearchOutlined fontSize="small" />, title: RSC.semanticTitle, description: RSC.semanticDescription },
      { icon: <AutoAwesomeOutlined fontSize="small" />, title: RSC.botTitle, description: RSC.botDescription },
      { icon: <LabelOutlined fontSize="small" />, title: RSC.autoTagTitle, description: RSC.autoTagDescription },
    ],
    drive: [
      { icon: <AddToDriveOutlined fontSize="small" />, title: RSC.driveConnectTitle, description: RSC.driveConnectDescription },
      { icon: <FolderOpenOutlined fontSize="small" />, title: RSC.driveFolderTitle, description: RSC.driveFolderDescription },
      { icon: <MenuBookOutlined fontSize="small" />, title: RSC.driveReadTitle, description: RSC.driveReadDescription },
    ],
  };

  const actions = {
    library: <>
      <Button component={Link} to={destination(UNTAGGED_PATH)} variant="outlined" sx={buttonLayout}>{t(RSC.untagged)}</Button>
      <Button component={Link} to={destination(FAVORITES_PATH)} sx={buttonLayout}>{t(RSC.favorites)}</Button>
      {recentBooks && <Button component={Link} to={destination(RECENT_BOOKS_PATH)} sx={buttonLayout}>{t(RSC.recent)}</Button>}
    </>,
    reading: null,
    notes: <Button component={Link} to={destination('/bookmarks')} variant="outlined" startIcon={<BookmarksOutlined />} sx={buttonLayout}>{t(RSC.viewClips)}</Button>,
    ocr: <Button component={Link} to={destination('/settings')} variant="outlined" startIcon={<SettingsOutlined />} sx={buttonLayout}>{t(RSC.aiSettings)}</Button>,
    ai: <Button component={Link} to={destination('/settings')} variant="outlined" startIcon={<SettingsOutlined />} sx={buttonLayout}>{t(RSC.aiSettings)}</Button>,
    drive: <Button component={Link} to={destination('/drive')} variant="outlined" startIcon={<AddToDriveOutlined />} sx={buttonLayout}>{t(RSC.driveOpen)}</Button>,
  } satisfies Record<TabId, ReactNode>;

  return (
    <Stack spacing={2.5} sx={{ pb: 4, maxWidth: 1380, mx: 'auto', overflowWrap: 'anywhere', '&:lang(ko)': { wordBreak: 'keep-all' } }}>
      <Paper component="header" variant="outlined" sx={{
        display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.6fr) minmax(260px, 1fr)' },
        alignItems: 'center', gap: { xs: 2.5, lg: 5 }, px: { xs: 2.5, md: 4, xl: 5 }, py: { xs: 3, md: 4 }, borderRadius: 3,
        color: '#f1f6ff', borderColor: '#3c608d', background: 'linear-gradient(122deg, #101a2a 12%, #182d4a 100%)',
      }}>
        <Box>
          <Typography component="h1" sx={{ fontSize: { xs: '1.95rem', sm: '2.45rem', xl: '3rem' }, fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.15, color: '#f1f6ff' }}>
            {t(RSC.heroTitle)}
          </Typography>
          <Typography sx={{ maxWidth: '57ch', mt: 1.5, color: '#d5e3f5', lineHeight: 1.65 }}>
            {t(RSC.heroDescription)}
          </Typography>
          <Stack direction="row" flexWrap="wrap" gap={1} sx={{ mt: 2.5,
            '& .MuiButton-contained': { bgcolor: '#b0d5ff', color: '#102746', boxShadow: 'none', '&:hover': { bgcolor: '#c9e3ff' } },
            '& .MuiButton-outlined': { color: '#e1edfc', borderColor: '#829cbe' },
            '& .MuiButton-contained.Mui-disabled': { bgcolor: '#2a3b53', color: '#b5c2d6' },
          }}>
            {libraryButton}
            <Button component={Link} to={destination(TAG_INDEX_PATH)} variant="outlined" startIcon={<GridViewOutlined />} sx={buttonLayout}>
              {t(RSC.openTagIndex)}
            </Button>
          </Stack>
        </Box>
        <Box component="aside" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, p: { xs: 1.75, md: 2.25 },
          minWidth: 0, border: '1px solid #7897bf54', borderRadius: 2, bgcolor: '#0c192b58' }}>
          <Box aria-hidden="true" sx={{ display: { xs: 'none', sm: 'grid' }, placeItems: 'center', flexShrink: 0, width: 40, height: 40,
            color: '#b0d5ff', bgcolor: '#8bbbff21', borderRadius: 1.25 }}><MenuBookOutlined fontSize="small" /></Box>
          <Box>
            <Typography component="h2" fontSize="1rem" fontWeight={750}>{t(RSC.startTitle)}</Typography>
            <Typography variant="body2" sx={{ color: '#d5e3f5', mt: 0.5, lineHeight: 1.65 }}>{t(RSC.startDescription)}</Typography>
            {hasLocalAi && <Typography variant="body2" sx={{ color: '#d5e3f5', mt: 0.8, lineHeight: 1.65 }}>{t(RSC.modelSetup)}</Typography>}
          </Box>
        </Box>
      </Paper>

      <Paper variant="outlined" sx={{ minWidth: 0, borderRadius: 3, overflow: 'hidden' }}>
        <Tabs value={selectedTab.id} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile selectionFollowsFocus
          aria-label={t(RSC.featuresLabel)} onChange={(_, tab: TabId) => {
            const next = new URLSearchParams(params);
            if (tab === 'library') next.delete('features'); else next.set('features', tab);
            setParams(next, { replace: true });
          }} sx={{
            px: { xs: 0.5, md: 1.25 }, borderBlockEnd: '1px solid', borderColor: 'divider',
            '& .MuiTabs-indicator': { height: 3, borderRadius: 1 },
          }}>
          {availableTabs.map(({ id, label, icon }) => (
            <Tab key={id} value={id} id={'home-tab-' + id} aria-controls={'home-panel-' + id}
              label={t(label)} icon={icon} iconPosition="start" sx={{
                minHeight: 55, minWidth: 'auto', px: { xs: 1.4, md: 2.2 }, fontWeight: 700, gap: 0.85,
                '& .MuiTab-iconWrapper': { fontSize: '1.14rem', marginInline: 0 },
                '&.Mui-selected': { bgcolor: (theme) => alpha(theme.palette.primary.main, 0.08) },
                '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -3 },
              }} />
          ))}
        </Tabs>

        {availableTabs.map(({ id, title }) => <Box key={id} role="tabpanel" id={'home-panel-' + id}
          aria-labelledby={'home-tab-' + id} hidden={selectedTab.id !== id} tabIndex={selectedTab.id === id ? 0 : -1}>
          {selectedTab.id === id && <Stack gap={2} sx={{ p: { xs: 2, md: 3 } }}>
            <Typography component="h2" variant="h5" fontWeight={760}>{t(title)}</Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.7fr) minmax(0, 1fr)' }, alignItems: 'start', gap: { xs: 2, md: 3 } }}>
              <HomePreview section={id} />
              <Stack spacing={1.5} sx={{ minWidth: 0 }}>
                <FeatureList features={features[id]} />
                {actions[id] && <Stack direction="row" flexWrap="wrap" gap={1}>{actions[id]}</Stack>}
              </Stack>
            </Box>
          </Stack>}
        </Box>)}
      </Paper>

      <Box component="footer" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, borderBlockStart: '1px solid', borderColor: 'divider', pt: 0.75 }}>
        <Button component="a" href="https://github.com/hikaMaeng/PDFit" target="_blank" rel="noreferrer" color="inherit" startIcon={<GitHub />} sx={buttonLayout}>{t(RSC.source)}</Button>
        <Button component="a" href="https://github.com/hikaMaeng/PDFit/blob/main/CHANGELOG.md" target="_blank" rel="noreferrer" color="inherit" startIcon={<ArticleOutlined />} sx={buttonLayout}>{t(RSC.changelog)}</Button>
      </Box>
    </Stack>
  );
}
