import { currentDraft, type NumberDraft } from './numberInput.js';
import { PageSlider } from './PageSlider.js';
import type { ViewerPanel } from '../../model/viewerPanel.js';
import { ViewerPanelSlot } from '../viewer-popup/ViewerPanelSlot.js';
import { memo, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, ButtonBase, IconButton, Popover, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography, type IconButtonProps } from '@mui/material';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import ViewStreamIcon from '@mui/icons-material/ViewStream';
import CropPortraitIcon from '@mui/icons-material/CropPortrait';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import AutoStoriesIcon from '@mui/icons-material/AutoStories';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import HeightIcon from '@mui/icons-material/Height';
import TuneIcon from '@mui/icons-material/Tune';
import PaletteOutlinedIcon from '@mui/icons-material/PaletteOutlined';
import CheckIcon from '@mui/icons-material/Check';
import StraightenIcon from '@mui/icons-material/Straighten';
import TocIcon from '@mui/icons-material/Toc';
import SearchIcon from '@mui/icons-material/Search';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import TextSnippetOutlinedIcon from '@mui/icons-material/TextSnippetOutlined';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import { DEFAULT_COLOR_ADJUSTMENTS, sameColorAdjustments, type PdfGpuColorAdjustments, type PdfGpuColorAdjustmentState } from '@pdfgpu/core';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { backgroundKeys, deskewKeys, toolbarLabels as labels } from './resource.js';
import { viewerBackgroundPalette, viewerBackgroundPreference } from '../../model/viewerBackgroundPreference.js';
import { ImageAdjustmentPopover } from './ImageAdjustmentPopover.js';
import { ScanControls } from './ScanControls.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { COMMENT } from '../book-comments/resource.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerIndexBookContext } from '../book-index/context.js';
import type { AssistantPanelRegistrar } from '../../assistantHost.js';
import type { SearchTab } from '../book-search/resource.js';
import type { SearchHit } from '../book-search/BookSearchResults.js';
import { searchApi } from '../../api/search.js';
import { BookIndexPopup } from '../book-index/BookIndexPopup.js';
import { RSC as IndexRsc } from '../book-index/resource.js';
import { getBookIndexModel } from '../../model/book-index/model.js';
import type { IndexBook } from '../../../common/protocol/book-index/index.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';
import { ViewerBookSearchContext } from '../book-search/context.js';
import BookSearchDialog from '../book-search/BookSearchDialog.js';
import { BOOK_SEARCH } from '../book-search/resource.js';

type PageLayout = 'single' | 'double';
export type RenderViewerDocumentActions = (page?: number, pageCount?: number) => ReactNode;
type ViewerDeskewControl = { enabled: boolean; disabled?: boolean; onToggle: () => void };

type Props = {
  pageLayout: PageLayout;
  coverAloneSelected?: boolean;
  continuousScroll: boolean;
  zoomInput: string;
  zoomOutDisabled?: boolean;
  zoomInDisabled?: boolean;
  colorAdjustments: PdfGpuColorAdjustmentState;
  showBackgroundControl?: boolean;
  deskew?: ViewerDeskewControl;
  documentActions?: ReactNode;
  gestureControl?: ReactNode;
  pageOcrAction?: ReactNode;
  scanBook?: OcrScanBook;
  registerAssistantPanel?: AssistantPanelRegistrar;
  outlineOpen?: boolean;
  outlinePanel?: ViewerPanel;
  outlineDisabled: boolean;
  outlineId: string;
  currentPage: number;
  pageInput?: string;
  pageInputDisabled?: boolean;
  pageCount: number;
  previousDisabled: boolean;
  nextDisabled: boolean;
  onPageLayoutChange: (mode: PageLayout) => void;
  onToggleSpreadCover: () => void;
  onToggleContinuousScroll: () => void;
  onFitWidth: () => void;
  onFitHeight: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onZoomInputChange?: (value: string) => void;
  onSubmitZoom: (value: string) => void;
  onColorAdjustmentsChange: (adjustments: PdfGpuColorAdjustments) => void;
  onOpenOutline: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onPageInputChange?: (value: string) => void;
  onSubmitPage: (value: string, explicit?: boolean) => void;
  onNavigateToPage: (page: number) => void;
};

