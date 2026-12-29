import { useEffect, useState } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import type { LibrarianText } from './messages.js';

export function CopyButton({ text, label, t }: { text: string; label: string; t: LibrarianText }) {
  const [result, setResult] = useState<'copied' | 'copyFailed'>();
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('copyFailed');
    }
  }

  const title = result ? t[result] : label;
  const Icon = result === 'copied' ? CheckIcon : result === 'copyFailed' ? ErrorOutlineIcon : ContentCopyIcon;
  return <Tooltip title={title}>
    <IconButton size="small" aria-label={title} onClick={copy}
      color={result === 'copied' ? 'success' : result === 'copyFailed' ? 'error' : 'default'}>
      <Icon sx={{ fontSize: 16 }} />
    </IconButton>
  </Tooltip>;
}
