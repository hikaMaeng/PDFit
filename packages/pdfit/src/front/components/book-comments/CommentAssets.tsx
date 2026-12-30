import { PopupDialog } from '../viewer-popup/Popup.js';
import { useEffect, useState, type RefObject } from 'react';
import { Alert, Box, Button, Chip, DialogContent, DialogTitle, ListItemButton, Stack, TextField, Typography } from '@mui/material';
import { BOOK_COMMENT_LIMIT, LIBRARY_BOARD, LIBRARY_COMMENTS_PATH, bookCommentImageUrl } from '../../../common/protocol/book-comments/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { foldersApi } from '../../api/folders.js';
import { withCoverVersion } from '../../api/covers.js';
import type { bookCommentsModel } from './model.js';
import { COMMENT as R } from './resource.js';

const labels = { reference: R.REFERENCE, clip: R.CLIP, comment: R.QUOTE, book: R.COVER };
type Kind = keyof typeof labels;
type Asset = { folder: string; filename: string; path?: string; page?: number; id?: string;
  body?: string; image?: string; library?: boolean };

function source(kind: Kind, item: Asset) {
  if (kind === 'clip') return '/api/bookmark-assets/' + item.path;
  if (kind === 'comment') return item.image && bookCommentImageUrl(item.library ? LIBRARY_BOARD : item, item.id!, item.image);
  return withCoverVersion(foldersApi.localThumbnailUrl(item.folder, item.filename), item.folder, item.filename);
}

export function CommentAssets({ model, bodyInput }: {
  model: typeof bookCommentsModel; bodyInput: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t } = usePdfitI18n();
  const [kind, setKind] = useState<Kind>();
  const [q, search] = useState('');
  const [rows, setRows] = useState<Asset[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!kind) return;
    const controller = new AbortController();
    setRows(undefined);
    setError(false);
    const timer = setTimeout(async () => {
      try {
        const query = new URLSearchParams({ kind: kind === 'reference' ? 'book' : kind, q });
        const response = await fetch(LIBRARY_COMMENTS_PATH + '/assets?' + query, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const items = await response.json();
        if (!controller.signal.aborted) setRows(items);
      } catch { if (!controller.signal.aborted) setError(true); }
    }, 200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [kind, q]);

  async function select(kind: Kind, item: Asset) {
    const input = bodyInput.current;
    if (!input || busy) return;
    setBusy(true);
    setError(false);
    try {
      if (kind === 'reference') model.setDraftBook({ folder: item.folder, filename: item.filename });
      else if (kind === 'comment' && item.body?.trim()) {
        const quote = (input.value ? '\n\n' : '') + item.body.split('\n').map(line => '> ' + line).join('\n') + '\n\n';
        if (input.value.length + quote.length > BOOK_COMMENT_LIMIT) throw new Error();
        input.setRangeText(quote, input.value.length, input.value.length, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        const url = source(kind, item);
        if (!url) throw new Error();
        const response = await fetch(url);
        if (!response.ok || response.status === 202) throw new Error();
        const blob = await response.blob();
        if (input !== bodyInput.current) return;
        model.addImages([new File([blob], [t(labels[kind]), item.filename, item.page].filter(Boolean).join(' · '), { type: blob.type })]);
      }
      setKind(undefined);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  return <>
    <Stack direction="row" flexWrap="wrap" gap={.5} mt={1} alignItems="center">
      {model.draftBook && <Chip label={model.draftBook.filename} onDelete={() => model.setDraftBook(null)} disabled={model.saving} />}
      {(Object.keys(labels) as Kind[]).filter(key => key !== 'reference' || model.library).map(key =>
        <Button key={key} size="small" disabled={model.saving} onClick={() => { search(''); setKind(key); }}>{t(labels[key])}</Button>)}
    </Stack>
    {kind && <PopupDialog open fullWidth maxWidth="sm" onClose={() => { if (!busy) setKind(undefined); }}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between' }}>
        {t(labels[kind])}<Button disabled={busy} onClick={() => setKind(undefined)}>{t('close')}</Button>
      </DialogTitle>
      <DialogContent dividers>
        <TextField autoFocus fullWidth size="small" label={t('searchButton')} value={q} disabled={busy}
          inputProps={{ maxLength: 200 }} onChange={event => search(event.target.value)} sx={{ my: 1 }} />
        {error && <Alert severity="warning">{t(rows ? R.ASSET_ERROR : R.LOAD_ERROR)}</Alert>}
        {!rows && !error && t('loading')}
        {rows?.length === 0 && t(R.NO_RESULTS)}
        {rows?.map((item, index) => {
          const url = source(kind, item);
          return <ListItemButton key={index} disabled={busy} onClick={() => void select(kind, item)} sx={{ gap: 1.5, py: 1.25 }}>
            {url && <Box component="img" loading="lazy" alt="" src={url} sx={{ width: 64, height: 72, objectFit: 'contain' }} />}
            <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography variant="body2">{[item.folder, item.filename || t(R.LIBRARY), item.page].filter(Boolean).join(' / ')}</Typography>
              {item.body && <Typography variant="body2" color="text.secondary">{item.body.slice(0, 140)}</Typography>}
            </Box>
          </ListItemButton>;
        })}
      </DialogContent>
    </PopupDialog>}
  </>;
}
