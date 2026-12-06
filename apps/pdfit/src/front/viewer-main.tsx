import { lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { createPdfitViewerApp } from '@pdfit/pdfit/client/viewer';

const FreeDriveReader = lazy(() => import('@pdfit/pdfit/front/pages/FreeDriveReader'));

const App = createPdfitViewerApp({
  extraRoutes: [{ path: '/drive/:mountId/:fileId', element: <FreeDriveReader /> }],
  appName: 'PDFit Viewer',
  appVersion: __APP_VERSION__,
  bookBotEnabled: true,
  pageTranslationEnabled: true,
  studyComicEnabled: true,
  contentSearch: true,
});

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
