import { memo, useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, LinearProgress, TextField, Tooltip, Typography } from '@mui/material';
import { purple } from '@mui/material/colors';
import { alpha, type Theme } from '@mui/material/styles';
import DocumentScannerOutlinedIcon from '@mui/icons-material/DocumentScannerOutlined';
import { isOcrScanActive, type OcrScanJob } from '../../../common/protocol/ocr/scan.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { usePdfitI18n, type PdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOcrScanModel, type SavedScanPages } from '../../model/ocrScanModel.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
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
  blank: scanKeys.blank,
  unsaved: scanKeys.unsaved,
  queued: scanKeys.pageQueued,
  inferring: scanKeys.pageInferring,
} as const;

const pageStatusColors = { saved: 'success', queued: 'warning', inferring: 'info' } as const;
type PageStatus = keyof typeof pageStatusKeys;

function statusStyle(status: PageStatus | undefined) {
  const color = (theme: Theme) => {
    if (status === 'blank') return theme.palette.mode === 'dark' ? purple[300] : purple[700];
    if (status && status !== 'unsaved') return theme.palette[pageStatusColors[status]].main;
    return null;
  };
  return {
    border: '1px solid', textAlign: 'center',
    borderColor: (theme: Theme) => color(theme) ?? theme.palette.divider,
    bgcolor: (theme: Theme) => {
      const tint = color(theme);
      if (tint) return alpha(tint, 0.16);
      return status === 'unsaved' ? theme.palette.action.hover : 'transparent';
    },
  } as const;
}

const legendSx = {
  display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0, whiteSpace: 'nowrap', gap: { xs: '2px', sm: 0.5 },
  '& > span': { borderRadius: 0.5, px: { xs: '2px', sm: 0.5 }, py: '2px', fontSize: { xs: '10px', sm: '12px' }, lineHeight: 1.25 },
} as const;

