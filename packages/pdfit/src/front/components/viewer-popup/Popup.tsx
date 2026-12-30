import { createContext, useContext, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Portal, TextField,
  type DialogProps, type PopoverProps } from '@mui/material';
import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { ViewerPopupCloseButton } from './ViewerPopupCloseButton.js';

const body = { flex: '1 1 0%', minHeight: 0, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain' };
const column = { display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' };
const phonePaper = {
  ...column, position: 'absolute', inset: 0, m: 0, width: '100%', height: '100%', maxWidth: 'none',
  maxHeight: 'none', minWidth: 0, border: 0, borderRadius: 0, boxSizing: 'border-box', translate: 'none',
  padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
  '& > form:not([data-popup-footer])': { ...column, flex: 1 },
  '& .MuiDialogTitle-root, & > header, & > footer, & .MuiDialogActions-root': { flexShrink: 0, minWidth: 0 },
  '& .MuiDialogActions-root': { flexWrap: 'wrap', marginTop: 'auto' },
  '& .MuiDialogContent-root, & [data-popup-body]': body,
  '& > [data-popup-footer]': { flexShrink: 0 },
  '& > [data-popup-footer]:empty': { display: 'none' },
  '& > [data-popup-footer]:not(form)': { px: 1, pb: .5 },
  '& > form[data-popup-footer]': { paddingInlineEnd: 1 },
  '& > header, & .MuiDialogTitle-root': { cursor: 'default', touchAction: 'auto', overflowWrap: 'anywhere' },
};

// The visual viewport excludes the soft keyboard. Resize the surface, never the saved desktop rectangle.
function usePopupViewport(active: boolean) {
  // The portal attaches its node after the initial layout effect.
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const viewport = window.visualViewport;
    if (!viewport || !element) return;
    function update() {
      if (!viewport || !element) return;
      Object.assign(element.style, { top: viewport.offsetTop + 'px', left: viewport.offsetLeft + 'px',
        width: viewport.width + 'px', height: viewport.height + 'px' });
    }
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      for (const property of ['top', 'left', 'width', 'height']) element.style.removeProperty(property);
    };
  }, [element, active]);
  return active ? setElement : undefined;
}

const FooterTarget = createContext<RefObject<HTMLDivElement> | null>(null);

// Editors nested inside the scroll area can place their actions in the same fixed footer.
export function PopupEditorActions({ children }: { children: ReactNode }) {
  const target = useContext(FooterTarget);
  return target ? <Portal container={() => target.current}>{children}</Portal> : <>{children}</>;
}

export function PopupDialog({ PaperProps, children, ...props }: DialogProps) {
  const footer = useRef<HTMLDivElement>(null);
  const phone = usePhoneViewer();
  const ref = usePopupViewport(phone && props.open);
  return <Dialog {...props} ref={ref} data-pdfit-popup={phone ? 'phone' : 'dialog'}
    onKeyDown={event => {
      props.onKeyDown?.(event);
      if (phone) event.stopPropagation();
    }}
    fullScreen={phone} scroll="paper" disableScrollLock={phone ? false : props.disableScrollLock}
    PaperProps={PaperProps} sx={phone ? {
      '& .MuiDialog-container': { position: 'relative', height: '100%' },
      '& .MuiDialog-paper': phonePaper,
    } : props.sx}>
    {phone && <div ref={footer} data-popup-footer="" style={{ order: 1 }} />}
    <FooterTarget.Provider value={phone ? footer : null}>{children}</FooterTarget.Provider>
  </Dialog>;
}

type AnchoredProps = PopoverProps & { popupTitle: string; titleAction?: ReactNode; footer?: ReactNode };

export function PopupPopover({ popupTitle, titleAction, footer, children, ...props }: AnchoredProps) {
  const phone = usePhoneViewer();
  if (!phone) return <Popover {...props} slotProps={{ ...props.slotProps, paper: {
    role: 'dialog', 'aria-modal': true, ...props.PaperProps, ...props.slotProps?.paper,
  } }} data-pdfit-popup="popover">{children}{footer}</Popover>;
  const close = props.onClose;
  return <PopupDialog open={props.open} onClose={close}>
    <DialogTitle sx={{ display: 'flex', gap: 1, alignItems: 'center', py: 1 }}>
      <Box component="span" sx={{ flex: 1 }}>{popupTitle}</Box>
      {titleAction}
      <ViewerPopupCloseButton disabled={!close} onClose={() => close?.({}, 'escapeKeyDown')} />
    </DialogTitle>
    <DialogContent dividers>{children}</DialogContent>
    {footer && <DialogActions>{footer}</DialogActions>}
  </PopupDialog>;
}

export type ImagePopupProps = { src: string; name: string; onClose: () => void };

export function PopupImage({ src, name, onClose }: ImagePopupProps) {
  return <PopupDialog open maxWidth={false} onClose={onClose}>
    <DialogTitle sx={{ display: 'flex', alignItems: 'center', py: 1 }}>
      <Box component="span" sx={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</Box>
      <ViewerPopupCloseButton onClose={onClose} />
    </DialogTitle>
    <DialogContent sx={{ p: 0, maxHeight: '85dvh', display: 'grid', placeItems: 'center' }}>
      <Box component="img" src={src} alt={name} sx={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
    </DialogContent>
  </PopupDialog>;
}

type Request = { message: string; copy?: string; finish: (accepted: boolean) => void };

// Bind the decision to its owner. Never approve when the caller leaves or a job is aborted.
export function usePopupRequest() {
  const { t } = usePdfitI18n();
  const [current, setCurrent] = useState<Request>();
  const pending = useRef<Request>();
  useLayoutEffect(() => () => pending.current?.finish(false), []);
  const ask = useCallback((message: string, signal?: AbortSignal, copy?: string) => new Promise<boolean>(resolve => {
    if (signal?.aborted || pending.current) return resolve(false);
    const abort = () => finish(false);
    function finish(accepted: boolean) {
      if (pending.current?.finish !== finish) return;
      signal?.removeEventListener('abort', abort);
      pending.current = undefined;
      setCurrent(undefined);
      resolve(accepted);
    }
    signal?.addEventListener('abort', abort, { once: true });
    pending.current = { message, copy, finish };
    setCurrent(pending.current);
  }), []);
  const dialog = current && <PopupDialog open fullWidth maxWidth="xs" onClose={() => current.finish(false)}
    onKeyDown={event => event.stopPropagation()}>
    <DialogTitle>{current.copy === undefined ? t('popup.confirm.button') : current.message}</DialogTitle>
    <DialogContent sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {current.copy === undefined ? current.message : <TextField fullWidth autoFocus value={current.copy}
        inputProps={{ readOnly: true, 'aria-label': current.message }} onFocus={event => event.target.select()} />}
    </DialogContent>
    <DialogActions>
      <Button autoFocus={current.copy === undefined} onClick={() => current.finish(false)}>{t(current.copy === undefined ? 'cancel' : 'close')}</Button>
      {current.copy === undefined && <Button variant="contained" onClick={() => current.finish(true)}>{t('popup.confirm.button')}</Button>}
    </DialogActions>
  </PopupDialog>;
  return { ask, dialog };
}