const buttonStyle = { minWidth: 36, minHeight: 36, px: 0.75, py: 0.25, borderRadius: 1 };
const toggleStyle = { ...buttonStyle, border: 0 };
const groupStyle = { display: 'flex', alignItems: 'center', flexShrink: 0, gap: 0.25 };
const dividedGroupStyle = { ...groupStyle, borderInlineStart: '1px solid', borderColor: 'divider', paddingInlineStart: 0.5 };

function ButtonContent({ icon, caption }: { icon: ReactNode; caption: string }) {
  return <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px', '& .MuiSvgIcon-root': { fontSize: 17 } }}>
    {icon}
    <Box component="span" lang="en" translate="no" aria-hidden="true" sx={{ fontSize: '0.625rem', lineHeight: 1, fontWeight: 500, textTransform: 'none', whiteSpace: 'nowrap' }}>{caption}</Box>
  </Box>;
}

export function ToolbarButton({ icon, caption, label, tooltip = label, ...props }: IconButtonProps & { icon: ReactNode; caption: string; label: string; tooltip?: string; 'data-testid'?: string }) {
  const button = <IconButton size="small" aria-label={label} sx={buttonStyle} {...props}><ButtonContent icon={icon} caption={caption} /></IconButton>;
  return <Tooltip title={tooltip} describeChild arrow>{props.disabled ? <span>{button}</span> : button}</Tooltip>;
}

export function ViewerToolbarFrame({ children }: { children: ReactNode }) {
  return <Box role="toolbar" aria-label={labels.controls} sx={{
    display: 'flex', flexWrap: 'wrap', alignItems: 'stretch', columnGap: 0.75,
    px: { xs: 1, sm: 2 }, pt: 0.25, flexShrink: 0,
    bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : 'background.paper',
    borderBottom: '1px solid', borderColor: 'divider', position: 'relative', zIndex: 10,
  }}>{children}</Box>;
}

// see apps/pdfit/docs/usage.md#viewer-toolbar
export function ViewerDocumentActions({ onDownload, comments }: {
  onDownload: () => void;
  comments?: { buttonId: string; panelId: string; open: boolean; onToggle: () => void };
}) {
  const { t } = usePdfitI18n();
  return <>
    <ToolbarButton icon={<FileDownloadOutlinedIcon />} caption={labels.download} label={t('exportDocument')} data-testid="document-export-open" aria-haspopup="dialog" onClick={onDownload} />
    {comments && <ToolbarButton id={comments.buttonId} icon={<ChatBubbleOutlineIcon />} caption={labels.comments} label={t(COMMENT.BUTTON)}
      data-testid="viewer-comments-toggle" aria-haspopup="dialog" aria-expanded={comments.open}
      aria-controls={comments.open ? comments.panelId : undefined} color={comments.open ? 'primary' : 'default'} onClick={comments.onToggle} />}
  </>;
}

export function PageOcrToolbarButton({ onOpen, disabled }: { onOpen: () => void; disabled: boolean }) {
  const { t } = usePdfitI18n();
  return <ToolbarButton icon={<TextSnippetOutlinedIcon />} caption={labels.ocr} label={t('ocrPage')}
    data-testid="page-ocr-open" aria-haspopup="dialog" onClick={onOpen} disabled={disabled} />;
}

function ImageAdjustmentControl({ colors, onChange }: { colors: PdfGpuColorAdjustmentState; onChange: Props['onColorAdjustmentsChange'] }) {
  const { t } = usePdfitI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const active = !sameColorAdjustments(colors, DEFAULT_COLOR_ADJUSTMENTS);
  return <>
    <ToolbarButton icon={<TuneIcon />} caption={labels.image} label={t('imageAdjustments')} color={active ? 'primary' : 'default'} aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={(event) => setAnchor(event.currentTarget)} />
    <ImageAdjustmentPopover anchor={anchor} colors={colors} onChange={onChange} onClose={() => setAnchor(null)} />
  </>;
}

