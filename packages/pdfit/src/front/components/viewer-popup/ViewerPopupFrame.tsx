import { PopupDialog } from './Popup.js';
import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Paper, Typography, type SxProps, type Theme } from '@mui/material';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { useViewerPopupGeometry, ViewerPopupLayer, viewerPopupBookKey } from '../../hooks/useViewerPopupGeometry.js';
import type { PopupBounds, PopupRect, ViewerPopupKind } from '../../model/viewerPopupGeometry.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from './ViewerPopupCloseButton.js';
import { ViewerPopupResizeHandle } from './ViewerPopupResizeHandle.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from './viewerPopupTitleBar.js';

export type ViewerPopupFrameProps = {
  kind: ViewerPopupKind;
  /** Position and size are remembered per book. */
  book?: { folder: string; filename: string; driveFileId?: string | null };
  /** Replaces the key derived from `book` for callers that already hold one. */
  bookKey?: string;
  id?: string;
  testId?: string;
  /** `absolute` stays inside the reader area; `fixed` is portaled to the viewport. */
  position?: 'fixed' | 'absolute';
  /** `aside` is a tool panel beside the page: no dialog role, and reader shortcuts keep working. */
  component?: 'div' | 'aside';
  title?: string;
  subtitle?: string;
  icon?: ReactNode;
  /** Title bar content that replaces the title, such as tabs. Name the popup with `ariaLabel` or `labelledBy`. */
  heading?: ReactNode;
  ariaLabel?: string;
  labelledBy?: string;
  /** Tooltip of the title bar. */
  moveLabel?: string;
  headerTestId?: string;
  headerSx?: SxProps<Theme>;
  /** Controls shown in the title bar, before the close button. */
  actions?: ReactNode;
  /** Layout of the box that holds `actions` and the close button next to a custom `heading`. */
  actionsSx?: SxProps<Theme>;
  sx?: SxProps<Theme>;
  defaultRect?: (bounds: PopupBounds) => PopupRect;
  minWidth?: number;
  minHeight?: number;
  /** A retained popup stays mounted and hidden while false. */
  open?: boolean;
  /** The title bar takes focus on opening, and again when this value changes. */
  focusKey?: unknown;
  autoFocus?: boolean;
  closeDisabled?: boolean;
  onClose: () => void;
  /** Replaces closing on Escape, for popups that step back first. */
  onEscape?: () => void;
  children: ReactNode;
};

const sidePanel = ({ width, height }: PopupBounds): PopupRect => ({ x: width - 488, y: 72, width: 480, height: Math.min(720, height - 96) });

const list = (sx: SxProps<Theme> | undefined) => Array.isArray(sx) ? sx : [sx];

/**
 * The one structure of a modeless viewer popup: a title bar that raises and moves it,
 * a resize corner, a close button, Escape, and focus on opening.
 */
export function ViewerPopupFrame({ kind, book, bookKey, id, testId, position = 'fixed', component = 'div',
  title, subtitle, icon, heading, ariaLabel, labelledBy, moveLabel, headerTestId, headerSx, actions, actionsSx, sx,
  defaultRect = sidePanel, minWidth = 320, minHeight = 300, open = true, focusKey, autoFocus = true,
  closeDisabled, onClose, onEscape, children }: ViewerPopupFrameProps) {
  const phone = usePhoneViewer();
  const titleId = useId();
  const header = useRef<HTMLElement>(null);
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind, bookKey: bookKey ?? (book ? viewerPopupBookKey(book) : 'library'), defaultRect, minWidth, minHeight, open: open && !phone,
  });
  useEffect(() => {
    // A field that focused itself on opening keeps the focus.
    if (autoFocus && open && !popupRef.current?.contains(document.activeElement)) header.current?.focus({ preventScroll: true });
  }, [autoFocus, open, focusKey, position, phone]);
  const panel = component === 'aside';
  const close = <ViewerPopupCloseButton onClose={onClose} disabled={closeDisabled} />;
  const keyDown = (event: KeyboardEvent) => {
    // Viewer shortcuts must not fire while the reader works inside a popup.
    if (!panel) event.stopPropagation();
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (onEscape) onEscape();
    else if (!closeDisabled) onClose();
  };
  const content = <>
    <Box component="header" ref={header} data-testid={headerTestId} {...(phone ? { tabIndex: -1 } : viewerPopupTitleBarProps(moveHandleProps, moveLabel))} dir="ltr"
      sx={[{ ...viewerPopupTitleBarSx, display: 'flex', flexShrink: 0, alignItems: 'center', gap: .75, pl: 1,
        paddingRight: VIEWER_POPUP_CLOSE_INSET, py: .75, borderBottom: 1, borderColor: 'divider' }, ...list(headerSx)]}>
      {!phone && <DragIndicatorIcon fontSize="small" color="action" />}
      {heading ? <>
        {heading}
        <Box sx={[{ display: 'flex', alignItems: 'center', gap: .25, marginLeft: 'auto' }, ...list(actionsSx)]}>{actions}{close}</Box>
      </> : <>
        {icon}
        <Box dir="auto" sx={{ minWidth: 0 }}>
          <Typography id={titleId} component="h2" variant="subtitle2" fontWeight={700} noWrap={!subtitle}>{title}</Typography>
          {subtitle && <Typography variant="caption" color="text.secondary">{subtitle}</Typography>}
        </Box>
        <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: .5 }}>{actions}</Box>
        {close}
      </>}
    </Box>
    {children}
  </>;
  if (phone) {
    const paper = { id, ref: popupRef, 'data-testid': testId, sx, onKeyDown: keyDown };
    return <PopupDialog open={open} keepMounted transitionDuration={0} disableEscapeKeyDown
      aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : labelledBy ?? titleId}
      PaperProps={paper}>{content}</PopupDialog>;
  }
  const popup = <ViewerPopupLayer id={layerId}><Paper ref={popupRef} component={component} id={id} data-testid={testId}
    role={panel ? undefined : 'dialog'} aria-modal={panel ? undefined : false} aria-label={ariaLabel}
    aria-labelledby={ariaLabel ? undefined : labelledBy ?? (title && !heading ? titleId : undefined)} elevation={16}
    onKeyDown={keyDown}
    sx={[{ position, left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxSizing: 'border-box',
      display: open ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden', borderRadius: 2, border: 1, borderColor: 'divider',
      bgcolor: 'background.paper', backgroundImage: 'none' }, ...list(sx)]}>
    {content}
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer>;
  return position === 'fixed' ? (typeof document === 'undefined' ? null : createPortal(popup, document.body)) : popup;
}
