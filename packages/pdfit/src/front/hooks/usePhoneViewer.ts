import { useMediaQuery } from '@mui/material';

export function usePhoneViewer() {
  const compact = useMediaQuery('(max-width: 479.95px), (max-width: 959.95px) and (max-height: 479.95px)');
  const ipad = typeof navigator !== 'undefined' && (/iPad/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  return compact && !ipad;
}
