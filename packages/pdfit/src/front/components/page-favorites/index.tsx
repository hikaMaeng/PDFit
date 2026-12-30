import { PopupPopover } from '../viewer-popup/Popup.js';
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Alert, Box, Button, IconButton, Snackbar, Tooltip } from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import PaletteOutlinedIcon from '@mui/icons-material/PaletteOutlined';
import CheckIcon from '@mui/icons-material/Check';
import { favoriteInk, favoritePalette, type FavoriteColor } from '../../../common/protocol/favoritePages.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { FavoritePages } from '../../model/favoritePages.js';
import { RSC } from './resource.js';

const Context = createContext<FavoritePages | null>(null);
const noop = () => () => {};
const zero = () => 0;
export function useFavoritePages() {
  const model = useContext(Context);
  useSyncExternalStore(model?.subscribe ?? noop, model?.getVersion ?? zero, zero);
  return model;
}

export function PageFavoritesProvider({ folder, filename, revision, children }: {
  folder: string; filename: string; revision?: string | null; children: ReactNode;
}) {
  const model = useMemo(() => revision ? new FavoritePages(folder, filename, revision) : null, [folder, filename, revision]);
  useEffect(() => {
    if (!model) return;
    void model.refresh();
    window.addEventListener('focus', model.refresh);
    return () => window.removeEventListener('focus', model.refresh);
  }, [model]);
  return <Context.Provider value={model}>{children}<FavoriteNotice /></Context.Provider>;
}

function FavoriteNotice() {
  const model = useFavoritePages();
  const { t } = usePdfitI18n();
  if (!model?.failed) return null;
  return <Snackbar open><Alert severity="error" action={<Button color="inherit" onClick={model.refresh}>
    {t(RSC.RETRY)}</Button>}>{t(RSC.VIEWER_FAVORITE_FAILED_ALERT)}</Alert></Snackbar>;
}

const colorLabels: Record<FavoriteColor, RSC> = {
  orange: RSC.VIEWER_FAVORITE_ORANGE_BUTTON, red: RSC.VIEWER_FAVORITE_RED_BUTTON,
  green: RSC.VIEWER_FAVORITE_GREEN_BUTTON, blue: RSC.VIEWER_FAVORITE_BLUE_BUTTON,
  violet: RSC.VIEWER_FAVORITE_VIOLET_BUTTON, pink: RSC.VIEWER_FAVORITE_PINK_BUTTON,
};

export function FavoriteToggle({ page, disabled, size }: { page: number; disabled: boolean; size: number }) {
  const model = useFavoritePages();
  const { t } = usePdfitI18n();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (!model) return null;
  const selected = model.colors[page] ?? 'orange';
  const paletteLabel = t(RSC.VIEWER_FAVORITE_COLOR_BUTTON, { page });
  const busy = disabled || !model.loaded || model.saving;
  const active = model.pages.includes(page);
  const label = t(active ? RSC.VIEWER_FAVORITE_REMOVE_BUTTON : RSC.VIEWER_FAVORITE_ADD_BUTTON, { page });
  return <Box sx={{ display: 'flex', position: 'relative', pointerEvents: 'auto',
    '&:hover .favorite-palette, &:focus-within .favorite-palette': { opacity: 1, pointerEvents: 'auto' } }}>
    <Tooltip title={label} placement="left" disableTouchListener>
      <IconButton size="small" aria-label={label} aria-pressed={active}
        disabled={busy} onClick={() => void model.toggle(page)}
        sx={{ width: size, height: size, p: 0, borderRadius: 1, bgcolor: 'background.paper', boxShadow: 1,
          opacity: active ? 0.93 : 0.5, transition: 'opacity 120ms',
          '&:hover, &:focus-visible': { opacity: 1, bgcolor: 'background.paper' },
          '& .MuiSvgIcon-root': { fontSize: 18 } }}>
        {active ? <StarIcon sx={{ color: favoriteInk(selected) }} /> : <StarBorderIcon />}
      </IconButton>
    </Tooltip>
    <Tooltip title={paletteLabel} placement="left" disableTouchListener>
      <IconButton className="favorite-palette" aria-label={paletteLabel} aria-haspopup="dialog"
        aria-expanded={!!anchor} disabled={busy} onClick={event => setAnchor(event.currentTarget)}
        sx={{ position: 'absolute', top: 'var(--palette-top)', left: 'var(--palette-left)',
          width: size, height: size, p: 0, borderRadius: 1, boxShadow: 1, bgcolor: 'background.paper',
          opacity: active ? 0.6 : 0, pointerEvents: active ? 'auto' : 'none',
          '&:hover, &:focus-visible': { bgcolor: 'background.paper' },
          '@media (hover: none)': { opacity: 0.6, pointerEvents: 'auto' } }}>
        <PaletteOutlinedIcon sx={{ fontSize: 16 }} />
      </IconButton>
    </Tooltip>
    <PopupPopover popupTitle={paletteLabel} open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: 'center', horizontal: 'left' }} transformOrigin={{ vertical: 'center', horizontal: 'right' }}
      slotProps={{ paper: { 'aria-label': paletteLabel, sx: { display: 'flex', p: 0.75, gap: 0.25 } } }}>
      {(Object.keys(favoritePalette) as FavoriteColor[]).map(color => {
        const checked = active && selected === color;
        return <IconButton key={color} aria-label={t(colorLabels[color])} aria-pressed={checked} disabled={busy}
          sx={{ p: 0.5 }} onClick={() => {
            setAnchor(null);
            if (!checked) void model.setColor(page, color);
          }}>
          <Box component="span" sx={{ display: 'grid', placeItems: 'center', borderRadius: '50%',
            width: 24, height: 24, bgcolor: favoriteInk(color), color: '#101010' }}>
            {checked && <CheckIcon sx={{ fontSize: 17 }} />}
          </Box>
        </IconButton>;
      })}
    </PopupPopover>
  </Box>;
}

export const favoriteStarPath = 'M12 0 15.6 7.5 24 8.8 18 14.8 19.4 23 12 19.1 4.6 23 6 14.8 0 8.8 8.4 7.5Z';

export function FavoriteStep({ back, target, navigate }: {
  back?: boolean; target?: number; navigate: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const label = t(back ? RSC.VIEWER_FAVORITE_PREVIOUS_BUTTON : RSC.VIEWER_FAVORITE_NEXT_BUTTON);
  return <Tooltip title={label} describeChild arrow>
    <span style={{ display: 'flex' }}>
      <IconButton size="small" aria-label={label} disabled={target === undefined}
        onClick={() => target !== undefined && navigate(target)}
        // The slider thumb extends beyond the rail on the last page.
        sx={{ width: 13, height: 24, p: 0, borderRadius: 0.5, zIndex: 3, color: 'warning.main',
          '&::after': { content: '""', position: 'absolute', insetBlock: 0,
            insetInlineStart: back ? -4 : 0, insetInlineEnd: back ? 0 : -5 } }}>
        <svg aria-hidden="true" width="13" height="15" viewBox="0 0 24 24" fill="currentColor">
          <path fillRule="evenodd" transform={back ? 'translate(24 0) scale(-1 1)' : undefined}
            d={favoriteStarPath + ' M9 8.5 11.1 6.4 16.7 12 11.1 17.6 9 15.5 12.5 12Z'} />
        </svg>
      </IconButton>
    </span>
  </Tooltip>;
}
