import { configurePdfitBrowserAccount, createPdfitServiceApp, enableFreeDriveTags } from '@pdfit/pdfit/client/service';
import type { FreeSession } from './auth/api';
import { settingsNavItem } from './nav/settingsNavItem';
import { settingsRoute } from './routes/settingsRoute';
import ShareOutlinedIcon from '@mui/icons-material/ShareOutlined';
import { SHARED_BOOKS_PAGE } from '@pdfit/pdfit/common/protocol/book-sharing';
import SharingPage from './pages/sharing/SharingPage';
import { DriveBookCollection, DriveLibrary, DriveMountedFolder, DriveSidebarAction, DriveSidebarFolders } from './pages/drive/DriveLibrary';

export function createAuthenticatedService(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  enableFreeDriveTags();
  return createPdfitServiceApp({
    appName: 'PDFit',
    appVersion: __APP_VERSION__,
    extraRoutes: [settingsRoute, { path: SHARED_BOOKS_PAGE, element: <SharingPage /> }, { path: '/drive', element: <DriveLibrary /> },
      { path: '/drive/library', element: <DriveBookCollection /> }, { path: '/drive/:mountId', element: <DriveMountedFolder /> }],
    extraFolderAction: (onNavigate) => <DriveSidebarAction onNavigate={onNavigate} />,
    extraFolderRows: (onNavigate, folderSx, subfolderSx) => (
      <DriveSidebarFolders onNavigate={onNavigate} folderSx={folderSx} subfolderSx={subfolderSx} />
    ),
    extraSidebarItems: [settingsNavItem, {
      label: 'Book sharing', localizedLabels: { ko: '책 공유' }, icon: <ShareOutlinedIcon />, path: SHARED_BOOKS_PAGE, placement: 'primary',
    }],
    // Covers are rendered by the server's hourly thumbnail task, not in the browser.
    serverThumbnails: true,
    contentSearch: true,
    recentBooks: true,
  });
}