function ViewerBackgroundControl() {
  const { t } = usePdfitI18n();
  const { subscribe, getColor } = viewerBackgroundPreference;
  const selected = useSyncExternalStore(subscribe, getColor, getColor);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { paperRef, titleBarProps } = useViewerPopupOffset(anchor !== null);
  const label = t(backgroundKeys.button);
  const dialogId = useId();
  const titleId = useId();
  return <>
    <ToolbarButton icon={<PaletteOutlinedIcon />} caption={labels.background} label={label} aria-haspopup="dialog"
      aria-expanded={anchor !== null} aria-controls={anchor ? dialogId : undefined} onClick={(event) => setAnchor(event.currentTarget)} />
    <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} marginThreshold={12}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      slotProps={{ paper: { ref: paperRef, id: dialogId, role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, sx: { mt: 0.5, p: 1.5 } } }}>
      <Typography id={titleId} component="h2" variant="subtitle2" {...titleBarProps}
        sx={{ ...viewerPopupTitleBarSx, mx: -1.5, mt: -1.5, px: 1.5, pt: 1.5, pb: 1 }}>{label}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 0.5 }}>
        {viewerBackgroundPalette.map(([name, color]) => {
          const colorLabel = t(backgroundKeys.colors[name]);
          return <Tooltip key={name} title={colorLabel} arrow>
            <ButtonBase aria-label={colorLabel} aria-pressed={selected === color} onClick={() => {
              viewerBackgroundPreference.select(color);
              setAnchor(null);
            }} sx={{
              width: 40, height: 40, border: '1px solid', borderColor: 'divider', borderRadius: 1,
              backgroundColor: color, color: (theme) => theme.palette.getContrastText(color),
              '&.Mui-focusVisible, &:hover': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
            }}>
              {selected === color && <CheckIcon fontSize="small" />}
            </ButtonBase>
          </Tooltip>;
        })}
      </Box>
    </Popover>
  </>;
}

