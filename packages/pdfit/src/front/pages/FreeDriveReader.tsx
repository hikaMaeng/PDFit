
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { useParams, useSearchParams } from 'react-router-dom';
import { FREE_DRIVE_PATH, driveIdPattern, uuidPattern } from '../../common/protocol/free-drive/index.js';
import PdfGpuViewer from '../components/PdfGpuViewer/index.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { ViewerSessionModel } from '../viewer/sessionModel.js';

export default function FreeDriveReader() {
  const { mountId = '', fileId = '' } = useParams<{ mountId: string; fileId: string }>();
  const [search] = useSearchParams();
  const name = search.get('name') || 'Google Drive';
  const parent = search.get('folder');
  const validFolder = parent && driveIdPattern.test(parent) ? '?' + new URLSearchParams({ folder: parent }) : '';
  const validMount = uuidPattern.test(mountId);
  const returnPath = validMount ? '/drive/' + mountId + validFolder : '/drive';
  const { t } = usePdfitI18n();
  const url = validMount && driveIdPattern.test(fileId) ? FREE_DRIVE_PATH + '/mounts/' + mountId + '/pdf/' + fileId : '';
  const model = useMemo(() => new ViewerSessionModel(), [url]);
  const colorAdjustments = useSyncExternalStore(model.subscribe, model.getColorAdjustments);
  useEffect(() => { document.title = name; }, [name]);

  return <Box component="main" sx={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>
    <Box component="header" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.5 }}>
      <Button href={returnPath} sx={{ whiteSpace: 'nowrap' }}>{t('backToList')}</Button>
      <Typography component="h1" variant="subtitle1" noWrap title={name} sx={{ flex: 1 }}>{name}</Typography>
      {url && <Button href={url} download={name} sx={{ whiteSpace: 'nowrap' }}>{t('exportDocument')}</Button>}
    </Box>
    {url && <PdfGpuViewer key={url} url={url} readOnly colorAdjustments={colorAdjustments} onColorAdjustmentsChange={model.setColorAdjustments} />}
  </Box>;
}
