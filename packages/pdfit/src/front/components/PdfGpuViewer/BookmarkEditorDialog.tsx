import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Slider, Switch, TextField, Typography } from '@mui/material';
import { useViewerPopupOffset } from '../viewer-popup/useViewerPopupOffset.js';
import { viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import type { BookmarkRecord, UpdateBookmarkRequest } from '../../../common/protocol/bookmarks/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

const BOOKMARK_COLORS = ['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#a855f7'];

type Props = {
  bookmark: BookmarkRecord | null;
  draft: UpdateBookmarkRequest;
  onDraftChange: (draft: UpdateBookmarkRequest) => void;
  onClose: () => void;
  onRefresh?: () => void | Promise<unknown>;
  onSave: () => void;
};

/** Bookmark color, opacity, and comment editor. */
export function BookmarkEditorDialog({ bookmark, draft, onDraftChange, onClose, onRefresh, onSave }: Props) {
  const { t } = usePdfitI18n();
  const { paperRef, titleBarProps } = useViewerPopupOffset(Boolean(bookmark));
  return <Dialog data-testid="bookmark-editor" open={Boolean(bookmark)} onClose={onClose} fullWidth maxWidth="xs" PaperProps={{ ref: paperRef }}>
    <DialogTitle {...titleBarProps} sx={{ ...viewerPopupTitleBarSx, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <span>{t('bookmarkEdit')}</span>
      {onRefresh && <ViewerPopupRefreshButton onRefresh={onRefresh} />}
    </DialogTitle>
    <DialogContent sx={{ display: 'grid', gap: 2, pt: 2 }}>
      <Box><Typography variant="body2" sx={{ mb: 1 }}>{t('borderColor')}</Typography><Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>{BOOKMARK_COLORS.map((color) => <Box data-testid={`bookmark-border-color-${color.slice(1)}`} component="button" type="button" key={color} onClick={() => onDraftChange({ borderColor: color })} sx={{ width: 26, height: 26, borderRadius: '50%', border: draft.borderColor === color ? '3px solid #111' : '1px solid #ddd', bgcolor: color, cursor: 'pointer' }} />)}</Box></Box>
      <FormControlLabel control={<Switch checked={Boolean(draft.fillColor)} onChange={(_, checked) => onDraftChange({ fillColor: checked ? draft.fillColor ?? '#f59e0b' : null })} />} label={t('fillInside')} />
      {draft.fillColor && <Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1 }}>{BOOKMARK_COLORS.map((color) => <Box data-testid={`bookmark-fill-color-${color.slice(1)}`} component="button" type="button" key={color} onClick={() => onDraftChange({ fillColor: color })} sx={{ width: 26, height: 26, borderRadius: '50%', border: draft.fillColor === color ? '3px solid #111' : '1px solid #ddd', bgcolor: color, cursor: 'pointer' }} />)}</Box>
        <Typography variant="body2">{t('fillOpacity')}</Typography>
        <Slider value={draft.fillOpacity ?? 0.2} min={0} max={1} step={0.05} valueLabelDisplay="auto" onChange={(_, value) => onDraftChange({ fillOpacity: value as number })} />
      </Box>}
      <TextField label={t('comment')} value={draft.comment ?? ''} onChange={(event) => onDraftChange({ comment: event.target.value || null })} multiline minRows={3} />
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t('cancel')}</Button><Button variant="contained" onClick={onSave}>{t('save')}</Button></DialogActions>
  </Dialog>;
}
