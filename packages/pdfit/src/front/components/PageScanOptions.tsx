import { useEffect, useSyncExternalStore } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { isOcrScanActive } from '../../common/protocol/ocr/scan.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pageOcrModel } from '../model/pageOcr.js';
import { getOcrScanModel } from '../model/ocrScanModel.js';
import { scanKeys } from './ViewerToolbar/resource.js';
import { RSC } from './resource.js';

export function PageScanOptions({ configured }: { configured?: boolean }) {
  const { t } = usePdfitI18n();
  const { folder, filename, revision, page, pageCount } = pageOcrModel.target!;
  const model = getOcrScanModel(folder, filename, revision ?? undefined);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  useEffect(() => model.watchPages(), [model]);
  const saved = model.pages?.has(page - 1);
  useEffect(() => {
    if (saved && configured !== undefined) pageOcrModel.refresh();
  }, [saved, page, configured]);
  const active = !!model.pending || isOcrScanActive(model.job);
  const missing = model.pages && !model.pagesFailed ? pageCount - model.pages.size : null;
  return <Box sx={{ display: 'grid', gap: 1.5, justifyItems: 'start', py: 1 }}>
    <Typography role="status" variant="body2" color="text.secondary">{t(RSC.VIEWER_OCR_UNSCANNED_STATUS)}</Typography>
    {configured === undefined && <Button variant="outlined" onClick={pageOcrModel.checkPage}>{t('refresh')}</Button>}
    {configured === false && <Box component="ol" sx={{ m: 0, pl: 2.5, typography: 'body2', '& li': { mb: 1 } }}>
      {[RSC.VIEWER_SCAN_SERVER, RSC.VIEWER_SCAN_MODEL, RSC.VIEWER_SCAN_SAVE].map(key => <li key={key}>{t(key)}</li>)}
    </Box>}
    {configured && <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <Button variant="contained" disabled={active} onClick={pageOcrModel.scanPage}>{t(RSC.VIEWER_OCR_SCAN_BUTTON)}</Button>
        <Button variant="outlined" disabled={active || !missing} data-testid="page-scan-all"
          onClick={() => void model.change({ startPage: 1, priorityPage: page })}>
          {t(RSC.VIEWER_SCAN_ALL)}&nbsp;<bdi dir="ltr">({missing ?? '…'} / {pageCount})</bdi>
        </Button>
      </Box>
      {active && <Typography role="status" variant="body2">{t(scanKeys.queued)}</Typography>}
      {model.job?.status === 'failed' && <Typography role="alert" variant="body2" color="error">
        {t(scanKeys.failed, { page: model.job.failedPage ?? page })}
      </Typography>}
      {(model.failed || model.pagesFailed) && <Button onClick={model.refreshStatus}>
        {t(model.failed ? scanKeys.requestFailed : scanKeys.pagesFailed)} · {t('refresh')}
      </Button>}
    </>}
    <Button size="small" disabled={active} onClick={() => void pageOcrModel.markBlank()}>
      {t(RSC.VIEWER_OCR_MARK_NO_RESULT_BUTTON)}
    </Button>
  </Box>;
}