function BookIndexControl({ book, bookKey, pageCount, onSubmitPage, registerAssistantPanel }: {
  book: IndexBook & { pageRevision?: string | null }; bookKey: string; pageCount: number; onSubmitPage: Props['onSubmitPage']; registerAssistantPanel?: AssistantPanelRegistrar;
}) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const model = getBookIndexModel(book, book.pageRevision);
  useEffect(() => {
    const show = () => { if (!pageCount) return false; setOpen(true); return true; };
    const state = () => ({ open, mode: model.mode, pending: model.pending, error: model.error, entries: model.savedIndex.entries.length });
    const unregisterAssistant = registerAssistantPanel?.('index', {
      open: show, state,
      close: () => {
        if (model.pending === 'save') throw new Error('The index is being saved.');
        if (model.mode !== 'view') model.cancel();
        setOpen(false); trigger.current?.focus({ preventScroll: true });
        return { ...state(), open: false };
      },
      refresh: async () => { if (model.mode !== 'view') throw new Error('The index is being edited.'); await model.load(); return state(); },
    });
    return () => { unregisterAssistant?.(); };
  }, [pageCount, registerAssistantPanel, model, open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return <>
    <ToolbarButton icon={<FormatListBulletedIcon />} caption={labels.index} label={t(IndexRsc.VIEWER_INDEX_OPEN_BUTTON)}
      data-testid="viewer-index-open" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={!pageCount} color={open ? 'primary' : 'default'} onClick={(event) => {
        trigger.current = event.currentTarget;
        if (open) close(); else setOpen(true);
      }} />
    {open && pageCount > 0 && <BookIndexPopup id={id} bookKey={bookKey} model={model}
      toolbar={trigger.current?.closest<HTMLElement>('[role="toolbar"]') ?? null}
      pageCount={pageCount} onPage={(page) => onSubmitPage(String(page))} close={close} />}
  </>;
}

function BookSearchControl({ search, pageCount, navigate, openOutline, registerAssistantPanel }: {
  search: NonNullable<React.ContextType<typeof ViewerBookSearchContext>>;
  pageCount: number;
  navigate: (page: number) => void;
  openOutline: () => void;
  registerAssistantPanel?: AssistantPanelRegistrar;
}) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState<{ version: number; query?: string; scope?: SearchTab; hit?: SearchHit }>({ version: 0 });
  const id = useId();
  const childControl = useRef<{ state(): Record<string, unknown>; refresh(): unknown } | null>(null);
  const registerChild = useCallback((control: { state(): Record<string, unknown>; refresh(): unknown }) => {
    childControl.current = control;
    return () => { if (childControl.current === control) childControl.current = null; };
  }, []);
  useEffect(() => {
    const show = async (args: Record<string, unknown>) => {
    if (!pageCount) return false;
    const query = args.query as string | undefined;
    const scope = args.scope as SearchTab | undefined ?? 'outline';
    let hit: SearchHit | undefined;
    if (args.resultId && query) {
      const signal = AbortSignal.timeout(10_000);
      if (scope === 'semantic') hit = (await searchApi.bookSemantic(search.book, query, signal)).hits.find(row => row.id === args.resultId);
      else {
        const row = (await searchApi.bookContent(search.book, scope, query, signal)).hits.find(row => row.id === args.resultId);
        if (row) hit = { ...row, scope };
      }
      if (!hit || hit.page !== null && (hit.page < 1 || hit.page > pageCount)) return false;
    }
    setSeed(previous => ({ version: previous.version + 1, query, scope, hit }));
    setOpen(true);
      return true;
    };
    const unregisterAssistant = registerAssistantPanel?.('search', {
      open: show, state: () => ({ open, ...childControl.current?.state() }),
      close: () => { setOpen(false); return { open: false }; },
      refresh: () => { if (!childControl.current) throw new Error('Search panel is not open.'); return childControl.current.refresh(); },
    });
    return () => { unregisterAssistant?.(); };
  }, [pageCount, search.book, registerAssistantPanel, open]);
  return <>
    <ToolbarButton icon={<SearchIcon />} caption={labels.search} label={t(BOOK_SEARCH.title)}
      data-testid="viewer-search-open" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={!pageCount} onClick={() => { setSeed(previous => ({ version: previous.version + 1 })); setOpen(true); }} />
    {open && <BookSearchDialog key={seed.version} id={id} {...search} initialQuery={seed.query} initialScope={seed.scope} initialHit={seed.hit} pageCount={pageCount} close={() => setOpen(false)}
      navigate={navigate} openOutline={openOutline} registerAssistantControl={registerChild} />}
  </>;
}

// The older reader controls its input values. The GPU reader only provides
// committed values, keeping keystrokes and unsubmitted edits local to each field.
function useInputDraft(value: string, controlled?: (text: string) => void) {
  const [draft, setDraft] = useState<NumberDraft | null>(null);
  const active = currentDraft(value, draft);
  if (active !== draft) setDraft(active);
  return {
    value: active?.text ?? value,
    editing: !!controlled || active !== null,
    change: controlled ?? ((text: string) => setDraft({ base: value, text })),
    clear: () => setDraft(null),
  };
}

function ZoomField({ zoomInput, onZoomInputChange, onSubmitZoom }: Pick<Props,
  'zoomInput' | 'onZoomInputChange' | 'onSubmitZoom'>) {
  const { t } = usePdfitI18n();
  const field = useInputDraft(zoomInput, onZoomInputChange);
  return <TextField
    size="small" value={field.value}
    onChange={event => field.change(event.target.value.replace(/[^0-9.]/g, ''))}
    onKeyDown={event => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur(); }}
    onBlur={event => { if (field.editing) onSubmitZoom(event.target.value); field.clear(); }}
    inputProps={{ inputMode: 'decimal', style: { textAlign: 'center', width: 34, padding: '2px', fontSize: '0.8rem' }, 'aria-label': t('zoomPercentage') }}
  />;
}

