import { lazy, useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { usePdfitFrontConfig } from '../../../front/context.js';
import Layout from '../../../front/layout/Layout.js';
import FolderPage from '../../../front/pages/FolderPage.js';
import HomePage from '../../../front/pages/HomePage.js';
import { UNTAGGED_PATH } from '../../../front/model/untagged.js';
import { FAVORITES_PATH } from '../../../front/model/favorites.js';
import { RECENT_BOOKS_PATH } from '../../../front/model/recentBooks.js';
import { TAG_INDEX_PATH } from '../../../front/model/tagIndex.js';

import { CALENDAR_PAGE } from '../../../common/protocol/calendar/index.js';

const CalendarPage = lazy(() => import('../../../front/pages/calendar/index.js'));
const TagPage = lazy(() => import('../../../front/pages/TagPage.js'));
const TagIndexPage = lazy(() => import('../../../front/pages/TagIndexPage.js'));
const BookmarkPage = lazy(() => import('../../../front/pages/BookmarkPage.js'));
const SearchPage = lazy(() => import('../../../front/pages/SearchPage.js'));

function warmRouteModulesAfterFirstPaint(): () => void {
  const warm = () => {
    // Start route code and PDF.js after the first paint. The initial service
    // shell never waits for these imports to resolve.
    void import('../../../front/pdfjs.js').then(({ loadPdfJs }) => loadPdfJs());
    void import('../../../front/pages/TagPage.js');
    void import('../../../front/pages/BookmarkPage.js');
  };

  // Warm only after the initial shell data has rendered. This is render-driven
  // rather than an arbitrary time delay, and PDF.js still loads automatically.
  const onInitialRendered = () => window.requestAnimationFrame(warm);
  window.addEventListener('pdfit-initial-rendered', onInitialRendered, { once: true });

  return () => {
    window.removeEventListener('pdfit-initial-rendered', onInitialRendered);
  };
}

export default function PdfitServiceAppRoutes() {
  const { extraRoutes, recentBooks } = usePdfitFrontConfig();

  useEffect(() => warmRouteModulesAfterFirstPaint(), []);

  return (
    <Routes>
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
  );
}
