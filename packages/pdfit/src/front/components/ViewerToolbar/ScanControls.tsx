import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Button, ButtonBase, DialogActions, DialogContent, DialogTitle, LinearProgress, Tooltip, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import type { ViewerPanel } from '../../model/viewerPanel.js';
import GridViewOutlinedIcon from '@mui/icons-material/GridViewOutlined';
import DocumentScannerOutlinedIcon from '@mui/icons-material/DocumentScannerOutlined';
import { isOcrScanActive, type OcrScanJob, type SpeechPageProgress } from '../../../common/protocol/ocr/scan.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getOcrScanModel, type PageStatusSnapshot } from '../../model/ocrScanModel.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { scanKeys, toolbarLabels } from './resource.js';
import { ToolbarButton } from './ToolbarButton.js';
import { scanFeedback } from './scanFeedback.js';
import type { AssistantPanelRegistrar } from '../../assistantHost.js';
import { describePageStatus } from './scanPageAppearance.js';
import { indicatorColor } from './pageIndicators.js';
import { pageStatuses, type PageStatus } from '../PdfGpuViewer/pageScrollbarStatus.js';

function statusStyle(status: PageStatus | undefined) {
  return {
    border: '1px solid', textAlign: 'center',
    borderColor: (theme: Theme) => status ? indicatorColor(status, theme) : theme.palette.divider,
    bgcolor: (theme: Theme) => {
      if (!status) return 'transparent';
      return status === 'unsaved' ? theme.palette.action.hover : alpha(indicatorColor(status, theme), 0.16);
    },
  } as const;
}

// A script is ready both before the first audio clip and while some clips are still missing.
function scriptLegendStyle(theme: Theme) {
  const script = indicatorColor('script', theme);
  const partial = indicatorColor('partial', theme);
  return {
    border: '1px solid transparent',
    background: `linear-gradient(to right, ${alpha(script, 0.16)} 50%, ${alpha(partial, 0.16)} 50%) padding-box,
      linear-gradient(${theme.palette.background.paper} 0 0) padding-box,
      linear-gradient(to right, ${script} 50%, ${partial} 50%) border-box`,
  };
}

const legendSx = {
  display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0, whiteSpace: 'nowrap', gap: { xs: '2px', sm: 0.5 },
  '& > span': { borderRadius: 0.5, px: { xs: '2px', sm: 0.5 }, py: '2px', fontSize: { xs: '10px', sm: '12px' }, lineHeight: 1.25 },
} as const;

const ScanPageCell = memo(function ScanPageCell({ page, status, progress, number, onSelectPage }: {
  page: number;
  status?: PageStatus;
  progress?: SpeechPageProgress;
  number: Intl.NumberFormat;
  onSelectPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const description = status && describePageStatus(status, progress, t, number);
  const label = description ? t(scanKeys.pageStatus, { page, status: description }) : t(scanKeys.goToPage, { page });
  return <li>
    <ButtonBase aria-label={label} title={label} onClick={() => onSelectPage(page)} sx={{
      ...statusStyle(status), width: '100%', borderRadius: 0.5, py: '1px',
      font: 'inherit', fontVariantNumeric: 'inherit',
      '&:hover, &.Mui-focusVisible': { borderColor: 'primary.main' },
    }}>{page}</ButtonBase>
  </li>;
});

const ScanPageGrid = memo(function ScanPageGrid({ pageCount, markers, title, onSelectPage }: {
  pageCount: number;
  markers: PageStatusSnapshot;
  title: string;
  onSelectPage: (page: number) => void;
}) {
  const { language } = usePdfitI18n();
  const number = useMemo(() => new Intl.NumberFormat(language, { useGrouping: false }), [language]);
  const pageStatus = pageStatuses(markers);

  return <Box component="ul" role="list" aria-labelledby={title} sx={{
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(30px, 1fr))', gap: '3px', listStyle: 'none', m: 0, p: 0,
    fontSize: '10px', lineHeight: '14px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
    '& > li': { contentVisibility: 'auto', containIntrinsicBlockSize: '18px' },
  }}>
    {Array.from({ length: pageCount }, (_, index) => {
      const page = index + 1;
      return <ScanPageCell key={page} page={page} status={pageStatus(page)} progress={markers.speech?.get(index)}
        number={number} onSelectPage={onSelectPage} />;
    })}
  </Box>;
});

