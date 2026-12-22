import { lazy, useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { usePdfitFrontConfig } from './context.js';
import Layout from './layout/Layout';
import FolderPage from './pages/FolderPage';
import HomePage from './pages/HomePage';
import BackgroundSyncIndicator from './components/BackgroundSyncIndicator.js';
import { UNTAGGED_PATH } from './model/untagged.js';
import { FAVORITES_PATH } from './model/favorites.js';
import { RECENT_BOOKS_PATH } from './model/recentBooks.js';
import { TAG_INDEX_PATH } from './model/tagIndex.js';

import { CALENDAR_PAGE } from '../common/protocol/calendar/index.js';

const CalendarPage = lazy(() => import('./pages/calendar/index.js'));
const PdfViewerPage = lazy(() => import('./pages/PdfViewerPage.js'));
const TagPage = lazy(() => import('./pages/TagPage.js'));
const TagIndexPage = lazy(() => import('./pages/TagIndexPage.js'));
const BookmarkPage = lazy(() => import('./pages/BookmarkPage.js'));
const SearchPage = lazy(() => import('./pages/SearchPage.js'));

function warmRouteModulesAfterFirstPaint(): () => void {
  const warm = () => {
    // Route code and PDF.js are allowed to download immediately, but no
    // initial render waits for either import to finish.
    void import('./pdfjs.js').then(({ loadPdfJs }) => loadPdfJs());
    void import('./pages/PdfViewerPage.js');
    void import('./pages/TagPage.js');
    void import('./pages/BookmarkPage.js');
  };

  // Warm only after the initial shell data has rendered. This is render-driven
  // rather than an arbitrary time delay, and PDF.js still loads automatically.
  const onInitialRendered = () => window.requestAnimationFrame(warm);
  window.addEventListener('pdfit-initial-rendered', onInitialRendered, { once: true });

  return () => {
    window.removeEventListener('pdfit-initial-rendered', onInitialRendered);
  };
}

export default function App() {
  const { extraRoutes, recentBooks } = usePdfitFrontConfig();

  // Start heavy route/PDF.js downloads after the first browser paint. This
  // keeps the first screen responsive while warming the viewer in parallel.
  useEffect(() => warmRouteModulesAfterFirstPaint(), []);

  return (
    <>
      <BackgroundSyncIndicator />
      <Routes>
        <Route path="/viewer/:folder/:filename" element={<PdfViewerPage />} />
        <Route element={<Layout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/folder/:name" element={<FolderPage />} />
          <Route path={CALENDAR_PAGE} element={<CalendarPage />} />
          <Route path="/bookmarks" element={<BookmarkPage />} />
          <Route path="/tag/:name" element={<TagPage />} />
          <Route path={UNTAGGED_PATH} element={<TagPage untagged />} />
          <Route path={FAVORITES_PATH} element={<TagPage favorites />} />
          {recentBooks && <Route path={RECENT_BOOKS_PATH} element={<TagPage key={RECENT_BOOKS_PATH} recent />} />}
          <Route path={TAG_INDEX_PATH} element={<TagIndexPage />} />
          <Route path="/search" element={<SearchPage />} />
          {extraRoutes.map((route) => (
            <Route key={route.path} path={route.path} element={route.element} />
          ))}
        </Route>
      </Routes>
    </>
  );
}
