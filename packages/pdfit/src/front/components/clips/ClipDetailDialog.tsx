import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { useState } from 'react';
import { Box, Button, CircularProgress, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import NotesIcon from '@mui/icons-material/Notes';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { updateBookmark } from '../../api/bookmarks.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { openViewer } from '../../viewer/openViewer.js';
import { clipBookTitle } from './ClipCard.js';
import ClipOcrDialog from './ClipOcrDialog.js';
import type { ClipBook } from './useClipCollection.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import { ViewerPopupText } from '../viewer-popup/ViewerPopupText.js';
import { ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';

type Props = {
  titleId: string;
  record: BookmarkRecord;
  book?: ClipBook;
  onClose: () => void;
  onDelete: () => void;
  onSaved: (record: BookmarkRecord) => void;
  refresh: (force?: boolean) => Promise<void>;
};

export default function ClipDetailDialog({ titleId, record, book, onClose, onDelete, onSaved, refresh }: Props) {
  const { t, ui } = usePdfitI18n();
  const { paperRef, titleBarProps } = useViewerPopupOffset(true);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storedMemo = record.comment ?? '';
  const memo = draft ?? storedMemo;
  const dirty = memo !== storedMemo;
  const page = record.pageIndex + 1;
  const title = clipBookTitle(record.filename);
  const pending = record.id.startsWith('pending-bookmark-');
  const bookKey = viewerPopupBookKey(record);

  const refreshManually = async () => {
    setError(null);
    try { await refresh(true); }
    catch { setError(t('clipLoadFailed')); }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await updateBookmark(record.id, { comment: memo || null }));
      setDraft((latest) => latest === memo ? null : latest);
    } catch {
      setError(t('clipMemoSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return <>
    <PopupDialog open hideBackdrop={Boolean(book)} fullWidth maxWidth="sm" onClose={onClose} aria-labelledby={titleId} data-testid="bookmark-preview-dialog"
      PaperProps={{ ref: paperRef, sx: { m: { xs: 1.5, sm: 4 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' }, maxHeight: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' } } }}>
      <DialogTitle id={titleId} {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', gap: { xs: .5, sm: 1 }, px: { xs: 1.5, sm: 3 }, py: 1.5 }}>
        <Typography component="span" noWrap translate="no" title={record.filename} fontWeight={700} sx={{ flex: 1, minWidth: 0 }}>{title}</Typography>
        <Typography component="span" variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>{record.pageDeleted ? t('clipPageDeleted') : t('clipPage', { page })}</Typography>
        <IconButton data-testid="bookmark-preview-text" aria-label={t('ocrShowText')} aria-haspopup="dialog" title={t('ocrShowText')} size="small" disabled={pending} onClick={() => setOcrOpen(true)}><NotesIcon fontSize="small" /></IconButton>
        <IconButton data-testid="bookmark-preview-delete" aria-label={t('deleteBookmark')} title={t('deleteBookmark')} color="error" size="small" disabled={pending || saving} onClick={onDelete}><DeleteOutlineIcon fontSize="small" /></IconButton>
        {!record.pageDeleted && <IconButton data-testid="bookmark-preview-open-viewer" aria-label={t('openPageNewWindow')} title={t('openPageNewWindow')} color="primary" size="small" onClick={() => openViewer({ folder: record.folder, filename: record.filename, driveFileId: book?.driveFileId, page })}><OpenInNewIcon fontSize="small" /></IconButton>}
        <ViewerPopupRefreshButton onRefresh={refreshManually} disabled={saving || pending} />
        <ViewerPopupCloseButton onClose={onClose} />
      </DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, alignContent: 'start', px: { xs: 1.5, sm: 3 } }}>
        <Box data-testid="bookmark-preview-image-frame" sx={{ position: 'relative', border: `2px solid ${record.borderColor}`, borderRadius: 1.5, overflow: 'hidden', bgcolor: '#101012' }}>
          <Box data-testid="bookmark-preview-image" component="img" src={record.imageUrl} alt={ui("{p0} {p1}페이지 캡처", { p0: title, p1: page })} decoding="async" sx={{ display: 'block', width: '100%', maxHeight: '50vh', objectFit: 'contain' }} />
          {record.fillColor && <Box data-testid="bookmark-preview-color-indicator" sx={{ position: 'absolute', right: 12, bottom: 12, width: 14, height: 14, borderRadius: '50%', bgcolor: record.fillColor, border: '1px solid rgba(255,255,255,.8)' }} />}
        </Box>
        <ViewerPopupText kind="clip-comment" bookKey={bookKey} sx={{ px: 1.25, pb: 1, border: 1, borderColor: 'divider', borderRadius: 1,
          '&:focus-within': { borderColor: 'primary.main' } }}>
          {(fontSize) => <TextField variant="standard" label={t('clipMemo')} InputProps={{ disableUnderline: true, sx: { fontSize, lineHeight: 1.6 } }}
            fullWidth multiline minRows={3} maxRows={8} value={memo}
            onChange={(event) => setDraft(event.target.value)} />}
        </ViewerPopupText>
        {error && <DismissibleAlert severity="error">{error}</DismissibleAlert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={!dirty || saving} onClick={() => { setDraft(null); setError(null); }}>{t('clipMemoReset')}</Button>
        <Button variant="contained" disabled={!dirty || pending || saving} startIcon={saving ? <CircularProgress size={14} /> : undefined} onClick={() => void save()}>{t('save')}</Button>
      </DialogActions>
    </PopupDialog>
    {ocrOpen && <ClipOcrDialog record={record} bookKey={bookKey} onClose={() => setOcrOpen(false)} refresh={refresh} />}
  </>;
}
