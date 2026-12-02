import ReactDOM from 'react-dom/client';
import { createPdfitServiceApp } from '@pdfit/pdfit/client/service';
import { settingsNavItem } from './nav/settingsNavItem';
import { settingsRoute } from './routes/settingsRoute';

import { DriveLibrary, DriveMountedFolder, DriveSidebarAction, DriveSidebarFolders } from './pages/drive/DriveLibrary';

const App = createPdfitServiceApp({
  appName: 'PDFit',
  appVersion: __APP_VERSION__,
  extraRoutes: [settingsRoute, { path: '/drive', element: <DriveLibrary /> }, { path: '/drive/:mountId', element: <DriveMountedFolder /> }],
  extraFolderAction: (onNavigate) => <DriveSidebarAction onNavigate={onNavigate} />,
  extraFolderRows: (onNavigate) => <DriveSidebarFolders onNavigate={onNavigate} />,
  extraSidebarItems: [settingsNavItem],
  // Covers are rendered by the server's hourly thumbnail task, not in the browser.
  serverThumbnails: true,
  contentSearch: true,
  recentBooks: true,
});

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
