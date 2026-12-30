import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useId, useState } from 'react';
import { Box, Button, CircularProgress, DialogContent, DialogTitle, Typography } from '@mui/material';
import NotesIcon from '@mui/icons-material/Notes';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { retryBookmarkOcr } from '../../api/bookmarks.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import OcrTextPanel, { type OcrPanelState } from '../OcrTextPanel.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';

function clipOcrState(ocr: BookmarkRecord['ocr']): OcrPanelState | null {
  if (!ocr) return null;
  if (ocr.status === 'done') return { status: 'done', text: ocr.text ?? '', source: ocr.source === 'vision' ? 'vision' : 'text-layer' };
  if (ocr.status === 'failed') return { status: 'failed', error: ocr.error ?? '' };
  return ocr.status === 'pending' ? { status: 'pending', modelPhase: ocr.modelPhase } : { status: ocr.status };
}

export default function ClipOcrDialog({ record, bookKey, onClose, refresh }: { record: BookmarkRecord; bookKey: string; onClose: () => void; refresh: (force?: boolean) => Promise<void> }) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = clipOcrState(record.ocr);

  const refreshManually = async () => {
    setError(null);
    try { await refresh(true); }
    catch { setError(t('clipLoadFailed')); }
  };

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      await retryBookmarkOcr(record.id, record);
      await refresh();
    } catch (caught) {
      setError(t('ocrFailed', { reason: caught instanceof Error ? caught.message : String(caught) }));
    } finally {
      setRetrying(false);
    }
  };

  return <PopupDialog open hideBackdrop fullWidth maxWidth="sm" onClose={onClose} aria-labelledby={titleId} data-testid="clip-text-pane"
    PaperProps={{ ref: paperRef, sx: { maxWidth: 520, m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' } } }}>
    <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: 1 }}>
      <Box id={titleId} component="span" sx={{ flex: 1 }}>{t('ocrClipTextTitle')}</Box>
      <ViewerPopupRefreshButton onRefresh={refreshManually} disabled={retrying} />
      <ViewerPopupCloseButton label={t('ocrHideText')} testId="clip-text-pane-close" onClose={onClose} />
    </DialogTitle>
    <DialogContent>
      {error && <DismissibleAlert severity="error" sx={{ mb: 1.5 }}>{error}</DismissibleAlert>}
      {state ? <OcrTextPanel testId="clip-ocr" bookKey={bookKey} state={state} retrying={retrying} onRetry={() => void retry()} maxHeight="52vh" />
        : <Box data-testid="clip-ocr" data-ocr-status="none" sx={{ display: 'grid', gap: 1, justifyItems: 'start' }}>
          <Typography variant="body2" color="text.secondary">{t('ocrNotRead')}</Typography>
          <Button variant="outlined" size="small" data-testid="clip-ocr-read" disabled={retrying} startIcon={retrying ? <CircularProgress size={14} /> : <NotesIcon fontSize="small" />} onClick={() => void retry()}>{t('ocrReadNow')}</Button>
        </Box>}
    </DialogContent>
  </PopupDialog>;
}
