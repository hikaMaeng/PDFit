import { configurePdfitBrowserAccount, createPdfitServiceApp, enableFreeDriveTags } from '@pdfit/pdfit/client/service';
import type { FreeSession } from './auth/api';
import { settingsNavItem } from './nav/settingsNavItem';
import { settingsRoute } from './routes/settingsRoute';
import { DriveBookCollection, DriveLibrary, DriveMountedFolder, DriveSidebarAction, DriveSidebarFolders } from './pages/drive/DriveLibrary';

export function createAuthenticatedService(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  enableFreeDriveTags();
  return createPdfitServiceApp({
    appName: 'PDFit',
    appVersion: __APP_VERSION__,
    extraRoutes: [settingsRoute, { path: '/drive', element: <DriveLibrary /> },
      { path: '/drive/library', element: <DriveBookCollection /> }, { path: '/drive/:mountId', element: <DriveMountedFolder /> }],
    extraFolderAction: (onNavigate) => <DriveSidebarAction onNavigate={onNavigate} />,
    extraFolderRows: (onNavigate) => <DriveSidebarFolders onNavigate={onNavigate} />,
    extraSidebarItems: [settingsNavItem],
    // Covers are rendered by the server's hourly thumbnail task, not in the browser.
    serverThumbnails: true,
    contentSearch: true,
    recentBooks: true,
  });
}
