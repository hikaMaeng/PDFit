import { configurePdfitBrowserAccount, gestureBindings, createPdfitServiceApp, enableFreeDriveTags, ViewerPopupFrame } from '@pdfit/pdfit/client/service';
import { createServiceAssistant } from './botAssistant';
import type { FreeSession } from './auth/api';
import { settingsNavItem } from './nav/settingsNavItem';
import { settingsRoute } from './routes/settingsRoute';
import ShareRecipientDialog from './pages/sharing/ShareRecipientDialog';
import { readShare } from './pages/sharing/api';
import { SHARED_INBOX_PATH, SHARE_OUTGOING, parseBookGrants } from '@pdfit/pdfit/common/protocol/book-sharing';
import SharedInboxPage from './pages/sharing/SharedInboxPage';
import SharedInboxSidebar from './pages/sharing/SharedInboxSidebar';
import { DriveBookCollection, DriveLibrary, DriveMountedFolder, DriveSidebarSections } from './pages/drive/DriveLibrary';

export function createAuthenticatedService(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  void gestureBindings.connectAccount();
  enableFreeDriveTags();
  return createPdfitServiceApp({
    AssistantExtension: createServiceAssistant(ViewerPopupFrame),
    appName: 'PDFit',
    appVersion: document.querySelector<HTMLMetaElement>('meta[name="pdfit-version"]')?.content ?? '0.0.0',
    extraRoutes: [settingsRoute, { path: SHARED_INBOX_PATH + '/:senderId?', element: <SharedInboxPage /> }, { path: '/drive', element: <DriveLibrary /> },
      { path: '/drive/library', element: <DriveBookCollection /> }, { path: '/drive/:mountId', element: <DriveMountedFolder /> }],
    extraFolderSections: (onNavigate, folderSx, subfolderSx) => (
      <DriveSidebarSections onNavigate={onNavigate} folderSx={folderSx} subfolderSx={subfolderSx} />
    ),
    extraSidebarItems: [settingsNavItem],
    loadBookGrants: (folder, filename, signal) =>
      readShare(SHARE_OUTGOING + '?' + new URLSearchParams({ folder, filename }), parseBookGrants, signal),
    ShareDialog: ShareRecipientDialog,
    beforeFolders: (onNavigate, rowSx) => <SharedInboxSidebar onNavigate={onNavigate} rowSx={rowSx} />,
    // Covers are rendered by the server's hourly thumbnail task, not in the browser.
    serverThumbnails: true,
    contentSearch: true,
    recentBooks: true,
  });
}
