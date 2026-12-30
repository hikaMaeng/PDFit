import { useNonPassiveWheel } from '../useNonPassiveWheel.js';
import { currentDraft, wheelPage, type NumberDraft } from './numberInput.js';
import { FavoriteStep, useFavoritePages } from '../page-favorites/index.js';
import { favoriteStops } from './pageSliderScale.js';
import type { PageIndicators } from './pageIndicators.js';
import { PageSlider } from './PageSlider.js';
import { ViewerPanel } from '../../model/viewerPanel.js';
import { ViewerPanelSlot } from '../viewer-popup/ViewerPanelSlot.js';
import { memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePhoneViewer, ViewerToolbarTarget } from './ViewerDocumentHeader.js';
import { Box, Portal, Divider, IconButton, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import DesktopWindowsOutlinedIcon from '@mui/icons-material/DesktopWindowsOutlined';
import CloseIcon from '@mui/icons-material/Close';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import VisibilityOffOutlinedIcon from '@mui/icons-material/VisibilityOffOutlined';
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
import TocIcon from '@mui/icons-material/Toc';
import SearchIcon from '@mui/icons-material/Search';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import TextSnippetOutlinedIcon from '@mui/icons-material/TextSnippetOutlined';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import { DEFAULT_COLOR_ADJUSTMENTS, sameColorAdjustments, type PdfGpuColorAdjustments, type PdfGpuColorAdjustmentState } from '@pdfgpu/core';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { toolbarLabels as labels, VIEWER_DISPLAY_SETTINGS_BUTTON, VIEWER_SLIDER_INDICATORS_BUTTON } from './resource.js';
import { ToolbarPopover } from './ToolbarPopover.js';
import { ImageAdjustmentPopover, type ViewerDeskewControl } from './ImageAdjustmentPopover.js';
import { ButtonContent, buttonStyle, ToolbarButton } from './ToolbarButton.js';
export { ToolbarButton } from './ToolbarButton.js';
import { ScanControls, ScanPagesButton } from './ScanControls.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { COMMENT } from '../book-comments/resource.js';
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
  onDownload?: () => void;
  pageOcrAction?: ReactNode;
  scanBook?: OcrScanBook;
  indicators: PageIndicators;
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
  onSubmitZoom: (value: string) => void;
  onColorAdjustmentsChange: (adjustments: PdfGpuColorAdjustments) => void;
  onOpenOutline: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSubmitPage: (value: string, explicit?: boolean) => void;
  onNavigateToPage: (page: number) => void;
};

const toggleStyle = { ...buttonStyle, flex: 1, minHeight: 44, border: 0 };
const displayRowStyle = { display: 'flex', alignItems: 'center', gap: 0.5,
  '& .MuiIconButton-root': { flex: 1, minHeight: 44 },
  '& .MuiButtonBase-root > span': { flexDirection: 'column', gap: '2px', '& .MuiSvgIcon-root': { fontSize: 17 } } };
const groupStyle = { display: 'flex', alignItems: 'center', flexShrink: 0, gap: 0.25 };

export function ViewerToolbarFrame({ children, navigation }: { children: ReactNode; navigation?: ReactNode }) {
  const host = useContext(ViewerToolbarTarget);
  const phone = usePhoneViewer();
  const controls = <>
    <Box sx={{
      display: 'flex', alignItems: 'center', minWidth: 0, gap: 0.25,
      '& .MuiIconButton-root': { flexShrink: phone ? 0 : 1, minWidth: 0, minHeight: 0, height: phone ? 40 : 24, py: 0, px: phone ? 1 : { xs: '3px', md: 0.75 } },
      '& .MuiIconButton-root > svg': { fontSize: '0.625rem' },
      '& .MuiIconButton-root img': { width: '0.625rem', height: '0.625rem' },
      '& .MuiButton-root': { minHeight: 0, py: 0, fontSize: '0.625rem' },
      '& .MuiButtonBase-root:not(.MuiIconButton-root)': { minHeight: 0, height: 20 },
      '& > span': { display: 'flex', minWidth: 0 },
      '& > div:empty': { display: 'none' },
      ...(phone ? { flexWrap: 'wrap', justifyContent: 'flex-end' } : {
        height: 24, justifyContent: 'flex-end',
      }),
    }}>{children}</Box>
    {!phone && navigation}
  </>;
  return host ? <Portal container={() => host.current}>{controls}</Portal>
    : <Box role="toolbar" aria-label={labels.controls}>{controls}</Box>;
}

