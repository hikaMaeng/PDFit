import { lazy } from 'react';
import { configurePdfitBrowserAccount, createPdfitViewerApp } from '@pdfit/pdfit/client/viewer';
import type { FreeSession } from './auth/api';

const FreeDriveReader = lazy(() => import('@pdfit/pdfit/front/pages/FreeDriveReader'));

export function createAuthenticatedViewer(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  return createPdfitViewerApp({
    extraRoutes: [{ path: '/drive/:mountId/:fileId', element: <FreeDriveReader /> }],
    appName: 'PDFit Viewer',
    appVersion: __APP_VERSION__,
    bookBotEnabled: true,
    pageTranslationEnabled: true,
    studyComicEnabled: true,
    contentSearch: true,
  });
}