const ScanPageGrid = memo(function ScanPageGrid({ pageCount, pages, job, title, onSelectPage }: {
  pageCount: number;
  pages: SavedScanPages | null;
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
    const saved = pages?.get(page - 1);
    if (saved) return saved;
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

function ScanPagesDialog({ pageCount, pages, job, failed, notice, failure, onRefresh, onClose, onSelectPage }: {
  pageCount: number;
  pages: SavedScanPages | null;
  job: OcrScanJob | null;
  failed: boolean;
  notice: string | null;
  failure: OcrScanJob['failure'];
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
  onSelectPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);

  const status = t(scanKeys.status);
  const statusText = [...new Set([
    failed ? t(scanKeys.requestFailed) : null,
    notice,
    failure === 'unavailable' ? t(scanKeys.unavailable) : null,
    failure === 'source-changed' ? t(scanKeys.sourceChanged) : null,
    !pages && !failed ? t(scanKeys.loading) : null,
  ].filter(Boolean))].join(' ');
  const knownPages = failed ? null : pages;
  return <Dialog open onClose={onClose} maxWidth={false} aria-labelledby={title} PaperProps={{
    ref: paperRef,
    sx: { m: { xs: 1, sm: 4 }, width: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 64px)' }, maxWidth: 'sm' },
  }}>
    <Box component="header" {...titleBarProps} dir="ltr" sx={{
      ...viewerPopupTitleBarSx,
      display: 'flex', alignItems: 'center', flexShrink: 0, gap: { xs: '3px', sm: 0.75 },
      pl: { xs: 1, sm: 2 }, paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.5,
    }}>
      <Typography id={title} component="h2" variant="h6" noWrap title={status} dir="auto"
        sx={{ minWidth: 0, textAlign: 'left', fontSize: { xs: '0.8125rem', sm: '1.25rem' } }}>{status}</Typography>
      <Typography component="span" variant="caption" role="status" noWrap dir="auto" title={statusText || undefined}
        color={failed ? 'error.main' : 'text.secondary'} sx={{
          flex: '1 1 0', minWidth: 0, textAlign: 'left', fontSize: { xs: '0.6875rem', sm: '0.75rem' },
        }}>
        {statusText}
      </Typography>
      <Box sx={legendSx}>
        {scanKeys.legend.map(([state, label]) => <Typography key={state} variant="caption" dir="auto"
          sx={statusStyle(state)}>{t(label)}</Typography>)}
      </Box>
      <ViewerPopupRefreshButton onRefresh={onRefresh} />
      <ViewerPopupCloseButton size="medium" onClose={onClose} />
    </Box>
    <DialogContent dividers sx={{ px: { xs: 1.5, sm: 2 }, py: 1, borderBottom: 0 }}>
      <ScanPageGrid pageCount={pageCount} pages={knownPages} job={job} title={title} onSelectPage={onSelectPage} />
    </DialogContent>
  </Dialog>;
}

function ActiveScanPagesDialog({ id, pages, modelPages, notice, onRefresh, onClose }: {
  id: string;
  pages: readonly number[];
  modelPages: OcrScanJob['modelPages'];
  notice: string | null;
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { t, language } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const formatNumber = new Intl.NumberFormat(language, { useGrouping: false });

  return <Dialog open onClose={onClose} aria-labelledby={title} PaperProps={{ id, ref: paperRef, sx: {
    width: 272, maxWidth: 'calc(100% - 32px)', maxHeight: 'min(316px, calc(100% - 32px))', m: 2,
  } }}>
    <DialogTitle id={`${title}-header`} {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 2, py: 1.25, fontSize: '1rem' }}>
      <span id={title}>{t(scanKeys.activePages)}</span>
      <ViewerPopupRefreshButton onRefresh={onRefresh} />
    </DialogTitle>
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
  useEffect(() => dialogOpen ? model.watchPages() : undefined, [dialogOpen, model]);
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
  const scanProgress = job ? model.scanProgress : null;
  const percent = scanProgress?.percent ?? 0;
  const remainingSeconds = scanProgress?.remainingSeconds ?? 0;
  const percentText = new Intl.NumberFormat(language, { style: 'percent' }).format(percent / 100);
  const formatTimePart = new Intl.NumberFormat(language, { useGrouping: false, minimumIntegerDigits: 2 });
  const timeText = `${formatTimePart.format(Math.floor(remainingSeconds / 60))}:${formatTimePart.format(remainingSeconds % 60)}`;
  const estimateLabel = t(scanKeys.estimate, { percent: percentText, time: timeText });
  const selectScanPage = useCallback((page: number) => { setDialogOpen(false); onNavigateToPage(page); }, [onNavigateToPage]);

  return <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, gap: 0.25 }}>
    <Tooltip title={error ? notice : t(scanKeys.status)} arrow describeChild>
      <IconButton size="small" color={error ? 'error' : 'default'} aria-label={t(scanKeys.status)} aria-haspopup="dialog" aria-expanded={dialogOpen}
        onClick={() => setDialogOpen(true)} sx={{ minWidth: 36, minHeight: 36, px: 0.75, py: 0.25, borderRadius: 1 }}>
        <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
          <DocumentScannerOutlinedIcon sx={{ fontSize: 17 }} />
          <Box component="span" lang="en" translate="no" aria-hidden="true" sx={{ fontSize: '0.625rem', lineHeight: 1, fontWeight: 500 }}>{toolbarLabels.scan}</Box>
        </Box>
      </IconButton>
    </Tooltip>
    {(active || (job?.status === 'completed' && scanProgress)) && <Typography component="span" title={estimateLabel}
      color="text.secondary"
      sx={{ fontSize: '0.6875rem', fontVariantNumeric: 'tabular-nums', minWidth: '4ch', px: 0.25, textAlign: 'center', whiteSpace: 'nowrap' }}>
      {percentText}{' · '}<bdi dir="ltr">{timeText}</bdi>
    </Typography>}
    {active ? <>
      <Box sx={{ width: 82, flexShrink: 0 }}>
        <Tooltip title={progressLabel} arrow describeChild>
          <ButtonBase aria-haspopup="dialog" aria-expanded={activeDialogOpen} aria-controls={activeDialogOpen ? activeDialogId : undefined}
            onClick={() => { setActiveDialogOpen(true); void model.refresh(); }} sx={{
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
        <LinearProgress variant="determinate" value={percent} aria-label={progressLabel} aria-valuetext={estimateLabel} />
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
    {dialogOpen && <ScanPagesDialog pageCount={pageCount} pages={model.pages} failed={model.pagesFailed} onRefresh={model.refreshStatus}
      job={active && !failed ? job : null}
      notice={notice ?? (active ? progressLabel : null)} failure={job?.failure} onClose={() => setDialogOpen(false)}
      onSelectPage={selectScanPage} />}
    {activeDialogOpen && <ActiveScanPagesDialog id={activeDialogId} pages={activePages} modelPages={job?.modelPages} onRefresh={model.refresh}
      notice={notice ?? (cancelling || !activePages.length ? progressLabel : null)} onClose={() => setActiveDialogOpen(false)} />}
  </Box>;
});