// see apps/pdfit/docs/usage.md#viewer-toolbar
export function ViewerDownloadButton({ onDownload }: { onDownload: () => void }) {
  const { t } = usePdfitI18n();
  return <ToolbarButton icon={<FileDownloadOutlinedIcon />} caption={labels.download} label={t('exportDocument')}
    data-testid="document-export-open" aria-haspopup="dialog" onClick={onDownload} />;
}

export function ViewerCommentsButton({ buttonId, panelId, open, onToggle }: {
  buttonId: string; panelId: string; open: boolean; onToggle: () => void;
}) {
  const { t } = usePdfitI18n();
  return <ToolbarButton id={buttonId} icon={<ChatBubbleOutlineIcon />} caption={labels.comments} label={t(COMMENT.BUTTON)}
    data-testid="viewer-comments-toggle" aria-haspopup="dialog" aria-expanded={open}
    aria-controls={open ? panelId : undefined} color={open ? 'primary' : 'default'} onClick={onToggle} />;
}

export function PageOcrToolbarButton({ onOpen, disabled }: { onOpen: () => void; disabled: boolean }) {
  const { t } = usePdfitI18n();
  return <ToolbarButton icon={<TextSnippetOutlinedIcon />} caption={labels.text} label={t('ocrPage')}
    data-testid="page-ocr-open" aria-haspopup="dialog" onClick={onOpen} disabled={disabled} />;
}

const ImageControls = memo(function ImageControls({ colorAdjustments: colors, onColorAdjustmentsChange: onChange,
  showBackgroundControl, deskew, pageCount }: Pick<Props,
  'colorAdjustments' | 'onColorAdjustmentsChange' | 'showBackgroundControl' | 'deskew' | 'pageCount'>) {
  const { t } = usePdfitI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const active = deskew?.enabled || !sameColorAdjustments(colors, DEFAULT_COLOR_ADJUSTMENTS);
  return <>
    <ToolbarButton icon={<TuneIcon />} caption={labels.image} label={t('imageAdjustments')} color={active ? 'primary' : 'default'} aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={(event) => setAnchor(event.currentTarget)} />
    <ImageAdjustmentPopover anchor={anchor} colors={colors} onChange={onChange} onClose={() => setAnchor(null)}
      showBackgroundControl={showBackgroundControl} deskew={deskew} pageCount={pageCount} />
  </>;
});

function BookIndexControl({ book, bookKey, pageCount, onSubmitPage, registerAssistantPanel }: {
  book: IndexBook & { pageRevision?: string | null }; bookKey: string; pageCount: number; onSubmitPage: Props['onSubmitPage']; registerAssistantPanel?: AssistantPanelRegistrar;
}) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const model = getBookIndexModel(book, book.pageRevision);
  const started = useRef<typeof model>();
  const show = useCallback(() => {
    if (!pageCount) return false;
    if (!open) {
      started.current = model;
      void model.load();
      setOpen(true);
    }
    return true;
  }, [model, open, pageCount]);
  useEffect(() => {
    if (open && pageCount && started.current !== model) {
      started.current = model;
      void model.load();
    }
  }, [open, pageCount, model]);
  useEffect(() => {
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
  }, [show, registerAssistantPanel, model, open]);
  const phone = usePhoneViewer();
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return <>
    <ToolbarButton icon={<FormatListBulletedIcon />} caption={labels.index} label={t(IndexRsc.VIEWER_INDEX_OPEN_BUTTON)}
      data-testid="viewer-index-open" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={!pageCount} color={open ? 'primary' : 'default'} onClick={(event) => {
        trigger.current = event.currentTarget;
        if (open) close(); else show();
      }} />
    {open && pageCount > 0 && <BookIndexPopup id={id} bookKey={bookKey} model={model}
      toolbar={trigger.current?.closest<HTMLElement>('[role="toolbar"]') ?? null}
      pageCount={pageCount} onPage={(page) => { onSubmitPage(String(page)); if (phone) close(); }} close={close} />}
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

