import RefreshIcon from '@mui/icons-material/Refresh';
import { CircularProgress, IconButton } from '@mui/material';
import { useState } from 'react';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

export function ViewerPopupRefreshButton({ onRefresh, disabled, busy, size = 'small' }: {
  onRefresh: () => void | Promise<unknown>;
  disabled?: boolean;
  busy?: boolean;
  size?: 'small' | 'medium';
}) {
  const { t } = usePdfitI18n();
  const label = t('refresh');
  const [pending, setPending] = useState(false);
  const refreshing = busy || pending;
  return <IconButton type="button" size={size} aria-label={label} title={label} aria-busy={refreshing || undefined}
    disabled={disabled} aria-disabled={refreshing || undefined} onClick={() => {
      // Keep focus in the popup while refreshing so Escape still reaches its title bar.
      if (refreshing) return;
      const result = onRefresh();
      if (!result) return;
      setPending(true);
      void result.catch(() => undefined).finally(() => setPending(false));
    }} sx={{ touchAction: 'manipulation', flexShrink: 0 }}>
    {refreshing ? <CircularProgress size={size === 'small' ? 18 : 22} color="inherit" aria-hidden="true" />
      : <RefreshIcon fontSize={size === 'small' ? 'small' : 'medium'} />}
  </IconButton>;
}
