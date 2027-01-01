import { useSyncExternalStore, type ReactNode } from 'react';
import { Box, IconButton, SvgIcon, type BoxProps } from '@mui/material';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { getPopupFontSizePreference, maxPopupFontSize, minPopupFontSize, type ViewerPopupTextKind } from '../../model/viewerPopupFontSize.js';
import { RSC } from './resource.js';

export const popupTextFontSize = 'var(--pdfit-popup-font-size, 14px)';

const buttons = [
  { change: -1, iconSize: '13px', label: RSC.VIEWER_POPUP_FONT_DECREASE_BUTTON, limit: minPopupFontSize },
  { change: 1, iconSize: '20px', label: RSC.VIEWER_POPUP_FONT_INCREASE_BUTTON, limit: maxPopupFontSize },
] as const;

export function ViewerPopupText({ bookKey, kind, children, sx, hideControls, ...props }: {
  hideControls?: boolean; bookKey: string; kind: ViewerPopupTextKind; children: ReactNode | ((fontSize: string) => ReactNode);
} & Pick<BoxProps, 'sx' | 'dir' | 'lang'>) {
  const preference = getPopupFontSizePreference(bookKey, kind);
  const size = useSyncExternalStore(preference.subscribe, preference.getSize, preference.getSize);
  const fontSize = `${size}px`;
  return <Box {...props} data-popup-text={kind} sx={[
    { minWidth: 0, '--pdfit-popup-font-size': fontSize }, ...(Array.isArray(sx) ? sx : [sx]),
  ]}>
    {!hideControls && <PopupFontButtons bookKey={bookKey} kind={kind} />}
    {typeof children === 'function' ? children(fontSize) : children}
  </Box>;
}

export function PopupFontButtons({ bookKey, kind }: { bookKey: string; kind: ViewerPopupTextKind }) {
  const { t } = usePdfitI18n();
  const preference = getPopupFontSizePreference(bookKey, kind);
  const size = useSyncExternalStore(preference.subscribe, preference.getSize, preference.getSize);
  return <Box dir="ltr" sx={{ display: 'flex', justifyContent: 'flex-end', gap: .25, flexShrink: 0 }}>
      {buttons.map(({ change, iconSize, label, limit }) => <IconButton key={change} aria-label={t(label)} title={t(label)}
        size="small" sx={{ width: 30, height: 30 }} disabled={size === limit} onClick={() => preference.adjust(change)}>
        <SvgIcon sx={{ fontSize: iconSize }}><path d="M7 3h12v3h-9v4.5h7v3h-7V21H7z" /></SvgIcon>
      </IconButton>)}
    </Box>;
}