// Only committed values leave the input field.
function useInputDraft(value: string) {
  const [draft, setDraft] = useState<NumberDraft | null>(null);
  const active = currentDraft(value, draft);
  if (active !== draft) setDraft(active);
  return {
    value: active?.text ?? value,
    editing: active !== null,
    change: (text: string) => setDraft({ base: value, text }),
    clear: () => setDraft(null),
  };
}

function ZoomField({ zoomInput, onSubmitZoom }: Pick<Props,
  'zoomInput' | 'onSubmitZoom'>) {
  const { t } = usePdfitI18n();
  const field = useInputDraft(zoomInput);
  return <TextField
    size="small" value={field.value}
    onChange={event => field.change(event.target.value.replace(/[^0-9.]/g, ''))}
    onKeyDown={event => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur(); }}
    onBlur={event => { if (field.editing) onSubmitZoom(event.target.value); field.clear(); }}
    inputProps={{ inputMode: 'decimal', style: { textAlign: 'center', width: 54, padding: '6px', fontSize: '0.95rem' }, 'aria-label': t('zoomPercentage') }}
  />;
}

const pageNumberStyle = { typography: 'caption', height: 16, lineHeight: '16px', fontVariantNumeric: 'tabular-nums' };

function PageField({ pageInput, pageInputDisabled, onSubmitPage, currentPage, pageCount, coverAloneSelected }: Pick<Props,
  'pageInputDisabled' | 'onSubmitPage' | 'currentPage' | 'pageCount' | 'coverAloneSelected'> & { pageInput: string }) {
  const { t } = usePdfitI18n();
  const field = useInputDraft(pageInput);
  const input = useRef<HTMLInputElement>(null);
  // Capture only while focused, before the reader can pan or turn another page.
  const listen = useNonPassiveWheel<HTMLElement>(event => {
    if (!input.current?.matches(':focus') || pageInputDisabled || event.defaultPrevented) return;
    const next = wheelPage(input.current.value, currentPage, pageCount, coverAloneSelected, event);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    field.clear();
    if (next !== currentPage) onSubmitPage(String(next), true);
  }, true);
  useEffect(() => () => listen(null), [listen]);
  return <TextField size="small" inputRef={input} value={field.value} disabled={pageInputDisabled}
    onFocus={event => listen(event.target.closest('main') ?? event.target)}
    onChange={event => field.change(event.target.value)}
    onKeyDown={event => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
      onSubmitPage(event.target.value, true);
      field.clear();
    }}
    onBlur={event => {
      listen(null);
      if (field.editing) onSubmitPage(event.target.value);
      field.clear();
    }}
    inputProps={{ 'aria-label': t('pageNumber') }}
    sx={{
      '& .MuiOutlinedInput-root': { borderRadius: 1 },
      '& .MuiOutlinedInput-input': { ...pageNumberStyle, width: '4ch', textAlign: 'center', p: '0 1px' },
    }}
  />;
}

