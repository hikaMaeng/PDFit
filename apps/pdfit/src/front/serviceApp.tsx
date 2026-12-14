import { configurePdfitBrowserAccount, createPdfitServiceApp, enableFreeDriveTags } from '@pdfit/pdfit/client/service';
import type { FreeSession } from './auth/api';
import { settingsNavItem } from './nav/settingsNavItem';
import { settingsRoute } from './routes/settingsRoute';
import ShareRecipientDialog from './pages/sharing/ShareRecipientDialog';
import ReceivedBooks from './pages/sharing/ReceivedBooks';
import { DriveBookCollection, DriveLibrary, DriveMountedFolder, DriveSidebarSections } from './pages/drive/DriveLibrary';

export function createAuthenticatedService(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  enableFreeDriveTags();
  return createPdfitServiceApp({
    appName: 'PDFit',
    appVersion: __APP_VERSION__,
    extraRoutes: [settingsRoute, { path: '/drive', element: <DriveLibrary /> },
      { path: '/drive/library', element: <DriveBookCollection /> }, { path: '/drive/:mountId', element: <DriveMountedFolder /> }],
    extraFolderSections: (onNavigate, folderSx, subfolderSx) => (
      <DriveSidebarSections onNavigate={onNavigate} folderSx={folderSx} subfolderSx={subfolderSx} />
    ),
    extraSidebarItems: [settingsNavItem],
    ShareDialog: ShareRecipientDialog,
    recentBooksExtra: <ReceivedBooks />,
    // Covers are rendered by the server's hourly thumbnail task, not in the browser.
    serverThumbnails: true,
    contentSearch: true,
    recentBooks: true,
  });
}
