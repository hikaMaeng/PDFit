import { memo, useCallback, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, LinearProgress, TextField, Tooltip, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import DocumentScannerOutlinedIcon from '@mui/icons-material/DocumentScannerOutlined';
import { isOcrScanActive, type OcrScanJob } from '../../../common/protocol/ocr/scan.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { usePdfitI18n, type PdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOcrScanModel } from '../../model/ocrScanModel.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { scanKeys, toolbarLabels } from './resource.js';

function scanNotice(job: OcrScanJob | null, requestFailed: boolean, t: PdfitI18n['t']) {
  if (requestFailed) return t(scanKeys.requestFailed);
  if (job?.status === 'failed' || job?.status === 'stopping') return t(scanKeys.failed, { page: job.failedPage ?? job.startPage });
  if (job?.status === 'completed') return t(scanKeys.completed);
  if (job?.status === 'cancelled') return t(scanKeys.cancelled);
  return null;
}

const pageStatusKeys = {
  saved: scanKeys.saved,
  unsaved: scanKeys.unsaved,
  queued: scanKeys.pageQueued,
  inferring: scanKeys.pageInferring,
} as const;

const pageStatusColors = { saved: 'success', queued: 'warning', inferring: 'info' } as const;
type PageStatus = keyof typeof pageStatusKeys;

function statusStyle(status: PageStatus | undefined) {
  const color = status && status !== 'unsaved' ? pageStatusColors[status] : null;
  return {
    border: '1px solid', textAlign: 'center',
    borderColor: color ? `${color}.main` : 'divider',
    bgcolor: (theme: Theme) => {
      if (color) return alpha(theme.palette[color].main, 0.16);
      return status === 'unsaved' ? theme.palette.action.hover : 'transparent';
    },
  } as const;
}

const legendSx = {
  display: 'flex', flexWrap: 'wrap', gap: { xs: '3px', sm: 0.5 },
  '& > span': { borderRadius: 0.5, px: { xs: '3px', sm: 0.5 }, py: '2px', fontSize: { xs: '10px', sm: '12px' }, lineHeight: 1.25 },
} as const;

const ScanPageGrid = memo(function ScanPageGrid({ pageCount, pages, job, title, onSelectPage }: {
  pageCount: number;
  pages: ReadonlySet<number> | null;
  job: OcrScanJob | null;
  title: string;
  onSelectPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const queue = job?.status === 'running' ? job.scanQueue : undefined;
  const nextPage = queue?.nextPage;
  const queueEnd = job?.pageCount ?? 0;
  const retries = new Set(queue?.retryPages);

  function pageStatus(page: number): PageStatus | undefined {
    const modelPhase = job?.modelPages?.[page];
    if (modelPhase === 'running') return 'inferring';
    if (pages?.has(page - 1)) return 'saved';
    if ((job?.status === 'running' && modelPhase === 'queued') || retries.has(page)
      || (nextPage != null && page >= nextPage && page <= queueEnd)) return 'queued';
    return pages ? 'unsaved' : undefined;
  }

  return <Box component="ul" role="list" aria-labelledby={title} sx={{
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(30px, 1fr))', gap: '3px', listStyle: 'none', m: 0, p: 0,
    fontSize: '10px', lineHeight: '14px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
    '& > li': { contentVisibility: 'auto', containIntrinsicBlockSize: '18px' },
  }}>
    {Array.from({ length: pageCount }, (_, index) => {
      const page = index + 1;
      const status = pageStatus(page);
      const label = status ? t(scanKeys.pageStatus, { page, status: t(pageStatusKeys[status]) }) : t(scanKeys.goToPage, { page });
      return <li key={page}>
        <ButtonBase aria-label={label} title={label} onClick={() => onSelectPage(page)} sx={{
          ...statusStyle(status), width: '100%', borderRadius: 0.5, py: '1px',
          font: 'inherit', fontVariantNumeric: 'inherit',
          '&:hover, &.Mui-focusVisible': { borderColor: 'primary.main' },
        }}>{page}</ButtonBase>
      </li>;
    })}
  </Box>;
});

function ScanPagesDialog({ pageCount, pages, job, failed, notice, failure, onRetry, onClose, onSelectPage }: {
  pageCount: number;
  pages: ReadonlySet<number> | null;
  job: OcrScanJob | null;
  failed: boolean;
  notice: string | null;
  failure: OcrScanJob['failure'];
  onRetry: () => void;
  onClose: () => void;
  onSelectPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);

  const saved = t(scanKeys.saved);
  const unsaved = t(scanKeys.unsaved);
  const status = t(scanKeys.status);
  const knownPages = failed ? null : pages;
  return <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={title} PaperProps={{
    ref: paperRef,
    sx: { m: { xs: 1.5, sm: 4 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' } },
  }}>
    <Box component="header" {...titleBarProps} dir="ltr" sx={{
      ...viewerPopupTitleBarSx,
      display: 'flex', alignItems: 'center', flexShrink: 0, gap: { xs: 0.5, sm: 0.75 },
      pl: { xs: 1, sm: 2 }, paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.5,
    }}>
      <Typography id={title} component="h2" variant="h6" noWrap title={status} dir="auto"
        sx={{ flex: 1, textAlign: 'left', fontSize: { xs: '0.8125rem', sm: '1.25rem' } }}>{status}</Typography>
      {knownPages && <Box sx={{ ...legendSx, flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
        <Typography variant="caption" dir="auto" sx={statusStyle('saved')}>{saved}</Typography>
        <Typography variant="caption" dir="auto" sx={statusStyle('unsaved')}>{unsaved}</Typography>
      </Box>}
      <ViewerPopupCloseButton size="medium" onClose={onClose} />
    </Box>
    <DialogContent dividers sx={{ px: { xs: 1.5, sm: 2 }, py: 1, borderBottom: 0 }}>
      {(notice || job) && <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
        {notice && <Typography variant="body2" role="status">{notice}</Typography>}
        {job && <Box sx={legendSx}>
          <Typography variant="caption" dir="auto" sx={statusStyle('queued')}>{t(scanKeys.pageQueued)}</Typography>
          <Typography variant="caption" dir="auto" sx={statusStyle('inferring')}>{t(scanKeys.pageInferring)}</Typography>
        </Box>}
      </Box>}
      {failure === 'unavailable' && <Alert severity="warning" sx={{ mb: 1 }}>{t('ocrUnavailable')}</Alert>}
      {failure === 'source-changed' && <Alert severity="warning" sx={{ mb: 1 }}>{t(scanKeys.sourceChanged)}</Alert>}
      {failed && <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>{t('retry')}</Button>}>
        {t(scanKeys.requestFailed)}
      </Alert>}
      {!pages && !failed && <Typography role="status" variant="body2" sx={{ mb: 1 }}>{t('loading')}</Typography>}
      <ScanPageGrid pageCount={pageCount} pages={knownPages} job={job} title={title} onSelectPage={onSelectPage} />
    </DialogContent>
  </Dialog>;
}

function ActiveScanPagesDialog({ id, pages, modelPages, notice, onClose }: {
  id: string;
  pages: readonly number[];
  modelPages: OcrScanJob['modelPages'];
  notice: string | null;
  onClose: () => void;
}) {
  const { t, language } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const formatNumber = new Intl.NumberFormat(language, { useGrouping: false });

  return <Dialog open onClose={onClose} aria-labelledby={title} PaperProps={{ id, ref: paperRef, sx: {
    width: 272, maxWidth: 'calc(100% - 32px)', maxHeight: 'min(316px, calc(100% - 32px))', m: 2,
  } }}>
    <DialogTitle id={title} {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, px: 2, py: 1.25, fontSize: '1rem' }}>{t(scanKeys.activePages)}</DialogTitle>
    <DialogContent dividers sx={{ p: 2 }}>
      {notice && <Typography role="status" variant="body2" sx={{ mb: pages.length ? 1 : 0 }}>{notice}</Typography>}
      {modelPages && Object.keys(modelPages).length > 0 && <Box role="status" sx={{ mb: 1 }}>
        {(['queued', 'running'] as const).map((phase) => {
          const matching = pages.filter((page) => modelPages[page] === phase);
          if (!matching.length) return null;
          return <Typography key={phase} variant="body2">
            {t(scanKeys[phase === 'queued' ? 'modelQueued' : 'modelRunning'])} {matching.map((page) => formatNumber.format(page)).join(', ')}
          </Typography>;
        })}
      </Box>}
      {pages.length > 0 && <Box component="ul" role="list" aria-labelledby={title} sx={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(40px, 1fr))', gap: 0.75, listStyle: 'none', m: 0, p: 0,
      }}>
        {pages.map((page) => <Box component="li" key={page} sx={{
          display: 'grid', placeItems: 'center', aspectRatio: '1', border: '1px solid', borderColor: 'primary.main',
          borderRadius: 0.5, bgcolor: 'action.hover', fontSize: '0.8125rem', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
        }}>{formatNumber.format(page)}</Box>)}
      </Box>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t('close')}</Button></DialogActions>
  </Dialog>;
}

// see apps/pdfit/docs/usage.md#document-scan
export const ScanControls = memo(function ScanControls({ folder, filename, revision, pageCount, onNavigateToPage }: OcrScanBook & {
  pageCount: number;
  onNavigateToPage: (page: number) => void;
}) {
  const { t, language } = usePdfitI18n();
  const model = getOcrScanModel(folder, filename, revision);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [activeDialogOpen, setActiveDialogOpen] = useState(false);
  const activeDialogId = useId();
  const [pageInput, setPageInput] = useState('1');
  const { pending, failed } = model;
  const job = pending === 'start' ? null : model.job;
  const active = isOcrScanActive(job) || pending === 'start';
  const cancelling = job?.status === 'cancelling' || pending === 'cancel';
  const startPage = Number(pageInput);
  const validPage = Number.isSafeInteger(startPage) && startPage >= 1 && startPage <= pageCount;
  const error = failed || job?.status === 'failed' || job?.status === 'stopping';
  const notice = scanNotice(job, failed, t);
  const total = job?.pageCount;
  const activePages = job?.activePages ?? [];
  const formatNumber = new Intl.NumberFormat(language, { useGrouping: false });
  const activeCount = formatNumber.format(activePages.length);
  const countLabel = t(scanKeys.activeCount, { count: activeCount });
  const pagePreview = activePages.slice(0, 2).map((page) => formatNumber.format(page)).join(',');
  const waitingLabel = active ? t(total ? scanKeys.queued : scanKeys.preparing) : countLabel;
  const progressLabel = notice ?? (cancelling ? t(scanKeys.cancelling) : activePages.length
    ? t(scanKeys.progress, { count: activeCount }) : waitingLabel);
  const progress = job && total && total >= job.startPage ? Math.floor(100 * job.processedPages / (total - job.startPage + 1)) : undefined;
  const savedPages = model.pages;
  const scannedPercent = useMemo(() => model.scannedPercent(pageCount), [model, pageCount, savedPages]);
  const selectScanPage = useCallback((page: number) => { setDialogOpen(false); onNavigateToPage(page); }, [onNavigateToPage]);

  return <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, gap: 0.25 }}>
    <Tooltip title={error ? notice : t(scanKeys.status)} arrow describeChild>
      <IconButton size="small" color={error ? 'error' : 'default'} aria-label={t(scanKeys.status)} aria-haspopup="dialog" aria-expanded={dialogOpen}
        onClick={() => { setDialogOpen(true); void model.refreshPages(); }} sx={{ minWidth: 36, minHeight: 36, px: 0.75, py: 0.25, borderRadius: 1 }}>
        <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
          <DocumentScannerOutlinedIcon sx={{ fontSize: 17 }} />
          <Box component="span" lang="en" translate="no" aria-hidden="true" sx={{ fontSize: '0.625rem', lineHeight: 1, fontWeight: 500 }}>{toolbarLabels.scan}</Box>
        </Box>
      </IconButton>
    </Tooltip>
    {scannedPercent !== null && <Typography component="span" role="meter" aria-label={t(scanKeys.coverage)}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={scannedPercent} color="text.secondary"
      sx={{ fontSize: '0.6875rem', fontVariantNumeric: 'tabular-nums', minWidth: '4ch', px: 0.25, textAlign: 'center', whiteSpace: 'nowrap' }}>
      {new Intl.NumberFormat(language, { style: 'percent' }).format(scannedPercent / 100)}
    </Typography>}
    {active ? <>
      <Box sx={{ width: 82, flexShrink: 0 }}>
        <Tooltip title={progressLabel} arrow describeChild>
          <ButtonBase aria-haspopup="dialog" aria-expanded={activeDialogOpen} aria-controls={activeDialogOpen ? activeDialogId : undefined}
            onClick={() => setActiveDialogOpen(true)} sx={{
              width: '100%', minHeight: 24, gap: '3px', borderRadius: 0.5, whiteSpace: 'nowrap',
              fontSize: '0.6875rem', fontVariantNumeric: 'tabular-nums',
              '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' },
            }}>
            {activePages.length > 0 ? <>
              <Box component="bdi" dir="ltr" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {pagePreview}{activePages.length > 2 && '…'}
              </Box>{' '}
              <Box component="span" sx={{ flexShrink: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>{countLabel}</Box>
            </> : <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{progressLabel}</Box>}
          </ButtonBase>
        </Tooltip>
        <LinearProgress variant={progress === undefined ? 'indeterminate' : 'determinate'} value={progress}
          aria-label={progressLabel} />
      </Box>
      <Button size="small" color="inherit" sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} disabled={job?.status !== 'running' || cancelling}
        onClick={() => { if (job) void model.change({ id: job.id }); }}>{t('cancel')}</Button>
    </> : <Box component="form" sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}
      onSubmit={(event) => { event.preventDefault(); if (validPage) void model.change({ startPage }); }}>
      <TextField size="small" type="number" value={pageInput} onChange={(event) => setPageInput(event.target.value)}
        inputProps={{ min: 1, max: pageCount, step: 1, inputMode: 'numeric', 'aria-label': t(scanKeys.startPage),
          style: { textAlign: 'center', width: 36, padding: '3px 4px', fontSize: '0.8rem' } }}
        sx={{ '& input': { MozAppearance: 'textfield', '&::-webkit-inner-spin-button, &::-webkit-outer-spin-button': { WebkitAppearance: 'none', margin: 0 } } }} />
      <Button type="submit" size="small" color="inherit" sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} disabled={!validPage}>{t(scanKeys.start)}</Button>
    </Box>}
    {dialogOpen && <ScanPagesDialog pageCount={pageCount} pages={model.pages} failed={model.pagesFailed} onRetry={model.refreshPages}
      job={active && !failed ? job : null}
      notice={notice ?? (active ? progressLabel : null)} failure={job?.failure} onClose={() => setDialogOpen(false)}
      onSelectPage={selectScanPage} />}
    {activeDialogOpen && <ActiveScanPagesDialog id={activeDialogId} pages={activePages} modelPages={job?.modelPages}
      notice={notice ?? (cancelling || !activePages.length ? progressLabel : null)} onClose={() => setActiveDialogOpen(false)} />}
  </Box>;
});
