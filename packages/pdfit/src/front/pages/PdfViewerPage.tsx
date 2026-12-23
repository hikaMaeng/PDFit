import React, { useState, useEffect, useId, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress, Snackbar, useMediaQuery } from '@mui/material';
import AddToDriveOutlinedIcon from '@mui/icons-material/AddToDriveOutlined';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import { foldersApi } from '../api/folders';
import { useViewerState } from '../hooks/useViewerState';
import PdfGpuViewer from '../components/PdfGpuViewer';
import type { ViewerStatePayload } from '../api/viewerState';
import { ViewerSessionModel } from '../viewer/sessionModel';
import { listBookmarks, updateBookmark } from '../api/bookmarks';
import { BookmarkModel } from '../model/bookmarkModel';
import { DEFAULT_COLOR_ADJUSTMENTS, type PdfGpuCaptureResult } from '@pdfgpu/core';
import type { UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { getViewerNavigationModel } from '../model/viewerNavigationModel.js';
import { notifyBookmarkChange, publishBookmarkChange, subscribeBookmarkChanges } from '../model/bookmarkEvents.js';
import { createBookmarkOptimistically, deleteBookmarkOptimistically, updateBookmarkOptimistically } from '../model/optimisticBookmarks.js';
import { isPendingUploadDriveFileId, isViewerCommand, openViewer, registerViewerWindow, VIEWER_REOPENED, viewerDocumentKey } from '../viewer/openViewer.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { ViewerPanel } from '../model/viewerPanel.js';
import { ViewerPanelSlot } from '../components/viewer-popup/ViewerPanelSlot.js';
import DocumentExportDialog from '../components/DocumentExportDialog.js';
import PageOcrDialog from '../components/PageOcrDialog.js';
import { PageTranslationButton, PageTranslationDialog } from '../components/page-translation/index.js';
import { PageOcrToolbarButton, ViewerDocumentActions, ViewerToolbarFrame, type RenderViewerDocumentActions } from '../components/ViewerToolbar/index.js';
import ViewerDocumentHeader from '../components/ViewerToolbar/ViewerDocumentHeader.js';
import { ViewerIndexBookContext } from '../components/book-index/context.js';
import { pageTranslationModel } from '../model/page-translation/index.js';
import { PAGE_TRANSLATION_CHANGE_EVENT, parseTranslationChange } from '../../common/protocol/page-translation/index.js';
import { handlePageOcrChange, pageOcrModel, refreshPageOcr } from '../model/pageOcr.js';
import { refreshExistingOcrScan } from '../model/ocrScanModel.js';
import { parseClipOcrChange, parsePageOcrChange } from '../../common/protocol/ocr/change.js';
import { addSampleToLibrary, getSampleLibraryStatus } from '../api/samples.js';
import BookMetadataDialog from '../components/BookMetadataDialog.js';
import { usePdfitFrontConfig } from '../context.js';
import { assistantTabId, invalidateAssistantContent, uploadAssistantCover, runAssistantPreferenceAction, openAssistantDriveBook, type AssistantHost } from '../assistantHost.js';
import { runAssistantPageAction, runAssistantPagePanel } from '../viewer/assistantPageControls.js';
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
import { NeuronRobo } from '../components/book-bot/robo/NeuronRobo.js';
import { notifyBookContentChange, subscribeBookContentChanges } from '../model/bookContentEvents.js';
import { parseCommentBook } from '../../common/protocol/book-comments/index.js';
import { getBookBotModel } from '../components/book-bot/model.js';
import { ViewerBookSearchContext } from '../components/book-search/context.js';
import { PageEditDialog } from '../components/page-edit/PageEditDialog.js';
import { PageEditModel, type OnPageEditSaved } from '../components/page-edit/model.js';
import { mapEditedPage, parsePdfPageEditEvent } from '../../common/protocol/pdf-page-edit/index.js';
import { createBrowserUuid } from '../browserUuid.js';
import { DocumentLoadSource } from '../viewer/documentLoadSource.js';
import { ViewerLoadSourceIcon } from './ViewerLoadSourceIcon.js';

// The active page affects click targets, not the appearance of the buttons.
// Read the latest committed value only when a command is invoked.
type PageCommands = (page: () => number, pageCount: number) => React.ReactNode;
function PageCommandGroup({ page, pageCount, render }: { page: number; pageCount: number; render: PageCommands }) {
  const latest = useRef(page);
  React.useLayoutEffect(() => { latest.current = page; }, [page]);
  const buttons = useMemo(() => render(() => latest.current, pageCount), [render, pageCount]);
  return <>{buttons}</>;
}

function usePageCommands(render: PageCommands): RenderViewerDocumentActions {
  return useCallback((page = 1, pageCount = 0) =>
    <PageCommandGroup page={page} pageCount={pageCount} render={render} />, [render]);
}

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
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const [assistantLauncher, setAssistantLauncher] = useState<HTMLElement | null>(null);
  const isTabletTouch = useMediaQuery('(min-width: 720px) and (pointer: coarse)');
  const { bookMetadataEnabled, bookResearchAccess, bookBotEnabled, contentSearch, pageTranslationEnabled, studyComicEnabled, AssistantExtension } = usePdfitFrontConfig();
  const driveFileId = requestedDriveFileId;
  const pendingUpload = isPendingUploadDriveFileId(driveFileId);
  const commentsButtonId = useId();
  const commentsPanelId = useId();
  const botButtonId = useId();
  const botPanelId = useId();
  const commentsPanel = useMemo(() => new ViewerPanel(), [folderName, fileName, driveFileId, sample, pendingUpload]);
  useEffect(() => () => viewerBookCommentsModel.close(), [commentsPanel]);
  const initialPageFromUrl = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : null;
  const documentUrl = pendingUpload ? '' : sample && driveFileId
    ? `/api/samples/${encodeURIComponent(driveFileId)}/content`
    : foldersApi.fileUrl(folderName, fileName, driveFileId);
  const canEditPage = !sample && !driveFileId;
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
      window.dispatchEvent(new Event(VIEWER_REOPENED));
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

  const exportPanel = useMemo(() => new ViewerPanel(), [documentUrl]);
  const metadataPanel = useMemo(() => new ViewerPanel(), [documentUrl]);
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
      const update = parsePdfPageEditEvent(message.data);
      if (!update) return;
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
    if (request.capture) {
      const record = await updateBookmark(id, request, revision);
      bookmarkModel.upsert(record);
      publishBookmarkChange({ folder: record.folder, filename: record.filename, kind: 'updated', record });
      return;
    }
    const saved = await updateBookmarkOptimistically(current, request, {
      upsert: (record) => bookmarkModel.upsert(record),
      remove: (bookmarkId) => bookmarkModel.remove(bookmarkId),
    }).completion;
    if (!saved) throw new Error('Clip update failed');
  }, [bookmarkModel, revision]);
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
    if (!driveFileId || sampleLibraryState === 'adding') return false;
    if (sampleLibraryState === 'added') return true;
    setSampleLibraryState('adding');
    try {
      await addSampleToLibrary(driveFileId);
      setSampleLibraryState('added');
      setSampleLibraryNotice(t('sampleAddedToLibrary'));
      window.dispatchEvent(new Event('folders-changed'));
      return true;
    } catch {
      setSampleLibraryState('error');
      setSampleLibraryNotice(t('sampleAddToLibraryFailed'));
      return false;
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
    commentsPanel.close();
    document.getElementById(commentsButtonId)?.focus();
  }, [commentsButtonId, commentsPanel]);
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
        commentsPanel.open();
        return true;
      }
      if (panel === 'export') { exportPanel.open(); return true; }
      return false;
    },
  }), [bot, folderName, fileName, revision, pageTranslationEnabled, commentsBook, commentsPanel, exportPanel]);
  const assistantPort = useRef<AssistantHost | null>(null);
  const assistantViewer = useMemo(() => AssistantExtension && !pendingUpload ? {
    book: commentsBook,
    access: sample ? 'sample' as const : 'local' as const,
    fullscreen: () => fullscreenRef.current,
    setFullscreen: (value: boolean) => { setFullscreen(value); },
    captureClip: !sample ? async (capture: PdfGpuCaptureResult, update: UpdateBookmarkRequest) => {
      let saved: import('../../common/protocol/bookmarks/index.js').BookmarkRecord | undefined;
      const operation = createBookmarkOptimistically(folderName, fileName, { pageIndex: capture.pageIndex, rect: capture.rect,
        borderColor: update.borderColor ?? '#f59e0b', fillColor: update.fillColor ?? null, fillOpacity: update.fillOpacity ?? 0.2,
        comment: update.comment ?? null, imageMimeType: capture.mimeType, imageBase64: capture.imageBase64 }, {
        upsert(record) { bookmarkModel.upsert(record); if (!record.id.startsWith('pending-bookmark-')) saved = record; },
        remove: id => bookmarkModel.remove(id),
      }, driveFileId, revision);
      if (!await operation.completion || !saved) throw new Error('The clip was not saved.');
      return saved;
    } : undefined,
    register(port: AssistantHost) {
      assistantPort.current = port;
      return () => { if (assistantPort.current === port) assistantPort.current = null; };
    },
    openPanel(panel: string, page: number, pageCount: number) {
      if (panel === 'ocr' && localOcr) { pageOcrModel.open(folderName, fileName, page, pageCount, revision); return true; }
      if (panel === 'summary' && localOcr) { pageOcrModel.open(folderName, fileName, page, pageCount, revision); pageOcrModel.selectTab('summary'); return true; }
      if (panel === 'translation' && localOcr && pageTranslationEnabled) { pageTranslationModel.open(commentsBook, page, pageCount, revision); return true; }
      if (panel === 'comments' && !sample) { viewerBookCommentsModel.open(commentsBook, page, undefined, revision); commentsPanel.open(); return true; }
      if (panel === 'export') { exportPanel.open(); return true; }
      if (panel === 'metadata' && bookMetadataEnabled && driveFileId && !sample) { metadataPanel.open(); return true; }
      return false;
    },
    async panelAction(panel: string, operation: string) {
      if (['ocr', 'summary', 'translation'].includes(panel) && localOcr) return runAssistantPagePanel({ folder: folderName, filename: fileName, revision }, panel, operation);
      const target = panel === 'export' ? exportPanel : panel === 'comments' && !sample ? commentsPanel : panel === 'metadata' && bookMetadataEnabled && driveFileId && !sample ? metadataPanel : undefined;
      if (!target) return undefined;
      if (operation === 'close') {
        if (panel === 'comments') { if (viewerBookCommentsModel.saving) throw new Error('The book comment is being saved.'); closeComments(); }
        else target.close();
      } else if (operation === 'refresh') {
        if (panel !== 'comments' || !target.isOpen() || viewerBookCommentsModel.mode !== 'read') throw new Error('Panel refresh is unavailable.');
        await viewerBookCommentsModel.load(viewerBookCommentsModel.page?.page ?? 1);
      }
      return { open: target.isOpen(), ...(panel === 'comments' && target.isOpen() && { mode: viewerBookCommentsModel.mode, loading: viewerBookCommentsModel.loading, error: viewerBookCommentsModel.error }) };
    },
    async execute(action: string, args: Record<string, unknown>, page: number, pageCount: number, navigate: (page: number) => void) {
      if ((action === 'viewer.ocr_control' || action === 'viewer.speech_control') && localOcr) return runAssistantPageAction({ folder: folderName, filename: fileName, revision }, action, args, page, pageCount, navigate);
      if (action === 'viewer.sample_add' && sample && driveFileId) {
        if (!await handleAddSampleToLibrary()) throw new Error('The sample book was not registered.');
        return { added: true, filename: fileName };
      }
      if (action === 'viewer.metadata_open' && bookMetadataEnabled && driveFileId && !sample) { metadataPanel.open(); return { open: metadataPanel.isOpen() }; }
      throw new Error('Action unavailable for this document.');
    },
  } : undefined, [AssistantExtension, sample, pendingUpload, commentsBook, localOcr, folderName, fileName, revision, pageTranslationEnabled,
    commentsPanel, exportPanel, bookmarkModel, driveFileId, bookMetadataEnabled, metadataPanel, closeComments, handleAddSampleToLibrary]);
  const assistantHost = useMemo<AssistantHost>(() => ({
    snapshot: () => assistantPort.current?.snapshot() ?? { tabId: assistantTabId(), surface: 'viewer', book: commentsBook,
      revision: revision ?? undefined, location: window.location.pathname, viewer: { access: sample ? 'sample' : 'local' }, outline: { status: 'unloaded' } },
    async execute(action, args) {
      if (action === 'host.invalidate') return invalidateAssistantContent(args);
      if (action === 'cover.upload') return uploadAssistantCover(args);
      if (action === 'drive.open_book') return openAssistantDriveBook(args);
      if (['library.preferences', 'settings.media', 'host.gesture_refresh'].includes(action)) return runAssistantPreferenceAction(action, args);
      if (action === 'library.open_book') {
        const { folder, filename, driveFileId, page } = args;
        if (typeof folder !== 'string' || typeof filename !== 'string' || !filename) throw new Error('Book is required.');
        if (!openViewer({ folder, filename, driveFileId: typeof driveFileId === 'string' ? driveFileId : undefined, page: typeof page === 'number' ? page : undefined })) throw new Error('The reader tab could not be opened.');
        return { requested: filename };
      }
      if (!assistantPort.current) throw new Error('Viewer is not available.');
      return assistantPort.current.execute(action, args);
    },
  }), [commentsBook, revision, sample]);
  const commentsLayer = useMemo(() => <ViewerPanelSlot panel={commentsPanel}>{open =>
    open && <FloatingBookComments id={commentsPanelId} book={commentsBook} onClose={closeComments} />
  }</ViewerPanelSlot>, [commentsPanel, commentsPanelId, commentsBook, closeComments]);
  const onPreviewConflict = useCallback(() => void pageEditor?.refresh(), [pageEditor]);
  const comicBook = useMemo(() => localOcr && studyComicEnabled
    ? { folder: folderName, filename: fileName, sourceRevision: revision ?? undefined }
    : undefined, [fileName, folderName, localOcr, revision, studyComicEnabled]);
  const floatingPanel = useCallback((onPage: (page: number) => void, pageCount: number, currentPage: number) => <>
    {commentsLayer}
    {bot && pageCount > 0 && currentPage > 0 && <NeuronRobo bot={bot.model} page={currentPage} />}
    {bot && <BookBotPanel {...bot} documentUrl={pdfUrl} pageCount={pageCount} currentPage={currentPage} onPage={onPage} />}
    {localOcr && <PageOcrDialog folder={folderName} filename={fileName} viewerPage={currentPage} onPage={onPage} />}
    {localOcr && pageTranslationEnabled && <PageTranslationDialog folder={folderName} filename={fileName} pageCount={pageCount} revision={revision} onPage={onPage} />}
  </>, [bot, commentsLayer, fileName, folderName, localOcr, pageTranslationEnabled, pdfUrl, revision]);
  const ocrButtons = useCallback<PageCommands>((page, pageCount) => <>
    {pageTranslationEnabled && <PageTranslationButton disabled={pageCount === 0}
      onOpen={() => pageTranslationModel.open({ folder: folderName, filename: fileName }, page(), pageCount, revision)} />}
    <PageOcrToolbarButton disabled={pageCount === 0} onOpen={() => pageOcrModel.open(folderName, fileName, page(), pageCount, revision)} />
  </>, [folderName, fileName, pageTranslationEnabled, revision]);
  const documentButtons = useCallback<PageCommands>((page) => <>
    <ViewerPanelSlot panel={commentsPanel}>{open =>
      <ViewerDocumentActions onDownload={exportPanel.open}
        comments={!sample && !pendingUpload && stateLoaded ? {
          buttonId: commentsButtonId, panelId: commentsPanelId, open, onToggle: () => {
            if (open) { closeComments(); return; }
            viewerBookCommentsModel.open(commentsBook, page(), undefined, revision);
            commentsPanel.open();
          },
        } : undefined} />
    }</ViewerPanelSlot>
    {bot && <BookBotButton {...bot} documentUrl={pdfUrl} />}
    {AssistantExtension && !pendingUpload && <Box ref={setAssistantLauncher} sx={{ display: 'contents' }} data-testid="viewer-assistant-launcher" />}
  </>, [bot, closeComments, commentsBook, commentsPanel, commentsButtonId, commentsPanelId, exportPanel,
    pdfUrl, pendingUpload, revision, sample, stateLoaded, AssistantExtension]);
  const documentActions = usePageCommands(documentButtons);
  const pageOcrAction = usePageCommands(ocrButtons);

  return <ViewerBookSearchContext.Provider value={bookSearch}>
    <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100vh', '@supports (height: 100dvh)': { height: '100dvh' }, minHeight: 0, overflow: 'hidden' }}>

      <ViewerDocumentHeader folder={folderName} filename={fileName} onBack={returnToFolder}
        fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen((current) => !current)}
        tags={viewerTags.length > 0 ? (
            <Box data-testid="viewer-header-tags" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, maxWidth: { xs: '32vw', md: '38vw' }, overflow: 'hidden' }}>
              {viewerTags.map((tag) => <TagChip key={tag} tag={tag} color={viewerTagColors[tag]} compact plain />)}
            </Box>
          ) : null}>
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
              onClick={metadataPanel.open}
              sx={{ flexShrink: 0, whiteSpace: 'nowrap', fontWeight: 700 }}
            >
              {ui("파일 정보")}</Button>
          ) : null}
          {loadSource && <ViewerLoadSourceIcon model={loadSource} />}
      </ViewerDocumentHeader>

      {!fullscreen && (pendingUpload || !stateLoaded) && <ViewerToolbarFrame>{documentActions()}{localOcr && pageOcrAction()}</ViewerToolbarFrame>}

      <ViewerPanelSlot panel={exportPanel}>{open =>
        <DocumentExportDialog open={open} folder={folderName} filename={fileName} driveFileId={driveFileId}
          documentUrl={documentUrl} currentViewerState={latestViewerStateRef.current ?? savedState}
          onClose={exportPanel.close} />
      }</ViewerPanelSlot>
      {pageEdit && <PageEditDialog {...pageEdit} />}

      <ViewerPanelSlot panel={metadataPanel}>{open =>
        <BookMetadataDialog movableTitle
          target={open && driveFileId ? { driveFileId, filename: fileName } : null}
          onClose={metadataPanel.close}
          onCoverChanged={() => window.dispatchEvent(new Event('folders-changed'))}
          canUseAiResearch={bookResearchAccess?.() ?? false}
          />
      }</ViewerPanelSlot>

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
            readingBook={{ folder: folderName, filename: fileName,
              source: sample ? 'sample:' + driveFileId : driveFileId ? 'drive:' + driveFileId : '' }}
            url={pdfUrl}
            loadSource={loadSource}
            previewRevision={revision && !sample && !driveFileId ? revision : undefined}
            onPreviewConflict={onPreviewConflict}
            documentId={documentUrl}
            pageEdit={pageEdit}
            botViewer={botViewer ?? undefined}
            assistantViewer={assistantViewer}
            initialPage={initialPage ?? savedState?.page ?? null}
            initialScale={initialViewerScale}
            initialFitMode={initialViewerFitMode}
            initialViewMode={savedState?.viewMode}
            colorAdjustments={colorAdjustments}
            onColorAdjustmentsChange={sessionModel.setColorAdjustments}
            initialScrollTop={initialScrollTop}
            onStateChange={handleStateChange}
            uiHidden={fullscreen}
            bookmarks={bookmarks}
            onBookmarkRefresh={refreshBookmarks}
            onBookmarkCaptured={handleBookmarkCaptured}
            onBookmarkUpdated={handleBookmarkUpdated}
            onBookmarkDeleted={handleBookmarkDeleted}
            outlineStorage={outlineStorage}
            comicBook={comicBook}
            outlineLookup={sample ? undefined : outlineLookup}
            documentActions={documentActions}
            pageOcrAction={localOcr ? pageOcrAction : undefined}
            onPageChange={onViewerPageChange}
            floatingPanel={floatingPanel}
            scanBook={scanBook}
            commentBook={!sample && !pendingUpload ? commentsBook : undefined}
          />
        </ViewerIndexBookContext.Provider>
      ) : (
        <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <CircularProgress size={28} />
        </Box>
      )}
      {AssistantExtension && !pendingUpload && <AssistantExtension host={assistantHost} surface="viewer" launcher={assistantLauncher} />}
    </Box>
  </ViewerBookSearchContext.Provider>;
}
