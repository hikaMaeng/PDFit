import { useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@mui/material';
import AddToDriveOutlined from '@mui/icons-material/AddToDriveOutlined';
import BookmarksOutlined from '@mui/icons-material/BookmarksOutlined';
import FolderOpenOutlined from '@mui/icons-material/FolderOpenOutlined';
import GridViewOutlined from '@mui/icons-material/GridViewOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import { Link } from 'react-router-dom';
import { usePdfitFrontConfig } from '../context';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { FAVORITES_PATH } from '../model/favorites';
import { libraryFoldersModel } from '../model/libraryFoldersModel';
import { RECENT_BOOKS_PATH } from '../model/recentBooks';
import { TAG_INDEX_PATH } from '../model/tagIndex';
import { UNTAGGED_PATH } from '../model/untagged';
import { HomeIntroduction, type IntroTab } from './home/Introduction';
import { RSC } from './home/resource';

const buttonLayout = {
  minHeight: 42,
  textAlign: 'start',
  whiteSpace: 'normal',
  '& .MuiButton-startIcon': { marginInlineStart: '-4px', marginInlineEnd: '8px' },
} as const;

export default function HomePage() {
  const { t } = usePdfitI18n();
  const { extraRoutes, navigationGuard, recentBooks } = usePdfitFrontConfig();
  const hasLocalAi = extraRoutes.some(({ path }) => path === '/settings');
  const hasDrive = extraRoutes.some(({ path }) => path === '/drive');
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
  } satisfies Record<IntroTab, ReactNode>;

  return <HomeIntroduction hasLocalAi={hasLocalAi} hasDrive={hasDrive} recentBooks={recentBooks} tabActions={actions}
    primaryActions={<>
      {libraryButton}
      <Button component={Link} to={destination(TAG_INDEX_PATH)} variant="outlined" startIcon={<GridViewOutlined />} sx={buttonLayout}>
        {t(RSC.openTagIndex)}
      </Button>
    </>} />;
}