function PageField({ pageInput, pageInputDisabled, onPageInputChange, onSubmitPage }: Pick<Props,
  'pageInputDisabled' | 'onPageInputChange' | 'onSubmitPage'> & { pageInput: string }) {
  const { t } = usePdfitI18n();
  const field = useInputDraft(pageInput, onPageInputChange);
  return <TextField size="small" value={field.value} disabled={pageInputDisabled}
    onChange={event => field.change(event.target.value)}
    onKeyDown={event => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
      onSubmitPage(event.target.value, true);
      field.clear();
    }}
    onBlur={event => { if (field.editing) onSubmitPage(event.target.value); field.clear(); }}
    inputProps={{ style: { textAlign: 'center', width: 40, padding: '2px 4px', fontSize: '0.8rem' }, 'aria-label': t('pageNumber') }}
    sx={{ '& .MuiOutlinedInput-root': { borderRadius: 1 } }}
  />;
}

const LayoutControls = memo(function LayoutControls(props: Pick<Props,
  'pageLayout' | 'onPageLayoutChange' | 'coverAloneSelected' | 'onToggleSpreadCover' | 'continuousScroll' |
  'onToggleContinuousScroll' | 'onFitWidth' | 'onFitHeight'>) {
  const { t } = usePdfitI18n();
  return <>
    <Box sx={groupStyle}>
      <ToggleButtonGroup size="small" value={props.pageLayout} exclusive onChange={(_, next: PageLayout | null) => { if (next) props.onPageLayoutChange(next); }}>
        <Tooltip title={t('singlePage')} describeChild arrow>
          <ToggleButton value="single" aria-label={t('singlePage')} sx={toggleStyle}><ButtonContent icon={<CropPortraitIcon />} caption={labels.single} /></ToggleButton>
        </Tooltip>
        <Tooltip title={t('doublePage')} describeChild arrow>
          <ToggleButton value="double" aria-label={t('doublePage')} sx={toggleStyle}><ButtonContent icon={<MenuBookIcon />} caption={labels.double} /></ToggleButton>
        </Tooltip>
      </ToggleButtonGroup>
      {props.coverAloneSelected !== undefined && <Tooltip title={t('coverAlone')} describeChild arrow>
        <ToggleButton value="cover-alone" selected={props.coverAloneSelected} aria-label={t('coverAlone')} data-testid="spread-cover-alone" onClick={props.onToggleSpreadCover} sx={toggleStyle}><ButtonContent icon={<AutoStoriesIcon />} caption={labels.cover} /></ToggleButton>
      </Tooltip>}
      <Tooltip title={t('continuousScroll')} describeChild arrow>
        <ToggleButton value="continuous" selected={props.continuousScroll} aria-label={t('continuousScroll')} onClick={props.onToggleContinuousScroll} sx={toggleStyle}><ButtonContent icon={<ViewStreamIcon />} caption={labels.scroll} /></ToggleButton>
      </Tooltip>
    </Box>
    <Box sx={dividedGroupStyle}>
      <ToolbarButton icon={<FitScreenIcon />} caption={labels.fitWidth} label={t('fitWidth')} onClick={props.onFitWidth} />
      <ToolbarButton icon={<HeightIcon />} caption={labels.fitHeight} label={t('fitHeight')} onClick={props.onFitHeight} />
    </Box>
  </>;
});

const ZoomControls = memo(function ZoomControls(props: Pick<Props,
  'onZoomOut' | 'zoomOutDisabled' | 'zoomInput' | 'onZoomInputChange' | 'onSubmitZoom' | 'onZoomIn' |
  'zoomInDisabled'>) {
  const { t } = usePdfitI18n();
  return <>
    <Box sx={dividedGroupStyle}>
      <ToolbarButton icon={<ZoomOutIcon />} caption={labels.zoomOut} label={t('zoomOut')} onClick={props.onZoomOut} disabled={props.zoomOutDisabled} />
      <Box sx={groupStyle}>
        <ZoomField zoomInput={props.zoomInput} onZoomInputChange={props.onZoomInputChange} onSubmitZoom={props.onSubmitZoom} />
        <Typography variant="caption" color="text.secondary">%</Typography>
      </Box>
      <ToolbarButton icon={<ZoomInIcon />} caption={labels.zoomIn} label={t('zoomIn')} onClick={props.onZoomIn} disabled={props.zoomInDisabled} />
    </Box>
  </>;
});