const DisplayControls = memo(function DisplayControls(props: Pick<Props,
  'pageLayout' | 'onPageLayoutChange' | 'coverAloneSelected' | 'onToggleSpreadCover' | 'continuousScroll' |
  'onToggleContinuousScroll' | 'onFitWidth' | 'onFitHeight' | 'onZoomOut' | 'zoomOutDisabled' |
  'zoomInput' | 'onSubmitZoom' | 'onZoomIn' | 'zoomInDisabled'>) {
  const { t } = usePdfitI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const title = t(VIEWER_DISPLAY_SETTINGS_BUTTON);
  return <>
    <ToolbarButton icon={<DesktopWindowsOutlinedIcon />} caption={labels.display} label={title}
      data-testid="viewer-display-open" aria-haspopup="dialog" aria-expanded={anchor !== null}
      color={anchor ? 'primary' : 'default'} onClick={event => setAnchor(event.currentTarget)} />
    <ToolbarPopover anchor={anchor} title={title} onClose={close} action={
      <IconButton size="small" aria-label={t('close')} onClick={close}><CloseIcon fontSize="small" /></IconButton>
    }>
      <Box sx={displayRowStyle}>
        <ToggleButtonGroup size="small" sx={{ flex: 2 }} value={props.pageLayout} exclusive onChange={(_, next: PageLayout | null) => { if (next) props.onPageLayoutChange(next); }}>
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
      <Divider />
      <Box sx={displayRowStyle}>
        <ToolbarButton icon={<FitScreenIcon />} caption={labels.fitWidth} label={t('fitWidth')} onClick={props.onFitWidth} />
        <ToolbarButton icon={<HeightIcon />} caption={labels.fitHeight} label={t('fitHeight')} onClick={props.onFitHeight} />
      </Box>
      <Divider />
      <Box sx={displayRowStyle}>
        <ToolbarButton icon={<ZoomOutIcon />} caption={labels.zoomOut} label={t('zoomOut')} onClick={props.onZoomOut} disabled={props.zoomOutDisabled} />
        <Box sx={groupStyle}>
          <ZoomField zoomInput={props.zoomInput} onSubmitZoom={props.onSubmitZoom} />
          <Typography variant="caption" color="text.secondary">%</Typography>
        </Box>
        <ToolbarButton icon={<ZoomInIcon />} caption={labels.zoomIn} label={t('zoomIn')} onClick={props.onZoomIn} disabled={props.zoomInDisabled} />
      </Box>
    </ToolbarPopover>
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
    sx={{ width: 15, height: 24, p: 0, borderRadius: 1 }}>
    {back ? <NavigateBeforeIcon fontSize="small" /> : <NavigateNextIcon fontSize="small" />}
  </IconButton>;
  return <Tooltip title={label + (back ? ' (←/PageUp)' : ' (→/PageDown)')} describeChild arrow>
    {disabled ? <span style={{ display: 'flex' }}>{button}</span> : button}
  </Tooltip>;
});

const PageNavigation = memo(function PageNavigation(props: Pick<Props,
  'indicators' | 'onPrevious' | 'previousDisabled' | 'pageInput' | 'pageInputDisabled' | 'onSubmitPage' |
  'currentPage' | 'coverAloneSelected' | 'onNavigateToPage' | 'pageCount' | 'onNext' | 'nextDisabled'>) {
  const { t } = usePdfitI18n();
  const { visibility } = props.indicators;
  useSyncExternalStore(visibility.subscribe, visibility.getVersion, visibility.getVersion);
  const showIndicators = visibility.visible;
  const label = t(VIEWER_SLIDER_INDICATORS_BUTTON);
  const favorites = useFavoritePages();
  const { previous, next, marks } = favoriteStops(favorites?.pages ?? [], props.currentPage, props.pageCount, props.coverAloneSelected, favorites?.colors);
  return <Box data-testid="viewer-page-navigation" sx={{ ...groupStyle, gap: 0, gridColumn: '1 / -1', minWidth: 0, height: 24 }}>
    <Tooltip title={visibility.failed ? t('paletteSaveFailedCaption') : label} arrow>
      <IconButton size="small" aria-label={label} aria-pressed={showIndicators}
        onClick={visibility.toggle}
        sx={{ width: 24, height: 24, p: 0, borderRadius: 1, zIndex: 3, color: visibility.failed ? 'error.main' : showIndicators ? 'text.primary' : 'text.secondary' }}>
        {showIndicators ? <VisibilityOutlinedIcon sx={{ fontSize: 16 }} /> : <VisibilityOffOutlinedIcon sx={{ fontSize: 16 }} />}
      </IconButton>
    </Tooltip>
    <PageSlider indicators={showIndicators ? props.indicators : undefined} marks={marks} currentPage={props.currentPage} pageCount={props.pageCount} coverAlone={props.coverAloneSelected}
      disabled={props.pageInputDisabled} navigate={props.onNavigateToPage} />
    {favorites && <FavoriteStep back target={previous} navigate={props.onNavigateToPage} />}
    <PageStepButton direction="previous" onClick={props.onPrevious} disabled={!props.pageCount || props.previousDisabled} />
    <Box data-testid="viewer-page-indicator" sx={groupStyle}>
      <PageField pageInput={props.pageInput ?? String(props.currentPage)} pageInputDisabled={props.pageInputDisabled}
        currentPage={props.currentPage} pageCount={props.pageCount} coverAloneSelected={props.coverAloneSelected}
        onSubmitPage={props.onSubmitPage} />
      <Typography variant="caption" color="text.secondary" sx={{ ...pageNumberStyle, whiteSpace: 'nowrap' }}>/ {props.pageCount || '–'}</Typography>
    </Box>
    <PageStepButton direction="next" onClick={props.onNext} disabled={props.nextDisabled} />
    {favorites && <FavoriteStep target={next} navigate={props.onNavigateToPage} />}
  </Box>;
});

