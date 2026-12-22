
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
  const commentBook = { folder: mountId, filename: name, driveFileId: fileId, freeDrive: true };

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <ViewerDocumentHeader folder={folder} filename={name} onBack={() => window.location.assign(returnPath)}
      fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen((current) => !current)} />
    {url && <>
      {clipsFailed && <Alert severity="error">{t('clipLoadFailed')}</Alert>}
      <PdfGpuViewer key={url} url={url} readOnly uiHidden={fullscreen} colorAdjustments={colorAdjustments}
        readingBook={{ folder, filename: name, source: 'drive:' + fileId }}
        commentBook={commentBook} bookmarks={clipModel.getAll()} openClipsOnMount={search.get('clips') === '1'}
        onBookmarkCaptured={captureClip} onBookmarkUpdated={updateClip} onBookmarkDeleted={removeClip}
        onBookmarkRefresh={() => reloadClips()} onColorAdjustmentsChange={model.setColorAdjustments} documentActions={() => <>
          <ViewerDocumentActions onDownload={() => setExportOpen(true)} />
          <BookCommentButton book={commentBook} disabled={false} />
        </>} />
      <DocumentExportDialog open={exportOpen} folder={folder} filename={name} documentUrl={url} onClose={() => setExportOpen(false)} />
    </>}
  </Box>;
}