const ImageControls = memo(function ImageControls(props: Pick<Props,
  'colorAdjustments' | 'onColorAdjustmentsChange' | 'showBackgroundControl' | 'deskew' | 'pageCount'>) {
  const { t } = usePdfitI18n();
  return <>
    <ImageAdjustmentControl colors={props.colorAdjustments} onChange={props.onColorAdjustmentsChange} />
    {props.showBackgroundControl && <ViewerBackgroundControl />}
    {props.deskew && <ToolbarButton icon={<StraightenIcon />} caption={labels.deskew} label={t(deskewKeys.toggle)}
      aria-pressed={props.deskew.enabled} disabled={props.pageCount === 0 || props.deskew.disabled}
      color={props.deskew.enabled ? 'primary' : 'default'} onClick={props.deskew.onToggle}
      sx={{ ...buttonStyle, '&[aria-pressed="true"]': { bgcolor: 'action.selected' } }} />}
  </>;
});

const BookControls = memo(function BookControls(props: Pick<Props,
  'pageCount' | 'scanBook' | 'outlineId' | 'onOpenOutline' | 'outlineDisabled' | 'onNavigateToPage' |
  'outlinePanel' | 'outlineOpen' | 'onSubmitPage' | 'registerAssistantPanel'>) {
  const { t } = usePdfitI18n();
  const indexBook = useContext(ViewerIndexBookContext);
  const search = useContext(ViewerBookSearchContext);
  const indexKey = indexBook && JSON.stringify([indexBook.folder, indexBook.filename, indexBook.driveFileId, indexBook.pageRevision]);
  const scanBook = props.pageCount > 0 ? props.scanBook : undefined;
  const outlineButton = (open: boolean) => (
      <ToolbarButton icon={<TocIcon />} caption={labels.contents} label={t('tableOfContents')}
        id={`${props.outlineId}-trigger`} data-testid="viewer-outline-open" aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? props.outlineId : undefined}
        onClick={props.onOpenOutline} disabled={props.outlineDisabled} color={open ? 'primary' : 'default'} />
  );
  return <>
    {search && <BookSearchControl key={JSON.stringify([viewerPopupBookKey(search.book), scanBook?.revision])} search={search} pageCount={props.pageCount} registerAssistantPanel={props.registerAssistantPanel}
      navigate={props.onNavigateToPage} openOutline={props.onOpenOutline} />}
    {props.outlinePanel
      ? <ViewerPanelSlot panel={props.outlinePanel}>{outlineButton}</ViewerPanelSlot>
      : outlineButton(!!props.outlineOpen)}
    {indexBook && indexKey && <BookIndexControl key={indexKey} book={indexBook} bookKey={viewerPopupBookKey(indexBook)} registerAssistantPanel={props.registerAssistantPanel}
      pageCount={props.pageCount} onSubmitPage={props.onSubmitPage} />}
  </>;
});

const PageStepButton = memo(function PageStepButton({ direction, disabled, onClick }: {
  direction: 'previous' | 'next'; disabled: boolean; onClick: () => void;
}) {
  const { t } = usePdfitI18n();
  const back = direction === 'previous';
  const label = back ? t('previousPage') : t('nextPage');
  const button = <IconButton size="small" aria-label={label} onClick={onClick} disabled={disabled}
    sx={{ width: 32, height: 24, p: 0, borderRadius: 1 }}>
    {back ? <NavigateBeforeIcon fontSize="small" /> : <NavigateNextIcon fontSize="small" />}
  </IconButton>;
  return <Tooltip title={label + (back ? ' (←/PageUp)' : ' (→/PageDown)')} describeChild arrow>
    {disabled ? <span style={{ display: 'flex' }}>{button}</span> : button}
  </Tooltip>;
});