function ScanPagesDialog({ pageCount, markers, jobFailed, pagesFailed, pagesNotice, notice, failure, onRefresh, onClose, onSelectPage }: {
  pageCount: number;
  markers: PageStatusSnapshot;
  jobFailed: boolean;
  pagesFailed: boolean;
  pagesNotice: string | null;
  notice: string | null;
  failure: OcrScanJob['failure'];
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
  onSelectPage: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);

  const statusText = [
    notice,
    failure === 'unavailable' ? t(scanKeys.unavailable) : null,
    failure === 'source-changed' ? t(scanKeys.sourceChanged) : null,
  ].filter(Boolean).join(' ');
  return <PopupDialog open onClose={onClose} maxWidth={false} aria-labelledby={title} PaperProps={{
    ref: paperRef,
    sx: { m: { xs: 1, sm: 4 }, width: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 64px)' }, maxWidth: 'sm' },
  }}>
    <Box component="header" {...titleBarProps} dir="ltr" sx={{
      ...viewerPopupTitleBarSx,
      display: 'flex', alignItems: 'center', flexShrink: 0, gap: { xs: '3px', sm: 0.75 },
      pl: { xs: 1, sm: 2 }, paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.5,
    }}>
      <Typography id={title} component="h2" variant="h6" noWrap lang="en" translate="no"
        sx={{ flexShrink: 0, textAlign: 'left', fontSize: { xs: '0.8125rem', sm: '1.25rem' } }}>{toolbarLabels.pages}</Typography>
      <Typography component="span" variant="caption" role="status" noWrap dir="auto" title={jobFailed ? undefined : statusText || undefined}
        color="text.secondary" sx={{
          flex: '1 1 0', minWidth: 0, textAlign: 'left', fontSize: { xs: '0.6875rem', sm: '0.75rem' },
        }}>
        {!jobFailed && statusText}
      </Typography>
      <Box sx={legendSx}>
        {scanKeys.legend.map(([state, label]) => <Typography key={state} variant="caption" dir="auto"
          title={state === 'script' ? t(scanKeys.scriptHint) : undefined}
          sx={state === 'script' ? scriptLegendStyle : statusStyle(state)}>{t(label)}</Typography>)}
      </Box>
      <ViewerPopupRefreshButton onRefresh={onRefresh} />
      <ViewerPopupCloseButton size="medium" onClose={onClose} />
    </Box>
    <DialogContent dividers sx={{ px: { xs: 1.5, sm: 2 }, py: 1, borderBottom: 0 }}>
      {jobFailed && statusText && <DismissibleAlert severity="error" sx={{ mb: 1 }}>{statusText}</DismissibleAlert>}
      {pagesFailed && pagesNotice ? <DismissibleAlert severity="error" sx={{ mb: 1 }}>{pagesNotice}</DismissibleAlert>
        : pagesNotice && <Typography role="status" variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {pagesNotice}
      </Typography>}
      <ScanPageGrid pageCount={pageCount} markers={markers} title={title} onSelectPage={onSelectPage} />
    </DialogContent>
  </PopupDialog>;
}

function ActiveScanPagesDialog({ id, pages, modelPages, notice, failed, onRefresh, onClose }: {
  id: string;
  pages: readonly number[];
  modelPages: OcrScanJob['modelPages'];
  notice: string | null;
  failed: boolean;
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { t, language } = usePdfitI18n();
  const title = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const formatNumber = new Intl.NumberFormat(language, { useGrouping: false });

  return <PopupDialog open onClose={onClose} aria-labelledby={title} PaperProps={{ id, ref: paperRef, sx: {
    width: 272, maxWidth: 'calc(100% - 32px)', maxHeight: 'min(316px, calc(100% - 32px))', m: 2,
  } }}>
    <DialogTitle id={`${title}-header`} {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 2, py: 1.25, fontSize: '1rem' }}>
      <span id={title}>{t(scanKeys.activePages)}</span>
      <ViewerPopupRefreshButton onRefresh={onRefresh} />
    </DialogTitle>
    <DialogContent dividers sx={{ p: 2 }}>
      {failed && notice ? <DismissibleAlert severity="error">{notice}</DismissibleAlert>
        : notice && <Typography role="status" variant="body2" sx={{ mb: pages.length ? 1 : 0 }}>{notice}</Typography>}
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
  </PopupDialog>;
}

export const ScanPagesButton = memo(function ScanPagesButton({ folder, filename, revision, panel }: OcrScanBook & { panel: ViewerPanel }) {
  const model = getOcrScanModel(folder, filename, revision);
  const open = useSyncExternalStore(panel.subscribe, panel.isOpen, panel.isOpen);
  const getError = () => model.failed || model.pagesFailed || model.job?.status === 'failed' || model.job?.status === 'stopping';
  const error = useSyncExternalStore(model.subscribe, getError, getError);
  return <ToolbarButton icon={<GridViewOutlinedIcon />} caption={toolbarLabels.pages} label={toolbarLabels.pages}
    color={error ? 'error' : 'default'} aria-haspopup="dialog" aria-expanded={open}
    data-testid="viewer-pages-open" onClick={panel.open} />;
});

