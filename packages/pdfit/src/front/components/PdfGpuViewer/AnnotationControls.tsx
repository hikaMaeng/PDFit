import { PopupPopover } from '../viewer-popup/Popup.js';
import type { ViewerToolModel } from '../../viewer/toolModel.js';
import { memo, useEffect, useSyncExternalStore, useId, useRef, useState, type MouseEvent } from 'react';
import {
  Box,
  Button,
  Divider,
  FormControlLabel,
  IconButton,
  Popper,
  Slider,
  Switch,
  ToggleButton,
  Typography,
} from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import BorderColorIcon from '@mui/icons-material/BorderColor';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import CloudDoneOutlinedIcon from '@mui/icons-material/CloudDoneOutlined';
import CropSquareIcon from '@mui/icons-material/CropSquare';
import DrawIcon from '@mui/icons-material/Draw';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import HorizontalRuleIcon from '@mui/icons-material/HorizontalRule';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import RedoIcon from '@mui/icons-material/Redo';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import SyncIcon from '@mui/icons-material/Sync';
import StickyNote2OutlinedIcon from '@mui/icons-material/StickyNote2Outlined';
import TextFieldsIcon from '@mui/icons-material/TextFields';
import TuneIcon from '@mui/icons-material/Tune';
import UndoIcon from '@mui/icons-material/Undo';
import type { AnnotationStyle, AnnotationTool } from '../../../common/protocol/annotations/index.js';
import type { AnnotationSaveState } from './usePdfAnnotations.js';
import { useDraggablePalette } from './useDraggablePalette.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { PdfitMessageKey } from '../../i18n/messages.js';
import { RSC } from './resource.js';

const TOOLS: ReadonlyArray<{ value: AnnotationTool; label: PdfitMessageKey; caption?: PdfitMessageKey; icon: typeof AttachFileIcon }> = [
  { value: 'bookmark', label: RSC.clips, icon: AttachFileIcon },
  { value: 'highlight', label: RSC.highlighter, icon: BorderColorIcon },
  { value: 'text', label: RSC.addText, caption: RSC.textCaption, icon: TextFieldsIcon },
  { value: 'sticker', label: RSC.sticker, icon: StickyNote2OutlinedIcon },
  { value: 'pen', label: RSC.freehand, caption: RSC.penCaption, icon: DrawIcon },
  { value: 'rectangle', label: RSC.rectangle, icon: CropSquareIcon },
  { value: 'circle', label: RSC.circle, icon: RadioButtonUncheckedIcon },
  { value: 'line', label: RSC.line, icon: HorizontalRuleIcon },
  { value: 'arrow', label: RSC.arrow, icon: ArrowForwardIcon },
];

type Props = {
  tool: AnnotationTool;
  toolModel: ViewerToolModel;
  clipPanelId: string;
  style: AnnotationStyle;
  saveState: AnnotationSaveState;
  canUndo: boolean;
  canRedo: boolean;
  canRetry: boolean;
  pageSurfaceLocked?: boolean;
  onToolChange: (tool: AnnotationTool) => void;
  onStyleChange: (style: Partial<AnnotationStyle>) => void;
  onUndo: () => void;
  onRedo: () => void;
  onRetry: () => void;
  onRefresh: () => void | Promise<unknown>;
  canvasMove?: {
    enabled: boolean;
    disabled: boolean;
    onToggle: () => void;
    onReset: () => void;
    onAlign: (side: 'left' | 'right') => void;
  };
};

const iconCaptionSx = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '2px',
  '& .MuiSvgIcon-root': { fontSize: 17 },
} as const;

const railButtonSx = {
  ...iconCaptionSx,
  width: '100%',
  minHeight: 32,
  p: 0.25,
  border: 0,
  borderRadius: 1,
  flexShrink: 0,
  color: 'text.secondary',
  '&.Mui-selected': {
    bgcolor: 'primary.main',
    color: 'primary.contrastText',
    '&:hover': { bgcolor: 'primary.dark' },
  },
};

