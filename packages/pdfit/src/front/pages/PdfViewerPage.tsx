import React, { useState, useEffect, useId, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress, IconButton, Snackbar, Tooltip, Typography, useMediaQuery } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import AddToDriveOutlinedIcon from '@mui/icons-material/AddToDriveOutlined';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import { foldersApi } from '../api/folders';
import { useViewerState } from '../hooks/useViewerState';
import PdfGpuViewer from '../components/PdfGpuViewer';
import type { ViewerStatePayload } from '../api/viewerState';
import { ViewerSessionModel } from '../viewer/sessionModel';
import { listBookmarks } from '../api/bookmarks';
import { BookmarkModel } from '../model/bookmarkModel';
import { DEFAULT_COLOR_ADJUSTMENTS, type PdfGpuCaptureResult } from '@pdfgpu/core';
import type { UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { getViewerNavigationModel } from '../model/viewerNavigationModel.js';
import { notifyBookmarkChange, subscribeBookmarkChanges } from '../model/bookmarkEvents.js';
import { createBookmarkOptimistically, deleteBookmarkOptimistically, updateBookmarkOptimistically } from '../model/optimisticBookmarks.js';
import { isPendingUploadDriveFileId, isViewerCommand, registerViewerWindow, viewerDocumentKey } from '../viewer/openViewer.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import DocumentExportDialog from '../components/DocumentExportDialog.js';
import PageOcrDialog from '../components/PageOcrDialog.js';
import { PageTranslationButton, PageTranslationDialog } from '../components/page-translation/index.js';
import { PageOcrToolbarButton, ViewerDocumentActions, ViewerToolbarFrame, type RenderViewerDocumentActions } from '../components/ViewerToolbar/index.js';
import { ViewerIndexBookContext } from '../components/book-index/context.js';
import { pageTranslationModel } from '../model/page-translation/index.js';
import { PAGE_TRANSLATION_CHANGE_EVENT, parseTranslationChange } from '../../common/protocol/page-translation/index.js';
import { handlePageOcrChange, pageOcrModel, refreshPageOcr } from '../model/pageOcr.js';
import { refreshExistingOcrScan } from '../model/ocrScanModel.js';
import { parseClipOcrChange, parsePageOcrChange } from '../../common/protocol/ocr/change.js';
import { addSampleToLibrary, getSampleLibraryStatus } from '../api/samples.js';
import BookMetadataDialog from '../components/BookMetadataDialog.js';
import { usePdfitFrontConfig } from '../context.js';
import { tagsApi } from '../api/tags.js';
import TagChip from '../components/TagChip.js';
import { recordDocumentOpened } from '../model/documentOpenHistory.js';
import { subscribeTagChanges, subscribeTagDetailsChanges } from '../model/tagDetailsEvents.js';
import { outlinesApi } from '../api/outlines.js';
import type { PdfOutlineStorage } from '../viewer/storedOutline.js';
import { FloatingBookComments } from '../components/book-comments/BookCommentsDialog.js';
import { viewerBookCommentsModel } from '../components/book-comments/model.js';
import { bookCommentCountModel } from '../components/book-comments/countModel.js';
import { BookBotButton, BookBotPanel } from '../components/book-bot/BookBot.js';
import { notifyBookContentChange, subscribeBookContentChanges } from '../model/bookContentEvents.js';
import { parseCommentBook } from '../../common/protocol/book-comments/index.js';
import { getBookBotModel } from '../components/book-bot/model.js';
import { ViewerBookSearchContext } from '../components/book-search/context.js';
import { pdfitMetadataScope } from '../cache/metadataCache.js';
import { PageEditDialog } from '../components/page-edit/PageEditDialog.js';
import { PageEditModel, type OnPageEditSaved } from '../components/page-edit/model.js';
import { mapEditedPage, type PdfPageEditEvent } from '../../common/protocol/pdf-page-edit/index.js';
import { createBrowserUuid } from '../browserUuid.js';
import { DocumentLoadSource } from '../viewer/documentLoadSource.js';
import { ViewerLoadSourceIcon } from './ViewerLoadSourceIcon.js';

const noSubscription = () => () => undefined;
const noRevision = () => null;

function decodeRouteParam(value: string | undefined): string {
  let decoded = value ?? '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return decoded;
      decoded = next;
    } catch {
      return decoded;
    }
  }
  return decoded;
}

