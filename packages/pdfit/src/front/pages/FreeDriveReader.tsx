
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box } from '@mui/material';
import { useParams, useSearchParams } from 'react-router-dom';
import { FREE_DRIVE_PATH, driveIdPattern, uuidPattern } from '../../common/protocol/free-drive/index.js';
import PdfGpuViewer from '../components/PdfGpuViewer/index.js';
import DocumentExportDialog from '../components/DocumentExportDialog.js';
import { ViewerDocumentActions } from '../components/ViewerToolbar/index.js';
import ViewerDocumentHeader from '../components/ViewerToolbar/ViewerDocumentHeader.js';
import { freeDriveFolderHref } from '../model/freeDriveModel.js';
import { ViewerSessionModel } from '../viewer/sessionModel.js';

export default function FreeDriveReader() {
  const { mountId = '', fileId = '' } = useParams<{ mountId: string; fileId: string }>();
  const [search] = useSearchParams();
  const name = search.get('name') || 'Google Drive';
  const folder = search.get('folderName') || 'Google Drive';
  const parent = search.get('folder');
  const validMount = uuidPattern.test(mountId);
  const returnPath = validMount ? freeDriveFolderHref(mountId, parent && driveIdPattern.test(parent) ? parent : null) : '/drive';
  const url = validMount && driveIdPattern.test(fileId) ? FREE_DRIVE_PATH + '/mounts/' + mountId + '/pdf/' + fileId : '';
  const model = useMemo(() => new ViewerSessionModel(), [url]);
  const colorAdjustments = useSyncExternalStore(model.subscribe, model.getColorAdjustments);
  const [exportOpen, setExportOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => { document.title = name; }, [name]);

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <ViewerDocumentHeader folder={folder} filename={name} onBack={() => window.location.assign(returnPath)}
      fullscreen={fullscreen} onToggleFullscreen={() => setFullscreen((current) => !current)} />
    {url && <>
      <PdfGpuViewer key={url} url={url} readOnly uiHidden={fullscreen} colorAdjustments={colorAdjustments}
        onColorAdjustmentsChange={model.setColorAdjustments} documentActions={() => <ViewerDocumentActions onDownload={() => setExportOpen(true)} />} />
      <DocumentExportDialog open={exportOpen} folder={folder} filename={name} documentUrl={url} onClose={() => setExportOpen(false)} />
    </>}
  </Box>;
}