const textToolSx = {
  ...railButtonSx,
  '&.Mui-focusVisible': {
    outline: '2px solid',
    outlineColor: 'text.primary',
    outlineOffset: '-2px',
  },
  '&.Mui-selected': {
    bgcolor: '#2563eb',
    color: '#fff',
    boxShadow: 'inset 0 0 0 2px #93c5fd',
    '&:hover': { bgcolor: '#1d4ed8' },
  },
} as const;

function RailCaption({ children }: { children: string }) {
  return <Box component="span" sx={{ maxWidth: '100%', fontSize: '0.625rem', lineHeight: 1.1, fontWeight: 500, textAlign: 'center', textTransform: 'none', wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>{children}</Box>;
}

/** Floating PDF annotation palette. See docs/internals.md#bookmark-overlays. */
export const AnnotationControls = memo(function AnnotationControls(props: Props) {
  const { t, ui } = usePdfitI18n();
  const { toolModel } = props;
  const clipPanelOpen = useSyncExternalStore(toolModel.subscribe, toolModel.isClipPanelOpen, toolModel.isClipPanelOpen);
  const { tool, clipPanelId, style, saveState, canUndo, canRedo, canRetry, onToolChange, onStyleChange, onUndo, onRedo, onRetry, canvasMove } = props;
  const [styleAnchor, setStyleAnchor] = useState<HTMLElement | null>(null);
  const showStyle = tool !== 'select' && tool !== 'bookmark' && tool !== 'text' && tool !== 'sticker';
  const canFill = tool === 'rectangle' || tool === 'circle';
  useEffect(() => setStyleAnchor(null), [tool]);
  const stylePopup = useViewerPopupOffset(Boolean(styleAnchor));
  const [collapsed, setCollapsed] = useState(false);
  const toolsId = useId();
  const styleTitleId = useId();
  const moveActionsId = useId();
  const moveButton = useRef<HTMLButtonElement>(null);
  const { paletteRef, position, zIndex, dragHandleProps } = useDraggablePalette('pdfit.annotationPalette.position');
  const saveLabel = saveState === 'loading' ? ui("주석 불러오는 중") : saveState === 'saving' ? ui("주석 저장 중") : saveState === 'saved' ? ui("주석 저장됨") : ui("주석 저장 실패");
  const SaveIcon = saveState === 'error' ? ErrorOutlineIcon : saveState === 'saved' ? CloudDoneOutlinedIcon : SyncIcon;

  const openStyle = (event: MouseEvent<HTMLElement>) => setStyleAnchor(event.currentTarget);

  return (
    <Box
      ref={paletteRef}
      component="aside"
      aria-label={t(RSC.tools)}
      sx={{
        position: 'absolute',
        left: position.x,
        top: position.y,
        width: 56,
        boxSizing: 'border-box',
        maxHeight: 'calc(100% - 16px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 0.25,
        p: 0.25,
        bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : 'background.paper',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        boxShadow: 4,
        zIndex,
      }}
    >
      <Box component="header" {...viewerPopupTitleBarProps(dragHandleProps, t(RSC.movePalette))}
        sx={{ ...viewerPopupTitleBarSx, display: 'flex', width: '100%', flexShrink: 0, justifyContent: 'space-between' }}>
        <IconButton
          size="small"
          aria-label={t(collapsed ? RSC.expandPalette : RSC.collapsePalette)}
          aria-expanded={!collapsed}
          aria-controls={toolsId}
          onClick={() => {
            setCollapsed(!collapsed);
            setStyleAnchor(null);
            if (!collapsed && tool !== 'select') onToolChange('select');
            if (canvasMove?.enabled) canvasMove.onToggle();
          }}
          sx={{ px: 0.25, minHeight: 28 }}
        >
          {collapsed ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowUpIcon fontSize="small" />}
        </IconButton>
        <Box sx={{ display: 'grid', placeItems: 'center', flex: 1, color: 'action.active' }}>
          <DragIndicatorIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />
        </Box>
      </Box>
      <Box id={toolsId} hidden={collapsed} sx={{ display: collapsed ? 'none' : 'flex', width: '100%', minHeight: 0, flexDirection: 'column', gap: 0.25, overflowY: 'auto', scrollbarWidth: 'thin' }}>
        {canvasMove && <>
          <ToggleButton ref={moveButton} value="canvas-move" selected={canvasMove.enabled} disabled={canvasMove.disabled}
            aria-label={t(RSC.canvasMove)} aria-expanded={canvasMove.enabled} aria-controls={canvasMove.enabled ? moveActionsId : undefined}
            onClick={canvasMove.onToggle} sx={railButtonSx}>
            <OpenWithIcon />
            <RailCaption>{t(RSC.canvasMove)}</RailCaption>
          </ToggleButton>
          <Popper open={canvasMove.enabled && !collapsed} anchorEl={moveButton.current} placement="right"
            modifiers={[{ name: 'offset', options: { offset: [0, 6] } }]}
            sx={{ zIndex: zIndex + 1, '&[data-popper-reference-hidden]': { visibility: 'hidden' } }}>
            <Box id={moveActionsId} role="group" aria-label={t(RSC.canvasMove)} dir="ltr" sx={{
              display: 'flex', gap: 0.25, p: 0.25, border: '1px solid', borderColor: 'divider', borderRadius: 1, boxShadow: 4,
              bgcolor: (theme) => theme.palette.mode === 'light' ? '#f5efe4' : 'background.paper',
            }}>
              <IconButton size="small" aria-label={t(RSC.canvasReset)} title={t(RSC.canvasReset)} onClick={canvasMove.onReset}><RestartAltIcon fontSize="small" /></IconButton>
              <IconButton size="small" aria-label={t(RSC.canvasLeft)} title={t(RSC.canvasLeft)} onClick={() => canvasMove.onAlign('left')}><ArrowBackIcon fontSize="small" /></IconButton>
              <IconButton size="small" aria-label={t(RSC.canvasRight)} title={t(RSC.canvasRight)} onClick={() => canvasMove.onAlign('right')}><ArrowForwardIcon fontSize="small" /></IconButton>
            </Box>
          </Popper>
        </>}
        {TOOLS.map(({ value, label, caption = label, icon: ToolIcon }) => (
          <ToggleButton
            key={value}
            value={value}
            selected={tool === value}
            disabled={(props.pageSurfaceLocked && value !== 'bookmark') || (value === 'sticker' && saveState === 'loading')}
            aria-haspopup={value === 'sticker' ? 'dialog' : undefined}
            aria-label={t(label)}
            aria-expanded={value === 'bookmark' ? clipPanelOpen : value === 'sticker' ? tool === value : undefined}
            aria-controls={value === 'bookmark' && clipPanelOpen ? clipPanelId : undefined}
            onClick={() => onToolChange(value)}
            sx={value === 'text' ? textToolSx : railButtonSx}
          >
            <ToolIcon />
            <RailCaption>{t(caption)}</RailCaption>
          </ToggleButton>
        ))}
        <Divider flexItem sx={{ mx: 0.5, my: 0.125 }} />
        <IconButton size="small" aria-label={t(RSC.undo)} disabled={!canUndo} onClick={onUndo} sx={railButtonSx}>
          <UndoIcon />
          <RailCaption>{t(RSC.undoCaption)}</RailCaption>
        </IconButton>
        <IconButton size="small" aria-label={t(RSC.redo)} disabled={!canRedo} onClick={onRedo} sx={railButtonSx}>
          <RedoIcon />
          <RailCaption>{t(RSC.redoCaption)}</RailCaption>
        </IconButton>
        {showStyle && <IconButton size="small" aria-label={t(RSC.style)} onClick={openStyle} sx={railButtonSx}>
          <Box sx={{ position: 'relative', display: 'flex' }}>
            <TuneIcon />
            <Box sx={{ position: 'absolute', right: -2, bottom: -1, width: 7, height: 7, borderRadius: '50%', bgcolor: style.color, border: '1px solid', borderColor: 'background.paper' }} />
          </Box>
          <RailCaption>{t(RSC.styleCaption)}</RailCaption>
        </IconButton>}
        {!showStyle && canRetry && <IconButton size="small" aria-label={ui("저장 다시 시도")} onClick={onRetry} sx={railButtonSx}>
          <RestartAltIcon color="error" />
        </IconButton>}
        <Box role="status" aria-label={saveLabel} sx={{ ...iconCaptionSx, width: '100%', flexShrink: 0, py: 0.25, color: saveState === 'error' ? 'error.main' : saveState === 'saved' ? 'success.main' : 'text.disabled' }}>
          <SaveIcon sx={{ animation: saveState === 'loading' || saveState === 'saving' ? 'pdfit-spin 1.1s linear infinite' : undefined }} />
          <RailCaption>{t(RSC.saveCaptions[saveState])}</RailCaption>
        </Box>

      </Box>

      <PopupPopover popupTitle={t('annotationStyle')}
        open={showStyle && Boolean(styleAnchor)}
        anchorEl={styleAnchor}
        onClose={() => setStyleAnchor(null)}
        anchorOrigin={{ vertical: 'center', horizontal: 'right' }}
        transformOrigin={{ vertical: 'center', horizontal: 'left' }}
        slotProps={{ paper: { ref: stylePopup.paperRef, 'aria-labelledby': styleTitleId,
          sx: { ml: 1, width: 248, p: 2 } } }}
      >
        <Box {...stylePopup.titleBarProps}
          sx={{ ...viewerPopupTitleBarSx, mx: -2, mt: -2, px: 2, pt: 2, pb: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography id={styleTitleId} component="h2" variant="subtitle2">{t('annotationStyle')}</Typography>
          <ViewerPopupRefreshButton onRefresh={props.onRefresh} disabled={saveState === 'saving' || canRetry} busy={saveState === 'loading'} />
        </Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: '72px 1fr', alignItems: 'center', gap: 1.25 }}>
          <Typography variant="caption">{ui("선 색상")}</Typography>
          <Box component="label" aria-label={t('strokeColor')} title={ui("선 색상")} sx={{ display: 'inline-flex', alignItems: 'center' }}>
            <Box component="input" type="color" value={style.color} onInput={(event) => onStyleChange({ color: (event.target as HTMLInputElement).value })} sx={{ width: 40, height: 28, p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }} />
          </Box>
          <Typography variant="caption">{ui("선 두께")}</Typography>
          <Slider aria-label={t('strokeWidth')} min={1} max={12} step={1} value={style.strokeWidth} valueLabelDisplay="auto" onChange={(_, value) => onStyleChange({ strokeWidth: value as number })} />
          <Typography variant="caption">{ui("투명도")}</Typography>
          <Slider aria-label={t('opacity')} min={0.1} max={1} step={0.1} value={style.opacity} valueLabelDisplay="auto" onChange={(_, value) => onStyleChange({ opacity: value as number })} />
        </Box>
        {canFill && <FormControlLabel control={<Switch size="small" checked={style.fillColor !== null} onChange={(_, checked) => onStyleChange({ fillColor: checked ? style.color : null })} />} label={ui("도형 채우기")} sx={{ mt: 1, ml: 0 }} />}
        {canFill && style.fillColor !== null ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 0.5 }}>
            <Typography variant="caption">{ui("채움 색상")}</Typography>
            <Box component="label" aria-label={t('fillColor')} title={ui("채움 색상")} sx={{ display: 'inline-flex' }}>
              <Box component="input" type="color" value={style.fillColor} onInput={(event) => onStyleChange({ fillColor: (event.target as HTMLInputElement).value })} sx={{ width: 40, height: 28, p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }} />
            </Box>
          </Box>
        ) : null}
        {canRetry ? <Button fullWidth size="small" color="error" sx={{ mt: 1.5 }} onClick={onRetry}>{ui("저장 다시 시도")}</Button> : null}
      </PopupPopover>
    </Box>
  );
});
