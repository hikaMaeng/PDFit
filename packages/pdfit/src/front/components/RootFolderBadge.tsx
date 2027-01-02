import { useTheme } from '@mui/material';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';

export default function RootFolderBadge() {
  const { t } = usePdfitI18n();
  const dark = useTheme().palette.mode === 'dark';
  const label = t(RSC.LIBRARY_FOLDER_ROOT_LABEL);
  return <svg role="img" aria-label={label} viewBox="0 0 24 10" width="24" height="10" style={{ flexShrink: 0 }}>
    <title>{label}</title>
    <rect width="24" height="10" rx="5" fill={dark ? '#9ac8ff' : '#205fba'} />
    <g fill="none" stroke={dark ? '#102745' : '#fff'} strokeWidth="1.1" strokeLinecap="round">
      <path d="M4.5 7V3.5m0 1.6Q5 3.5 6.3 3.5" />
      <circle cx="9" cy="5.25" r="1.75" />
      <circle cx="14" cy="5.25" r="1.75" />
      <path d="M18.5 2.3V6Q18.5 7.4 20 7M17.4 3.5H20" />
    </g>
  </svg>;
}