// see apps/pdfit/docs/usage.md#document-scan
export const ScanControls = memo(function ScanControls({ folder, filename, revision, pageCount, panel, onNavigateToPage, registerAssistantPanel }: OcrScanBook & {
  panel: ViewerPanel;
  pageCount: number;
  onNavigateToPage: (page: number) => void;
  registerAssistantPanel?: AssistantPanelRegistrar;
}) {
  const { t, language } = usePdfitI18n();
  const model = getOcrScanModel(folder, filename, revision);
  const dialogOpen = useSyncExternalStore(panel.subscribe, panel.isOpen, panel.isOpen);
  const getStartPage = () => model.firstUnscannedPage(pageCount);
  const startPage = useSyncExternalStore(model.subscribe, getStartPage, getStartPage);
  const snapshot = dialogOpen ? model.getVersion : model.getControlsVersion;
  useSyncExternalStore(model.subscribe, snapshot, snapshot);
  const [activeDialogOpen, setActiveDialogOpen] = useState(false);
  useEffect(() => {
    const state = () => ({ open: dialogOpen, activeDialogOpen, job: model.getPageStatus().job, pending: model.pending });
    return registerAssistantPanel?.('scan', {
      open: () => { panel.open(); return true; }, state,
      close: () => { panel.close(); setActiveDialogOpen(false); return { ...state(), open: false, activeDialogOpen: false }; },
      refresh: async () => { await model.refreshStatus(); return state(); },
    });
  }, [registerAssistantPanel, model, panel, dialogOpen, activeDialogOpen]);
  useEffect(() => dialogOpen ? model.watchPages() : undefined, [dialogOpen, model]);
  const activeDialogId = useId();
  const { pending, failed, pages, pagesFailed } = model;
  const job = pending === 'start' ? null : model.job;
  const active = isOcrScanActive(job) || pending === 'start';
  const cancelling = job?.status === 'cancelling' || pending === 'cancel';
  const error = failed || job?.status === 'failed' || job?.status === 'stopping';
  const { job: currentJob, notice, pagesNotice } = scanFeedback(job, {
    requestFailed: failed, pagesFailed, hasPages: pages !== null,
  }, t);
  const total = currentJob?.pageCount;
  const activePages = currentJob?.activePages ?? [];
  const formatNumber = new Intl.NumberFormat(language, { useGrouping: false });
  const activeCount = formatNumber.format(activePages.length);
  const countLabel = t(scanKeys.activeCount, { count: activeCount });
  const pagePreview = activePages.slice(0, 2).map((page) => formatNumber.format(page)).join(',');
  const waitingLabel = active ? t(total ? scanKeys.queued : scanKeys.preparing) : countLabel;
  const progressLabel = notice ?? (cancelling ? t(scanKeys.cancelling) : activePages.length
    ? t(scanKeys.progress, { count: activeCount }) : waitingLabel);
  const scanProgress = currentJob ? model.scanProgress : null;
  const percent = scanProgress?.percent ?? 0;
  const remainingSeconds = scanProgress?.remainingSeconds ?? 0;
  const percentText = new Intl.NumberFormat(language, { style: 'percent' }).format(percent / 100);
  const formatTimePart = new Intl.NumberFormat(language, { useGrouping: false, minimumIntegerDigits: 2 });
  const timeText = `${formatTimePart.format(Math.floor(remainingSeconds / 60))}:${formatTimePart.format(remainingSeconds % 60)}`;
  const estimateLabel = t(scanKeys.estimate, { percent: percentText, time: timeText });
  const selectScanPage = useCallback((page: number) => { panel.close(); onNavigateToPage(page); }, [onNavigateToPage, panel]);

  return <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0, gap: 0.25 }}>
    {!failed && active && <Typography component="span" title={estimateLabel}
      color="text.secondary"
      sx={{ fontSize: '0.6875rem', fontVariantNumeric: 'tabular-nums', minWidth: '4ch', px: 0.25, textAlign: 'center', whiteSpace: 'nowrap' }}>
      {percentText}{' · '}<bdi dir="ltr">{timeText}</bdi>
    </Typography>}
    {active ? <>
      <Box sx={{ width: 82, minWidth: 0 }}>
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
        {!failed && <LinearProgress variant="determinate" value={percent} aria-label={progressLabel} aria-valuetext={estimateLabel} />}
      </Box>
      <Button size="small" color="inherit" sx={{ minWidth: 0, px: 0.5, textTransform: 'none' }} disabled={job?.status !== 'running' || cancelling}
        onClick={() => { if (job) void model.change({ id: job.id }); }}>{t('cancel')}</Button>
    </> : startPage !== null && <ToolbarButton icon={<DocumentScannerOutlinedIcon />} caption={toolbarLabels.scan}
      label={t(scanKeys.start)} data-testid="viewer-scan-start" onClick={() => void model.change({ startPage })} />}
    {dialogOpen && <ScanPagesDialog pageCount={pageCount} markers={model.getPageStatus()} pagesFailed={pagesFailed} pagesNotice={pagesNotice}
      onRefresh={model.refreshStatus} jobFailed={error}
      notice={notice ?? (active ? progressLabel : null)} failure={currentJob?.failure} onClose={panel.close}
      onSelectPage={selectScanPage} />}
    {activeDialogOpen && <ActiveScanPagesDialog id={activeDialogId} pages={activePages} modelPages={currentJob?.modelPages}
      onRefresh={model.refresh} failed={error} notice={notice ?? (active ? progressLabel : null)} onClose={() => setActiveDialogOpen(false)} />}
  </Box>;
});