export default function PdfViewerPage() {
  const { folder, filename } = useParams<{ folder: string; filename: string }>();
  const { search } = useLocation();
  const folderName = decodeRouteParam(folder);
  const fileName = decodeRouteParam(filename);
  const searchParams = new URLSearchParams(search);
  const requestedPage = Number.parseInt(searchParams.get('page') ?? '', 10);
  const requestedDriveFileId = searchParams.get('driveFileId');
  const sample = searchParams.get('sample') === '1';
  return <ViewerDocument key={viewerDocumentKey(folderName, fileName, requestedDriveFileId, sample)}
    {...{ folderName, fileName, requestedPage, requestedDriveFileId, sample }} />;
}

function ViewerDocument({ folderName, fileName, requestedPage, requestedDriveFileId, sample }: {
  folderName: string; fileName: string; requestedPage: number; requestedDriveFileId: string | null; sample: boolean;
}) {
  const { t, ui } = usePdfitI18n();
  const isTabletTouch = useMediaQuery('(min-width: 720px) and (pointer: coarse)');
  const { bookMetadataEnabled, bookResearchAccess, bookBotEnabled, contentSearch, pageTranslationEnabled } = usePdfitFrontConfig();
  const [resolvedDriveFileId, setResolvedDriveFileId] = useState<string | null>(requestedDriveFileId);
  const driveFileId = requestedDriveFileId ?? resolvedDriveFileId;
  const pendingUpload = isPendingUploadDriveFileId(driveFileId);
  const commentsButtonId = useId();
  const commentsPanelId = useId();
  const botButtonId = useId();
  const botPanelId = useId();
  const commentsBookKey = JSON.stringify([folderName, fileName, driveFileId, sample, pendingUpload]);
  const [openCommentsKey, setOpenCommentsKey] = useState<string | null>(null);
  const commentsOpen = openCommentsKey === commentsBookKey;
  useEffect(() => {
    setOpenCommentsKey((current) => current === commentsBookKey ? current : null);
    return () => viewerBookCommentsModel.close();
  }, [commentsBookKey]);
  const initialPageFromUrl = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : null;
  const documentUrl = pendingUpload ? '' : sample && driveFileId
    ? `/api/samples/${encodeURIComponent(driveFileId)}/content`
    : foldersApi.fileUrl(folderName, fileName, driveFileId);
  const canEditPage = !sample && !driveFileId && !pdfitMetadataScope();
  const pageEditor = useMemo(() => canEditPage ? new PageEditModel(documentUrl) : null, [canEditPage, documentUrl]);
  const revision = useSyncExternalStore(pageEditor?.subscribe ?? noSubscription,
    pageEditor?.getDocumentRevision ?? noRevision);
  useEffect(() => {
    if (!pageEditor) return;
    const controller = new AbortController();
    void pageEditor.load(controller.signal);
    return () => controller.abort();
  }, [pageEditor]);
  const pdfUrl = revision ? `${documentUrl}?pageEditRevision=${encodeURIComponent(revision)}` : documentUrl;
  const loadSource = useMemo(() => canEditPage ? new DocumentLoadSource() : undefined, [canEditPage, pdfUrl]);
  const returnToFolder = useCallback(() => {
    // The dedicated viewer is mounted under BrowserRouter basename="/viewer".
    // Leaving through navigate() would keep that basename and reinterpret the
    // service route as another viewer document. Use a full navigation to the
    // service app instead.
    window.location.assign(sample ? '/samples' : `/folder/${encodeURIComponent(folderName)}`);
  }, [folderName, sample]);
  const navigationModel = getViewerNavigationModel(viewerDocumentKey(folderName, fileName, requestedDriveFileId, sample));
  useSyncExternalStore(navigationModel.subscribe, navigationModel.getSnapshot, navigationModel.getSnapshot);
  const initialPage = navigationModel.getRequestedPage() ?? initialPageFromUrl;
  const onPageEditSaved = useCallback<OnPageEditSaved>((page, revision, change) => {
    navigationModel.requestPage(page);
    pageTranslationModel.updateDocument({ folder: folderName, filename: fileName }, revision, change);
  }, [fileName, folderName, navigationModel]);
  const pageEdit = useMemo(() => pageEditor && revision ? { model: pageEditor, onSaved: onPageEditSaved } : undefined,
    [onPageEditSaved, pageEditor, revision]);

  useEffect(() => {
    let active = true;
    if (sample || requestedDriveFileId || !pdfitMetadataScope()) {
      setResolvedDriveFileId(requestedDriveFileId);
      return () => { active = false; };
    }
    setResolvedDriveFileId(null);
    const resolveId = async () => {
      let files = await foldersApi.listFiles(folderName);
      let match = files.find((file) => file.name === fileName && file.driveFileId);
      if (!match) {
        await foldersApi.refresh();
        files = await foldersApi.listFiles(folderName);
        match = files.find((file) => file.name === fileName && file.driveFileId);
      }
      if (active) setResolvedDriveFileId(match?.driveFileId ?? null);
    };
    void resolveId().catch(() => { if (active) setResolvedDriveFileId(null); });
    return () => { active = false; };
  }, [fileName, folderName, requestedDriveFileId, sample]);

  useEffect(() => {
    document.title = fileName;
    return () => { document.title = 'Books'; };
  }, [fileName]);

  useEffect(() => {
    if (!sample && !pendingUpload) recordDocumentOpened({ folder: folderName, filename: fileName, driveFileId });
  }, [driveFileId, fileName, folderName, pendingUpload, sample]);

  useEffect(() => {
    const unregister = registerViewerWindow(folderName, fileName, requestedDriveFileId, sample);
    const onCommand = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !isViewerCommand(event.data)) return;
      const command = event.data;
      if (command.folder !== folderName || command.filename !== fileName
        || (command.driveFileId ?? null) !== requestedDriveFileId || Boolean(command.sample) !== sample) return;
      if (!sample) recordDocumentOpened({ folder: folderName, filename: fileName, driveFileId: command.driveFileId ?? driveFileId });
      navigationModel.requestPage(command.page);
      window.focus();
      if (event.source) (event.source as WindowProxy).postMessage({ type: 'pdfit-viewer-command-ack', requestId: command.requestId }, event.origin);
    };
    window.addEventListener('message', onCommand);
    return () => {
      window.removeEventListener('message', onCommand);
      unregister();
    };
  }, [driveFileId, fileName, folderName, navigationModel, requestedDriveFileId, sample]);

  const { savedState, stateLoaded, reportState } = useViewerState(folderName, fileName, driveFileId, revision);
  const fitRestoredTabletSpread = isTabletTouch && savedState?.viewMode === 'double';
  const initialViewerScale = !fitRestoredTabletSpread && savedState?.fitMode === 'none' ? savedState.scale : undefined;
  const initialViewerFitMode = fitRestoredTabletSpread ? 'height' : 'none';
  // A received same-window page command has the same precedence as `?page=`:
  // restoring the saved scroll position afterwards would move away from it.
  const initialScrollTop = initialPage == null ? savedState?.scrollTop : undefined;

  const [exportOpen, setExportOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [sampleLibraryState, setSampleLibraryState] = useState<'checking' | 'available' | 'adding' | 'added' | 'error'>(sample ? 'checking' : 'available');
  const [sampleLibraryNotice, setSampleLibraryNotice] = useState<string | null>(null);
  const [viewerTags, setViewerTags] = useState<string[]>([]);
  const [viewerTagColors, setViewerTagColors] = useState<Record<string, string>>({});
  const latestViewerStateRef = useRef<ViewerStatePayload | null>(null);
  useEffect(() => {
    if (!pageEditor) return;
    const events = new EventSource('/api/events');
    const controller = new AbortController();
    const book = { folder: folderName, filename: fileName };
    const refresh = () => {
      void pageEditor.refresh(controller.signal);
      refreshPageOcr(book);
    };
    let connected = false;
    events.addEventListener('page-ocr.changed', (message: MessageEvent<string>) => {
      const change = parsePageOcrChange(message.data);
      if (change?.folder !== folderName || change.filename !== fileName) return;
      handlePageOcrChange(change);
      pageTranslationModel.refreshOcr(book, change.pageIndex);
      notifyBookContentChange(change, 'page-ocr');
    });
    events.addEventListener(PAGE_TRANSLATION_CHANGE_EVENT, (message: MessageEvent<string>) => {
      try {
        const change = parseTranslationChange(JSON.parse(message.data));
        if (change) pageTranslationModel.handleChange(change);
      } catch { /* Ignore invalid event data. */ }
    });
    events.addEventListener('clip-ocr.changed', (message: MessageEvent<string>) => {
      const change = parseClipOcrChange(message.data);
      if (change?.folder === folderName && change.filename === fileName) notifyBookContentChange(change, 'clip-ocr');
    });
    events.addEventListener('bot-session.changed', (message: MessageEvent<string>) => {
      try {
        const book = parseCommentBook(JSON.parse(message.data));
        if (book?.folder === folderName && book.filename === fileName) notifyBookContentChange(book, 'bot-session');
      } catch { /* Ignore invalid event data. */ }
    });
    events.addEventListener('bot-content.changed', (message: MessageEvent<string>) => {
      try {
        const change = JSON.parse(message.data);
        const target = parseCommentBook(change);
        if (!target || target.folder !== folderName || target.filename !== fileName) return;
        if (change.kind === 'clip') notifyBookmarkChange({ ...target, kind: 'created' });
        if (change.kind === 'comment') {
          notifyBookContentChange(target, 'comments');
          bookCommentCountModel.invalidate(target);
        }
        if (change.kind === 'annotation') notifyBookContentChange(target, 'annotation');
        if (change.kind === 'index') notifyBookContentChange(target, 'index');
        if (change.kind === 'scan') refreshExistingOcrScan(target);
      } catch { /* Ignore invalid event data. */ }
    });
    events.addEventListener('message', (message: MessageEvent<string>) => {
      if (message.data === 'tags-changed') window.dispatchEvent(new Event('tags-changed'));
    });
    events.addEventListener('page-edited', (message: MessageEvent<string>) => {
      const update = JSON.parse(message.data) as PdfPageEditEvent;
      if (update.folder !== folderName || update.filename !== fileName) return;
      pageEditor.accept(update.previousRevision, update.revision, () => {
        const page = latestViewerStateRef.current?.page ?? initialPageFromUrl ?? 1;
        navigationModel.requestPage(mapEditedPage(page, update.change) ?? Math.min(page, update.change.pageCount));
        pageTranslationModel.updateDocument(book, update.revision, update.change);
      });
    });
    events.addEventListener('open', () => {
      refresh();
      if (connected) {
        pageTranslationModel.refresh(book);
        notifyBookContentChange(book, 'clip-ocr');
        notifyBookContentChange(book, 'comments');
      }
      connected = true;
    });
    window.addEventListener('focus', refresh);
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    window.addEventListener('pageshow', onShow);
    return () => {
      controller.abort();
      events.close();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', onShow);
    };
  }, [fileName, folderName, initialPageFromUrl, navigationModel, pageEditor]);
  useEffect(() => { viewerBookCommentsModel.refreshPageRevision(revision); }, [revision]);
  const sessionModelRef = useRef<ViewerSessionModel | null>(null);
  if (!sessionModelRef.current) sessionModelRef.current = new ViewerSessionModel();
  const sessionModel = sessionModelRef.current;
  const bookmarkModel = useMemo(() => new BookmarkModel(), [documentUrl, revision]);
  const bookmarkReload = useRef<((force?: boolean) => Promise<void> | undefined) | undefined>();
  const refreshBookmarks = useCallback(() => bookmarkReload.current?.(true), []);
  useSyncExternalStore(bookmarkModel.subscribe, bookmarkModel.getSnapshot, bookmarkModel.getSnapshot);
  const bookmarks = bookmarkModel.getAll();
  const handleBookmarkCaptured = useCallback(async (capture: PdfGpuCaptureResult) => {
    return createBookmarkOptimistically(folderName, fileName, { pageIndex: capture.pageIndex, rect: capture.rect, borderColor: '#f59e0b', fillColor: null, fillOpacity: 0.2, comment: null, imageMimeType: capture.mimeType, imageBase64: capture.imageBase64 }, {
      upsert: (record) => bookmarkModel.upsert(record),
      remove: (id) => bookmarkModel.remove(id),
    }, driveFileId, revision).optimistic;
  }, [bookmarkModel, driveFileId, fileName, folderName, revision]);
  const handleBookmarkUpdated = useCallback(async (id: string, request: UpdateBookmarkRequest) => {
    const current = bookmarkModel.getAll().find((bookmark) => bookmark.id === id);
    if (!current) return;
    updateBookmarkOptimistically(current, request, {
      upsert: (record) => bookmarkModel.upsert(record),
      remove: (bookmarkId) => bookmarkModel.remove(bookmarkId),
    });
  }, [bookmarkModel]);
  const handleBookmarkDeleted = useCallback(async (id: string) => {
    const current = bookmarkModel.getAll().find((bookmark) => bookmark.id === id);
    if (!current) return;
    deleteBookmarkOptimistically(current, {
      upsert: (record) => bookmarkModel.upsert(record),
      remove: (bookmarkId) => bookmarkModel.remove(bookmarkId),
    });
  }, [bookmarkModel]);
  const colorAdjustments = useSyncExternalStore(
    sessionModel.subscribe,
    sessionModel.getColorAdjustments,
    sessionModel.getColorAdjustments,
  );
  useEffect(() => {
    sessionModel.setColorAdjustments(DEFAULT_COLOR_ADJUSTMENTS);
  }, [driveFileId, fileName, folderName, sessionModel]);

  // Preserve the per-document inversion saved by older viewers and servers.
  useEffect(() => {
    if (savedState) sessionModel.setColorAdjustments({ invert: savedState.inverted });
  }, [savedState, sessionModel]);

  useEffect(() => {
    if (sample || pendingUpload || (pageEditor && revision === undefined)) return;
    const controller = new AbortController();
    let reading: Promise<void> | undefined;
    let dirty = false;
    let forceNext = false;
    const reload = (force = false): Promise<void> | undefined => {
      if (reading) {
        dirty = true;
        forceNext ||= force;
        return reading;
      }
      dirty = false;
      forceNext = false;
      reading = bookmarkModel.refresh(() => listBookmarks(folderName, fileName, driveFileId, controller.signal, { force }))
        .catch(() => undefined).then(() => {
          reading = undefined;
          return dirty && !controller.signal.aborted ? reload(forceNext) : undefined;
        });
      return reading;
    };
    bookmarkReload.current = reload;
    const unsubscribe = subscribeBookmarkChanges((signal) => {
      if (signal.folder !== folderName || signal.filename !== fileName) return;
      if (signal.record) bookmarkModel.upsert(signal.record);
      else if (signal.id) bookmarkModel.remove(signal.id);
      else reload();
    });
    const unsubscribeContent = subscribeBookContentChanges({ folder: folderName, filename: fileName,
      driveFileId: driveFileId ?? undefined }, (kind) => { if (kind === 'clip-ocr') reload(); });
    const onFocus = () => { if (!reading) reload(); };
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) onFocus(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    reload();
    return () => {
      controller.abort();
      bookmarkReload.current = undefined;
      unsubscribe();
      unsubscribeContent();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onShow);
    };
  }, [bookmarkModel, driveFileId, fileName, folderName, pageEditor, pendingUpload, revision, sample]);

  useEffect(() => {
    let cancelled = false;
    let request = 0;
    let timer: number | undefined;
    const reload = () => {
      const current = ++request;
      if (sample) {
        setViewerTags([]);
        setViewerTagColors({});
        return;
      }
      void Promise.all([
        tagsApi.listForBook(folderName, fileName, driveFileId),
        tagsApi.listSummary(),
      ]).then(([tags, summaries]) => {
        if (cancelled || current !== request) return;
        setViewerTags(tags);
        setViewerTagColors(Object.fromEntries(summaries.map((item) => [item.name, item.color])));
      }).catch(() => undefined);
    };
    const scheduleReload = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        reload();
      }, 0);
    };
    reload();
    const unsubscribeDetails = subscribeTagDetailsChanges(scheduleReload);
    const unsubscribeTags = subscribeTagChanges((target) => {
      if (!target || (target.driveFileId ? target.driveFileId === driveFileId :
        target.folder === folderName && (!target.filename || target.filename === fileName))) scheduleReload();
    });
    window.addEventListener('tags-changed', scheduleReload);
    window.addEventListener('focus', scheduleReload);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unsubscribeDetails();
      unsubscribeTags();
      window.removeEventListener('tags-changed', scheduleReload);
      window.removeEventListener('focus', scheduleReload);
    };
  }, [driveFileId, fileName, folderName, sample]);

  const handleStateChange = useCallback(
    (state: Omit<ViewerStatePayload, 'uiHidden'>, immediate?: boolean) => {
      const next = { ...state, uiHidden: false };
      latestViewerStateRef.current = next;
      return reportState(next, immediate);
    },
    [reportState],
  );

  // A sample or a still-uploading PDF has no library row to keep a table of contents against.
  const outlineStorage = useMemo<PdfOutlineStorage | null>(() => {
    if (sample || pendingUpload) return null;
    const origin = createBrowserUuid();
    const book = { folder: folderName, filename: fileName, driveFileId: driveFileId ?? undefined };
    return {
      load: () => outlinesApi.getStored(folderName, fileName, driveFileId),
      initialize: (entries) => outlinesApi.initialize(folderName, fileName, entries, driveFileId, revision, origin),
      save: (entries, generated) => outlinesApi.save(folderName, fileName, entries, driveFileId, generated, revision, origin),
      remove: () => outlinesApi.remove(folderName, fileName, driveFileId, revision, origin),
      subscribeChanges: (listener) => subscribeBookContentChanges(book, (kind) => {
        if (kind === 'outline') listener();
      }, origin),
    };
  }, [driveFileId, fileName, folderName, pendingUpload, revision, sample]);
  const outlineLookup = useCallback((isbn?: string, signal?: AbortSignal) => outlinesApi.lookupYes24(folderName, fileName, isbn, signal), [folderName, fileName]);

  useEffect(() => {
    let active = true;
    if (!sample || !driveFileId) return () => { active = false; };
    setSampleLibraryState('checking');
    void getSampleLibraryStatus(driveFileId)
      .then(({ inLibrary }) => { if (active) setSampleLibraryState(inLibrary ? 'added' : 'available'); })
      .catch(() => { if (active) setSampleLibraryState('available'); });
    return () => { active = false; };
  }, [driveFileId, sample]);

  const handleAddSampleToLibrary = useCallback(async () => {
    if (!driveFileId || sampleLibraryState === 'adding' || sampleLibraryState === 'added') return;
    setSampleLibraryState('adding');
    try {
      await addSampleToLibrary(driveFileId);
      setSampleLibraryState('added');
      setSampleLibraryNotice(t('sampleAddedToLibrary'));
      window.dispatchEvent(new Event('folders-changed'));
    } catch {
      setSampleLibraryState('error');
      setSampleLibraryNotice(t('sampleAddToLibraryFailed'));
    }
  }, [driveFileId, sampleLibraryState, t]);

  const localOcr = !driveFileId && !sample && !pendingUpload;
  useEffect(() => () => {
    const { target } = pageOcrModel;
    if (target?.folder === folderName && target.filename === fileName) pageOcrModel.close();
  }, [fileName, folderName, localOcr, revision]);
  useEffect(() => {
    if (!localOcr || !pageTranslationEnabled) return;
    return () => pageTranslationModel.dispose(folderName, fileName);
  }, [fileName, folderName, localOcr, pageTranslationEnabled]);
  useEffect(() => {
    if (localOcr && pageTranslationEnabled) pageTranslationModel.updateDocument({ folder: folderName, filename: fileName }, revision);
  }, [fileName, folderName, localOcr, pageTranslationEnabled, revision]);

  const scanBook = useMemo(() => localOcr ? { folder: folderName, filename: fileName, revision: revision ?? undefined } : undefined,
    [fileName, folderName, localOcr, revision]);
  const commentsBook = useMemo(() => ({ folder: folderName, filename: fileName, driveFileId: driveFileId ?? undefined }),
    [folderName, fileName, driveFileId]);
  const indexBook = useMemo(() => ({ ...commentsBook, pageRevision: revision }), [commentsBook, revision]);
  const closeComments = useCallback(() => {
    if (viewerBookCommentsModel.saving) return;
    viewerBookCommentsModel.close();
    setOpenCommentsKey(null);
    document.getElementById(commentsButtonId)?.focus();
  }, [commentsButtonId]);
  const onViewerPageChange = useCallback((page: number) => {
    viewerBookCommentsModel.setViewerPage(page);
    if (localOcr) pageOcrModel.followViewerPage({ folder: folderName, filename: fileName }, page);
    if (localOcr && pageTranslationEnabled) pageTranslationModel.followViewerPage({ folder: folderName, filename: fileName }, page);
  }, [fileName, folderName, localOcr, pageTranslationEnabled]);
  const bot = useMemo(() => bookBotEnabled && localOcr && stateLoaded ? {
    model: getBookBotModel(commentsBook), buttonId: botButtonId, panelId: botPanelId,
  } : null, [bookBotEnabled, botButtonId, botPanelId, commentsBook, localOcr, stateLoaded]);
  const bookSearch = useMemo(() => contentSearch && scanBook ? {
    book: scanBook,
    openBotSession: bot ? (id: string) => bot.model.openSession(pdfUrl, id) : undefined,
  } : null, [bot, contentSearch, pdfUrl, scanBook]);
  const botViewer = useMemo(() => bot && ({
    model: bot.model, folder: folderName, filename: fileName,
    openPanel(panel: string, page: number, pageCount: number) {
      if (panel === 'ocr') { pageOcrModel.open(folderName, fileName, page, pageCount, revision); return true; }
      if (panel === 'translation' && pageTranslationEnabled) {
        pageTranslationModel.open(commentsBook, page, pageCount, revision);
        return true;
      }
      if (panel === 'comments') {
        viewerBookCommentsModel.open(commentsBook, page, undefined, revision);
        setOpenCommentsKey(commentsBookKey);
        return true;
      }
      if (panel === 'export') { setExportOpen(true); return true; }
      return false;
    },
  }), [bot, folderName, fileName, revision, pageTranslationEnabled, commentsBook, commentsBookKey]);
  const floatingPanel = useCallback((onPage: (page: number) => void, pageCount: number, currentPage: number) => <>
    {commentsOpen && <FloatingBookComments id={commentsPanelId} book={commentsBook} onClose={closeComments} />}
    {bot && <BookBotPanel {...bot} documentUrl={pdfUrl} pageCount={pageCount} currentPage={currentPage} onPage={onPage} />}
    {localOcr && <PageOcrDialog folder={folderName} filename={fileName} viewerPage={currentPage} onPage={onPage} />}
    {localOcr && pageTranslationEnabled && <PageTranslationDialog folder={folderName} filename={fileName} pageCount={pageCount} revision={revision} onPage={onPage} />}
  </>, [bot, closeComments, commentsBook, commentsOpen, commentsPanelId, fileName, folderName, localOcr, pageTranslationEnabled, pdfUrl, revision]);
  const pageOcrAction = useCallback<RenderViewerDocumentActions>((page = 1, pageCount = 0) =>
    <>{pageTranslationEnabled && <PageTranslationButton disabled={pageCount === 0}
      onOpen={() => pageTranslationModel.open({ folder: folderName, filename: fileName }, page, pageCount, revision)} />}
    <PageOcrToolbarButton disabled={pageCount === 0} onOpen={() => pageOcrModel.open(folderName, fileName, page, pageCount, revision)} /></>,
  [folderName, fileName, pageTranslationEnabled, revision]);
  const documentActions = useCallback<RenderViewerDocumentActions>((page = 1) => <><ViewerDocumentActions
    onDownload={() => setExportOpen(true)}
    comments={!sample && !pendingUpload && stateLoaded ? {
      buttonId: commentsButtonId, panelId: commentsPanelId, open: commentsOpen, onToggle: () => {
        if (commentsOpen) { closeComments(); return; }
        viewerBookCommentsModel.open(commentsBook, page, undefined, revision);
        setOpenCommentsKey(commentsBookKey);
      },
    } : undefined}
  />{bot && <BookBotButton {...bot} documentUrl={pdfUrl} />}</>, [bot, closeComments, commentsBook, commentsBookKey, commentsButtonId, commentsOpen,
    commentsPanelId, pdfUrl, pendingUpload, revision, sample, stateLoaded]);

  return <ViewerBookSearchContext.Provider value={bookSearch}>
    <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100vh', '@supports (height: 100dvh)': { height: '100dvh' }, minHeight: 0, overflow: 'hidden' }}>

      {/* 상단 헤더 */}
      <Box
        component="header"
        sx={{
          display: 'flex', alignItems: 'center', gap: 1.5,
          px: 2, py: 1,
          bgcolor: 'background.paper',
          borderBottom: '1px solid', borderColor: 'divider',
          flexShrink: 0,
        }}
      >
          <Tooltip title={t('backToList')} arrow>
            <IconButton size="small" onClick={returnToFolder}>
              <ArrowBackIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <FolderOpenIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
          <Typography
            variant="caption" color="text.secondary" translate="no"
            sx={{ cursor: 'pointer', '&:hover': { color: 'primary.main' } }}
            onClick={returnToFolder}
          >
            {folderName}
          </Typography>
          <Typography variant="caption" color="text.disabled">/</Typography>
          <Typography variant="body2" fontWeight={600} noWrap translate="no" sx={{ minWidth: 0, maxWidth: { xs: '34vw', md: '42vw' } }}>
            {fileName}
          </Typography>
          {viewerTags.length > 0 ? (
            <Box data-testid="viewer-header-tags" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, maxWidth: { xs: '32vw', md: '38vw' }, overflow: 'hidden' }}>
              {viewerTags.map((tag) => <TagChip key={tag} tag={tag} color={viewerTagColors[tag]} compact plain />)}
            </Box>
          ) : null}
          <Box sx={{ flex: 1 }} />
          {sample && driveFileId && (
            <Button
              data-testid="viewer-add-sample-to-library"
              size="small"
              variant="outlined"
              startIcon={sampleLibraryState === 'checking' || sampleLibraryState === 'adding'
                ? <CircularProgress size={15} color="inherit" />
                : sampleLibraryState === 'added'
                  ? <CheckCircleOutlineIcon fontSize="small" />
                  : <AddToDriveOutlinedIcon fontSize="small" />}
              disabled={sampleLibraryState === 'checking' || sampleLibraryState === 'adding' || sampleLibraryState === 'added'}
              onClick={() => void handleAddSampleToLibrary()}
              sx={{ flexShrink: 0, whiteSpace: 'nowrap', fontWeight: 700 }}
            >
              {sampleLibraryState === 'added'
                ? t('sampleInMyLibrary')
                : sampleLibraryState === 'adding'
                  ? t('sampleAddingToLibrary')
                  : t('sampleAddToMyLibrary')}
            </Button>
          )}
          {bookMetadataEnabled && driveFileId && !sample && !pendingUpload ? (
            <Button
              data-testid="viewer-book-metadata-open"
              size="small"
              variant="outlined"
              startIcon={<MenuBookOutlinedIcon fontSize="small" />}
              onClick={() => setMetadataOpen(true)}
              sx={{ flexShrink: 0, whiteSpace: 'nowrap', fontWeight: 700 }}
            >
              {ui("파일 정보")}</Button>
          ) : null}
          {loadSource && <ViewerLoadSourceIcon model={loadSource} />}
      </Box>

      {(pendingUpload || !stateLoaded) && <ViewerToolbarFrame>{documentActions()}{localOcr && pageOcrAction()}</ViewerToolbarFrame>}

      <DocumentExportDialog
        open={exportOpen}
        folder={folderName}
        filename={fileName}
        driveFileId={driveFileId}
        documentUrl={documentUrl}
        currentViewerState={latestViewerStateRef.current ?? savedState}
        onClose={() => setExportOpen(false)}
      />
      {pageEdit && <PageEditDialog {...pageEdit} />}

      <BookMetadataDialog
        movableTitle
        target={metadataOpen && driveFileId ? { driveFileId, filename: fileName } : null}
        onClose={() => setMetadataOpen(false)}
        onCoverChanged={() => window.dispatchEvent(new Event('folders-changed'))}
        canUseAiResearch={bookResearchAccess?.() ?? false}
        onUpgrade={() => window.location.assign('/pricing')}
      />

      <Snackbar
        open={sampleLibraryNotice !== null}
        autoHideDuration={4000}
        onClose={(_event, reason) => { if (reason !== 'clickaway') setSampleLibraryNotice(null); }}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert severity={sampleLibraryState === 'error' ? 'error' : 'success'} variant="filled" onClose={() => setSampleLibraryNotice(null)}>
          {sampleLibraryNotice}
        </Alert>
      </Snackbar>

      {pendingUpload ? (
        <Box sx={{ flex: 1, display: 'grid', placeItems: 'center', p: 3 }}>
          <Alert severity="info">{t('pdfStillUploading')}</Alert>
        </Box>
      ) : stateLoaded && (!pageEditor || revision !== undefined) ? (
        <ViewerIndexBookContext.Provider value={sample ? null : indexBook}>
          <PdfGpuViewer
            url={pdfUrl}
            loadSource={loadSource}
            documentId={documentUrl}
            pageEdit={pageEdit}
            botViewer={botViewer ?? undefined}
            initialPage={initialPage ?? savedState?.page ?? null}
            initialScale={initialViewerScale}
            initialFitMode={initialViewerFitMode}
            initialViewMode={savedState?.viewMode}
            colorAdjustments={colorAdjustments}
            onColorAdjustmentsChange={sessionModel.setColorAdjustments}
            initialScrollTop={initialScrollTop}
            onStateChange={handleStateChange}
            uiHidden={false}
            bookmarks={bookmarks}
            onBookmarkRefresh={refreshBookmarks}
            onBookmarkCaptured={handleBookmarkCaptured}
            onBookmarkUpdated={handleBookmarkUpdated}
            onBookmarkDeleted={handleBookmarkDeleted}
            outlineStorage={outlineStorage}
            outlineLookup={sample ? undefined : outlineLookup}
            documentActions={documentActions}
            pageOcrAction={localOcr ? pageOcrAction : undefined}
            onPageChange={onViewerPageChange}
            floatingPanel={floatingPanel}
            scanBook={scanBook}
          />
        </ViewerIndexBookContext.Provider>
      ) : (
        <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <CircularProgress size={28} />
        </Box>
      )}
    </Box>
  </ViewerBookSearchContext.Provider>;
}