const PageNavigation = memo(function PageNavigation(props: Pick<Props,
  'onPrevious' | 'previousDisabled' | 'pageInput' | 'pageInputDisabled' | 'onPageInputChange' | 'onSubmitPage' |
  'currentPage' | 'coverAloneSelected' | 'onNavigateToPage' | 'pageCount' | 'onNext' | 'nextDisabled'>) {
  return <Box data-testid="viewer-page-navigation" sx={{ ...groupStyle, flexBasis: '100%', minWidth: 0, height: 24 }}>
    <PageSlider currentPage={props.currentPage} pageCount={props.pageCount} coverAlone={props.coverAloneSelected}
      disabled={props.pageInputDisabled} navigate={props.onNavigateToPage} />
    <PageStepButton direction="previous" onClick={props.onPrevious} disabled={props.previousDisabled} />
    <Box data-testid="viewer-page-indicator" sx={{ ...groupStyle, gap: 0.5 }}>
      <PageField pageInput={props.pageInput ?? String(props.currentPage)} pageInputDisabled={props.pageInputDisabled}
        onPageInputChange={props.onPageInputChange} onSubmitPage={props.onSubmitPage} />
      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>/ {props.pageCount}</Typography>
    </Box>
    <PageStepButton direction="next" onClick={props.onNext} disabled={props.nextDisabled} />
  </Box>;
});

export function ViewerToolbar(props: Props) {
  const scanBook = props.pageCount > 0 ? props.scanBook : undefined;
  return <ViewerToolbarFrame>
    <LayoutControls pageLayout={props.pageLayout} onPageLayoutChange={props.onPageLayoutChange}
      coverAloneSelected={props.coverAloneSelected} onToggleSpreadCover={props.onToggleSpreadCover}
      continuousScroll={props.continuousScroll} onToggleContinuousScroll={props.onToggleContinuousScroll}
      onFitWidth={props.onFitWidth} onFitHeight={props.onFitHeight} />
    <ZoomControls onZoomOut={props.onZoomOut} zoomOutDisabled={props.zoomOutDisabled} zoomInput={props.zoomInput}
      onZoomInputChange={props.onZoomInputChange} onSubmitZoom={props.onSubmitZoom} onZoomIn={props.onZoomIn}
      zoomInDisabled={props.zoomInDisabled} />
    <Box sx={{ ...dividedGroupStyle, maxWidth: '100%', flexWrap: 'wrap' }}>
      <ImageControls colorAdjustments={props.colorAdjustments} onColorAdjustmentsChange={props.onColorAdjustmentsChange}
        showBackgroundControl={props.showBackgroundControl} deskew={props.deskew} pageCount={props.pageCount} />
      {props.documentActions}
    </Box>
    {(props.pageOcrAction || scanBook) && <Box sx={{ ...dividedGroupStyle, borderColor: 'action.disabled' }}>
      {props.pageOcrAction}
      {scanBook && <ScanControls key={JSON.stringify([scanBook.folder, scanBook.filename, scanBook.revision])}
        {...scanBook} pageCount={props.pageCount} onNavigateToPage={props.onNavigateToPage} registerAssistantPanel={props.registerAssistantPanel} />}
    </Box>}
    <Box sx={{ ...groupStyle, flexShrink: 1, minWidth: 0, flexWrap: 'wrap', justifyContent: 'flex-end', marginInlineStart: 'auto' }}>
      <BookControls pageCount={props.pageCount} scanBook={props.scanBook} outlineId={props.outlineId}
        onOpenOutline={props.onOpenOutline} outlineDisabled={props.outlineDisabled} registerAssistantPanel={props.registerAssistantPanel}
        onNavigateToPage={props.onNavigateToPage} outlinePanel={props.outlinePanel} outlineOpen={props.outlineOpen}
        onSubmitPage={props.onSubmitPage} />
      {props.gestureControl}
    </Box>
    <PageNavigation onPrevious={props.onPrevious} previousDisabled={props.previousDisabled} pageInput={props.pageInput}
      currentPage={props.currentPage} coverAloneSelected={props.coverAloneSelected} onNavigateToPage={props.onNavigateToPage}
      pageInputDisabled={props.pageInputDisabled} onPageInputChange={props.onPageInputChange}
      onSubmitPage={props.onSubmitPage} pageCount={props.pageCount} onNext={props.onNext}
      nextDisabled={props.nextDisabled} />
  </ViewerToolbarFrame>;
}
