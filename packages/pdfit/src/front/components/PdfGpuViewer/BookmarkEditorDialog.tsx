import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { PopupPopover } from '../viewer-popup/Popup.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, IconButton, Slider, Snackbar, TextField, Typography } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import FormatColorResetIcon from '@mui/icons-material/FormatColorReset';
import { ViewerPopupRefreshButton } from '../viewer-popup/ViewerPopupRefreshButton.js';
import type { BookmarkRecord, UpdateBookmarkRequest } from '../../../common/protocol/bookmarks/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { ClipAction, ClipTools } from './BookmarkActions.js';
import { RSC } from './resource.js';

const colors = ['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#a855f7'];
type Editor = { id: string; action: ClipAction; anchor: HTMLElement };

export function useBookmarkEditor(active: boolean, bookmarks: BookmarkRecord[],
  update?: (id: string, patch: UpdateBookmarkRequest) => Promise<void>,
  remove?: (id: string) => Promise<void>, refresh?: () => void | Promise<unknown>) {
  const { ui } = usePdfitI18n();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const item = active && editor && bookmarks.find((clip) => clip.id === editor.id);
  useEffect(() => { if (editor && !item) setEditor(null); }, [editor, item]);
  const run = useCallback(async (save: () => Promise<void>) => {
    setBusy(true);
    try { await save(); setEditor(null); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }, []);
  const tools = useMemo<ClipTools>(() => ({
    busy, canDelete: !!remove,
    edit: (clip, action, anchor) => setEditor({ id: clip.id, action, anchor }),
    recapture: update && ((clip, read) => run(async () => {
      const result = await read();
      if (result.pageIndex !== clip.pageIndex) throw new Error('Clip crossed a page boundary');
      await update(clip.id, { capture: { ...result, previousRect: clip.rect } });
    })),
  }), [busy, remove, run, update]);
  const dialog = <>
    {editor && item && <BookmarkEditorDialog key={item.id + editor.action} editor={editor} item={item} busy={busy}
      close={() => setEditor(null)} refresh={refresh}
      save={(patch) => void run(async () => {
        if (editor.action === 'delete') await remove?.(item.id);
        else if (Object.keys(patch).length) await update?.(item.id, patch);
      })} />}
    <Snackbar open={failed} autoHideDuration={4500} onClose={() => setFailed(false)}>
      <Alert severity="error" onClose={() => setFailed(false)}>{ui('북마크를 수정하지 못했습니다.')}</Alert>
    </Snackbar>
  </>;
  return { tools, dialog };
}

function BookmarkEditorDialog({ editor: { action, anchor }, item, busy, close, refresh, save }: {
  editor: Editor; item: BookmarkRecord; busy: boolean; close: () => void;
  refresh?: () => void | Promise<unknown>; save: (patch: UpdateBookmarkRequest) => void;
}) {
  const { t, ui } = usePdfitI18n();
  const [patch, setPatch] = useState<UpdateBookmarkRequest>({});
  const phone = usePhoneViewer();
  const draft = { ...item, ...patch };
  const fill = action === 'fillInside';
  const deleting = action === 'delete';
  const selected = fill ? draft.fillColor : draft.borderColor;
  const label = deleting ? ui('북마크 삭제') : t(action);
  return <PopupPopover popupTitle={label} titleAction={refresh && !deleting && <ViewerPopupRefreshButton onRefresh={refresh} />}
    footer={<Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button size="small" disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button size="small" disabled={busy} variant="contained" color={deleting ? 'error' : 'primary'}
          onClick={() => save(patch)}>{t(deleting ? 'delete' : 'save')}</Button>
      </Box>} open anchorEl={anchor} onClose={busy ? undefined : close} disableScrollLock
    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
    PaperProps={{ 'aria-label': label, sx: { p: 1.5, width: action === 'comment' ? 320 : 236 } }}>
    <Box data-testid="bookmark-editor" sx={{ display: 'grid', gap: 1.25 }}>
      {!phone && <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="subtitle2">{label}</Typography>
        {refresh && !deleting && <ViewerPopupRefreshButton onRefresh={refresh} />}
      </Box>}
      {deleting ? <Box component="img" src={item.imageUrl} alt="" sx={{ width: '100%', maxHeight: 88, objectFit: 'contain' }} />
        : action === 'comment' ? <TextField autoFocus multiline minRows={3} maxRows={8} size="small"
          inputProps={{ 'aria-label': label }} value={draft.comment ?? ''}
          onChange={(event) => setPatch({ comment: event.target.value || null })} />
        : <>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 0.75 }}>
            {colors.map((color) => <IconButton key={color} aria-label={color} aria-pressed={selected === color}
              data-testid={`bookmark-${fill ? 'fill' : 'border'}-color-${color.slice(1)}`}
              onClick={() => setPatch(fill ? { ...patch, fillColor: color } : { borderColor: color })}
              sx={{ width: 30, height: 30, bgcolor: color, border: '1px solid #ffffff66', color: 'white',
                '&:hover, &:focus-visible': { bgcolor: color, outline: '2px solid', outlineColor: 'text.secondary' } }}>
              {selected === color && <CheckIcon fontSize="small" />}
            </IconButton>)}
          </Box>
          {fill && <>
            <Button size="small" fullWidth variant="outlined" data-testid="bookmark-fill-none"
              aria-pressed={!selected} color={selected ? 'inherit' : 'primary'}
              startIcon={<FormatColorResetIcon />} endIcon={!selected && <CheckIcon />}
              onClick={() => setPatch({ fillColor: null })}
              sx={{ textTransform: 'none', bgcolor: selected ? 'transparent' : 'action.selected' }}>
              {t(RSC.clipNoFill)}
            </Button>
            <Slider size="small" aria-label={t('fillOpacity')} disabled={!selected} value={draft.fillOpacity}
              sx={{ mx: 1, width: 'calc(100% - 16px)' }}
              min={0} max={1} step={0.05} valueLabelDisplay="auto" valueLabelFormat={(n) => Math.round(n * 100) + '%'}
              onChange={(_, value) => setPatch({ ...patch, fillOpacity: Number(value) })} />
          </>}
        </>}
    </Box>
  </PopupPopover>;
}
