import { lazy } from 'react';
import { configurePdfitBrowserAccount, gestureBindings, createPdfitViewerApp, ViewerPopupFrame } from '@pdfit/pdfit/client/viewer';
import { createBotAssistant } from './botAssistant';
import type { FreeSession } from './auth/api';
import { SHARED_BOOK_VIEWER } from '@pdfit/pdfit/common/protocol/book-sharing';

const SharedReader = lazy(() => import('./pages/sharing/SharedReader'));
const FreeDriveReader = lazy(() => import('@pdfit/pdfit/front/pages/FreeDriveReader'));

export function createAuthenticatedViewer(session: FreeSession) {
  configurePdfitBrowserAccount(session.accountId);
  void gestureBindings.connectAccount();
  return createPdfitViewerApp({
    AssistantExtension: createBotAssistant(ViewerPopupFrame),
    extraRoutes: [{ path: '/drive/:mountId/:fileId', element: <FreeDriveReader /> },
      { path: SHARED_BOOK_VIEWER + '/:id', element: <SharedReader /> }],
    appName: 'PDFit Viewer',
    appVersion: document.querySelector<HTMLMetaElement>('meta[name="pdfit-version"]')?.content ?? '0.0.0',
    bookBotEnabled: true,
    pageTranslationEnabled: true,
    studyComicEnabled: true,
    contentSearch: true,
  });
}
