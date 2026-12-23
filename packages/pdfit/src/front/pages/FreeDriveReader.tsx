
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Box } from '@mui/material';
import type { PdfGpuCaptureResult } from '@pdfgpu/core';
import { useParams, useSearchParams } from 'react-router-dom';
import { FREE_DRIVE_PATH, driveIdPattern, uuidPattern } from '../../common/protocol/free-drive/index.js';
import PdfGpuViewer from '../components/PdfGpuViewer/index.js';
import DocumentExportDialog from '../components/DocumentExportDialog.js';
import { ViewerDocumentActions } from '../components/ViewerToolbar/index.js';
import ViewerDocumentHeader from '../components/ViewerToolbar/ViewerDocumentHeader.js';
import { freeDriveFolderHref } from '../model/freeDriveModel.js';
import { ViewerSessionModel } from '../viewer/sessionModel.js';
import { freeDriveClips } from '../api/freeDriveClips.js';
import type { UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import BookCommentButton from '../components/book-comments/BookCommentButton.js';
import { BookmarkModel } from '../model/bookmarkModel.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';
import { createBrowserUuid } from '../browserUuid.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { usePdfitFrontConfig } from '../context.js';
import { assistantTabId, invalidateAssistantContent, uploadAssistantCover, type AssistantHost } from '../assistantHost.js';
import { openViewer } from '../viewer/openViewer.js';

export default function FreeDriveReader() {
  const { mountId = '', fileId = '' } = useParams<{ mountId: string; fileId: string }>();
  const [search] = useSearchParams();
  const name = search.get('name') || 'Google Drive';
  const folder = search.get('folderName') || 'Google Drive';
  const parent = search.get('folder');
  const validMount = uuidPattern.test(mountId);
  const returnPath = validMount ? freeDriveFolderHref(mountId, parent && driveIdPattern.test(parent) ? parent : null) : '/drive';
  const url = validMount && driveIdPattern.test(fileId) ? accountScopedResourceUrl(FREE_DRIVE_PATH + '/mounts/' + mountId + '/pdf/' + fileId) : '';
  const model = useMemo(() => new ViewerSessionModel(), [url]);
  const clipModel = useMemo(() => new BookmarkModel(), [url]);
  const clips = useMemo(() => freeDriveClips(mountId, fileId), [mountId, fileId]);
  useSyncExternalStore(clipModel.subscribe, clipModel.getSnapshot);
  const { t } = usePdfitI18n();
  const { AssistantExtension } = usePdfitFrontConfig();
  const colorAdjustments = useSyncExternalStore(model.subscribe, model.getColorAdjustments);
  const [exportOpen, setExportOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [clipsFailed, setClipsFailed] = useState(false);
  useEffect(() => { document.title = name; }, [name]);
  const reloadClips = useCallback(async (signal?: AbortSignal) => {
    try {
      await clipModel.refresh(() => clips.list(signal));
      if (!signal?.aborted) setClipsFailed(false);
    } catch { if (!signal?.aborted) setClipsFailed(true); }
  }, [clipModel, clips]);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void reloadClips(controller.signal);
    return () => controller.abort();
  }, [url, reloadClips]);
  const captureClip = useCallback(async (capture: PdfGpuCaptureResult) => {
    const item = await clips.create({ operationId: createBrowserUuid(), pageIndex: capture.pageIndex, rect: capture.rect,
      borderColor: '#f59e0b', imageMimeType: capture.mimeType, imageBase64: capture.imageBase64 });
    clipModel.upsert(item);
    return item;
  }, [clipModel, clips]);
  const updateClip = useCallback(async (id: string, update: UpdateBookmarkRequest) => {
    clipModel.upsert(await clips.update(id, update));
  }, [clipModel, clips]);
  const removeClip = useCallback(async (id: string) => {
    await clips.remove(id);
    clipModel.remove(id);
  }, [clipModel, clips]);
  const commentBook = useMemo(() => ({ folder: mountId, filename: name, driveFileId: fileId, freeDrive: true as const }), [mountId, name, fileId]);
  const assistantBook = useMemo(() => ({ folder: mountId, filename: name, driveFileId: fileId }), [mountId, name, fileId]);
  const port = useRef<AssistantHost | null>(null);
  const commentsOpen = useRef<(() => boolean) | null>(null);
  const registerComments = useCallback((open: () => boolean) => {
    commentsOpen.current = open;
    return () => { if (commentsOpen.current === open) commentsOpen.current = null; };
  }, []);
  const assistantViewer = useMemo(() => AssistantExtension && url ? {
    book: assistantBook,
    access: 'free-drive' as const,
    register(host: AssistantHost) { port.current = host; return () => { if (port.current === host) port.current = null; }; },
    async captureClip(capture: PdfGpuCaptureResult, update: UpdateBookmarkRequest) {
      const item = await clips.create({ operationId: createBrowserUuid(), pageIndex: capture.pageIndex, rect: capture.rect,
        borderColor: update.borderColor ?? '#f59e0b', fillColor: update.fillColor ?? null, fillOpacity: update.fillOpacity ?? 0.2,
        comment: update.comment ?? null, imageMimeType: capture.mimeType, imageBase64: capture.imageBase64 });
      clipModel.upsert(item);
      return item;
    },
    openPanel(panel: string) {
      if (panel === 'export') { setExportOpen(true); return true; }
      if (panel === 'comments') return commentsOpen.current?.() ?? false;
      return false;
    },
  } : undefined, [AssistantExtension, url, assistantBook, clips, clipModel]);
  const assistantHost = useMemo<AssistantHost>(() => ({
    snapshot: () => port.current?.snapshot() ?? { tabId: assistantTabId(), surface: 'viewer', book: assistantBook, viewer: { access: 'free-drive' }, outline: { status: 'unloaded' } },
    async execute(action, args) {
      if (action === 'host.invalidate') return invalidateAssistantContent(args);
      if (action === 'cover.upload') return uploadAssistantCover(args);
      if (action === 'library.open_book') {
        const { folder, filename, driveFileId, page } = args;
        if (typeof folder !== 'string' || typeof filename !== 'string' || !filename) throw new Error('Book is required.');
        openViewer({ folder, filename, driveFileId: typeof driveFileId === 'string' ? driveFileId : undefined, page: typeof page === 'number' ? page : undefined });
        return { requested: filename };
      }
      if (!port.current) throw new Error('Viewer is not available.');
      return port.current.execute(action, args);
    },
  }), [assistantBook]);

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <ViewerDocumentHeader folder={folder} filename={name} onBack={() => window.location.assign(returnPath)}
      fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen((current) => !current)} />
    {url && <>
      {clipsFailed && <Alert severity="error">{t('clipLoadFailed')}</Alert>}
      <PdfGpuViewer key={url} url={url} readOnly uiHidden={fullscreen} colorAdjustments={colorAdjustments}
        assistantViewer={assistantViewer}
        readingBook={{ folder, filename: name, source: 'drive:' + fileId }}
        commentBook={commentBook} bookmarks={clipModel.getAll()} openClipsOnMount={search.get('clips') === '1'}
        onBookmarkCaptured={captureClip} onBookmarkUpdated={updateClip} onBookmarkDeleted={removeClip}
        onBookmarkRefresh={() => reloadClips()} onColorAdjustmentsChange={model.setColorAdjustments} documentActions={() => <>
          <ViewerDocumentActions onDownload={() => setExportOpen(true)} />
          <BookCommentButton book={commentBook} disabled={false} registerOpen={registerComments} />
          {AssistantExtension && <AssistantExtension host={assistantHost} surface="viewer" />}
        </>} />
      <DocumentExportDialog open={exportOpen} folder={folder} filename={name} documentUrl={url} onClose={() => setExportOpen(false)} />
    </>}
  </Box>;
}
