import { usePopupRequest } from '../viewer-popup/Popup.js';
import { useEffect, useState } from 'react';
import { Box, IconButton, Link, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import BrightnessAutoOutlined from '@mui/icons-material/BrightnessAutoOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import CheckRounded from '@mui/icons-material/CheckRounded';
import type { PostAppearance, PostTheme } from '../../model/postAppearance.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { COMMENT as R } from './resource.js';

const modes = [
  ['system', R.SYSTEM, BrightnessAutoOutlined],
  ['light', R.LIGHT, LightModeOutlined],
  ['dark', R.DARK, DarkModeOutlined],
] as const;

export function PostHeader({ appearance, id }: { appearance: PostAppearance; id: string }) {
  const { t } = usePdfitI18n();
  const url = window.location.origin + '/post/' + id;
  const { ask, dialog } = usePopupRequest();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch { void ask(t(R.COPY), undefined, url); }
  }

  return <Box component="header" sx={{ pb: 1.5, mb: 2.5, borderBottom: 1, borderColor: 'divider' }}>
    {dialog}
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Box component="h1" sx={{ m: 0, ml: -1.25, lineHeight: 0 }}>
        <Box component="img" alt="PDFit" width={72} height={72} src={`/brand/pdfit-logo-${appearance.mode()}.png`} />
      </Box>
      <ToggleButtonGroup exclusive size="small" color="primary" value={appearance.choice} aria-label={t(R.THEME)}
        onChange={(_, value: PostTheme | null) => { if (value) appearance.select(value); }}>
        {modes.map(([value, label, Icon]) => <ToggleButton key={value} value={value} aria-label={t(label)}
          sx={{ width: 40, height: 38, '&.Mui-selected': { color: 'primary.main', bgcolor: 'action.selected' } }}>
          <Tooltip title={t(label)}><Icon fontSize="small" /></Tooltip>
        </ToggleButton>)}
      </ToggleButtonGroup>
    </Stack>
    <Stack direction="row" alignItems="center" gap={0.5} dir="ltr">
      <Link href={url} title={url} aria-label={url} color="text.secondary" underline="hover" variant="body2"
        sx={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {'…/' + id}
      </Link>
      <Tooltip title={t(copied ? 'ocrCopied' : R.COPY)}>
        <IconButton size="small" onClick={copy} aria-label={t(R.COPY)} color={copied ? 'success' : 'default'}>
          {copied ? <CheckRounded fontSize="small" /> : <ContentCopyOutlined fontSize="small" />}
        </IconButton>
      </Tooltip>
      <Typography role="status" variant="caption" color="success.main" sx={{ flexShrink: 0 }}>
        {copied && t('ocrCopied')}
      </Typography>
    </Stack>
  </Box>;
}
