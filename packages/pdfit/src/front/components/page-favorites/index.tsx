import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Alert, Button, IconButton, Snackbar, Tooltip } from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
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

export function FavoriteToggle({ page, disabled, size }: { page: number; disabled: boolean; size: number }) {
  const model = useFavoritePages();
  const { t } = usePdfitI18n();
  if (!model) return null;
  const active = model.pages.includes(page);
  const label = t(active ? RSC.VIEWER_FAVORITE_REMOVE_BUTTON : RSC.VIEWER_FAVORITE_ADD_BUTTON, { page });
  return <Tooltip title={label} placement="left" disableTouchListener>
    <span style={{ display: 'flex', pointerEvents: 'auto' }}>
      <IconButton size="small" aria-label={label} aria-pressed={active}
        disabled={disabled || !model.loaded || model.saving} onClick={() => void model.toggle(page)}
        sx={{ width: size, height: size, p: 0, borderRadius: 1, bgcolor: 'background.paper', boxShadow: 1,
          opacity: active ? 0.93 : 0.5, transition: 'opacity 120ms',
          '&:hover, &:focus-visible': { opacity: 1, bgcolor: 'background.paper' },
          '& .MuiSvgIcon-root': { fontSize: 18 } }}>
        {active ? <StarIcon sx={{ color: 'warning.main' }} /> : <StarBorderIcon />}
      </IconButton>
    </span>
  </Tooltip>;
}

export function FavoriteStep({ back, target, navigate }: {
  back?: boolean; target?: number; navigate: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const label = t(back ? RSC.VIEWER_FAVORITE_PREVIOUS_BUTTON : RSC.VIEWER_FAVORITE_NEXT_BUTTON);
  const arrow = back ? <NavigateBeforeIcon /> : <NavigateNextIcon />;
  return <Tooltip title={label} describeChild arrow>
    <span style={{ display: 'flex' }}>
      <IconButton size="small" aria-label={label} disabled={target === undefined}
        onClick={() => target !== undefined && navigate(target)}
        sx={{ width: 26, height: 24, p: 0, borderRadius: 1, color: 'warning.main',
          '& .MuiSvgIcon-root': { fontSize: 15, mx: '-1px' } }}>
        {back && arrow}<StarIcon />{!back && arrow}
      </IconButton>
    </span>
  </Tooltip>;
}