export function ViewerToolbar(props: Props) {
  const scanBook = props.pageCount > 0 ? props.scanBook : undefined;
  const scanKey = scanBook && JSON.stringify([scanBook.folder, scanBook.filename, scanBook.revision]);
  const pagesPanel = useMemo(() => new ViewerPanel(), [scanKey]);
  return <ViewerToolbarFrame navigation={
    <PageNavigation indicators={props.indicators} onPrevious={props.onPrevious} previousDisabled={props.previousDisabled} pageInput={props.pageInput}
      currentPage={props.currentPage} coverAloneSelected={props.coverAloneSelected} onNavigateToPage={props.onNavigateToPage}
      pageInputDisabled={props.pageInputDisabled}
      onSubmitPage={props.onSubmitPage} pageCount={props.pageCount} onNext={props.onNext}
      nextDisabled={props.nextDisabled} />
  }>
    <DisplayControls pageLayout={props.pageLayout} onPageLayoutChange={props.onPageLayoutChange}
      coverAloneSelected={props.coverAloneSelected} onToggleSpreadCover={props.onToggleSpreadCover}
      continuousScroll={props.continuousScroll} onToggleContinuousScroll={props.onToggleContinuousScroll}
      onFitWidth={props.onFitWidth} onFitHeight={props.onFitHeight}
      onZoomOut={props.onZoomOut} zoomOutDisabled={props.zoomOutDisabled} zoomInput={props.zoomInput}
      onSubmitZoom={props.onSubmitZoom} onZoomIn={props.onZoomIn}
      zoomInDisabled={props.zoomInDisabled} />
    <ImageControls colorAdjustments={props.colorAdjustments} onColorAdjustmentsChange={props.onColorAdjustmentsChange}
      showBackgroundControl={props.showBackgroundControl} deskew={props.deskew} pageCount={props.pageCount} />
    {props.documentActions}
    {props.pageOcrAction}
    {scanBook && <ScanControls key={scanKey} panel={pagesPanel}
      {...scanBook} pageCount={props.pageCount} onNavigateToPage={props.onNavigateToPage} registerAssistantPanel={props.registerAssistantPanel} />}
    <BookControls pageCount={props.pageCount} scanBook={props.scanBook} outlineId={props.outlineId}
      onOpenOutline={props.onOpenOutline} outlineDisabled={props.outlineDisabled} registerAssistantPanel={props.registerAssistantPanel}
      onNavigateToPage={props.onNavigateToPage} outlinePanel={props.outlinePanel} outlineOpen={props.outlineOpen}
      onSubmitPage={props.onSubmitPage} />
    {scanBook && <ScanPagesButton {...scanBook} panel={pagesPanel} />}
    {props.onDownload && <ViewerDownloadButton onDownload={props.onDownload} />}
  </ViewerToolbarFrame>;
}
