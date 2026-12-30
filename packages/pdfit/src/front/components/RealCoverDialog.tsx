import { PopupDialog } from './viewer-popup/Popup.js';
import { DismissibleAlert } from './DismissibleAlert.js';
import { useRef, useState, useSyncExternalStore, type ClipboardEvent } from 'react';
import { Box, Button, CircularProgress, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { COVER_IMAGE_TYPES } from '../../common/protocol/covers/index.js';
import { coverPreviewUrl, coverQueryFromFilename, coverVersion, driveCoverIdentity, subscribeCovers } from '../api/covers.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import type { RealCoverDialogModel } from '../model/realCoverDialog.js';
import { RSC } from './real-cover/resource.js';

type Props = {
  model: RealCoverDialogModel;
  onClose: () => void;
};

export default function RealCoverDialog({ model, onClose }: Props) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const { filename, folder, searching, searched, applying, error, failedSources } = model;
  const [query, setQuery] = useState(() => coverQueryFromFilename(filename));
  const fileInput = useRef<HTMLInputElement>(null);
  const target = model.driveBook ? driveCoverIdentity(model.driveBook) : { folder, filename };
  const replaced = useSyncExternalStore(subscribeCovers, () => Boolean(coverVersion(target.folder, target.filename)), () => false);
  const busy = searching || applying;
  const candidates = [...model.local, ...model.found];

  const paste = (event: ClipboardEvent) => {
    const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    event.stopPropagation();
    void model.addImages(images, 'clipboard');
  };

  return <PopupDialog open onClose={() => { if (!model.applying) onClose(); }} onPaste={paste} fullWidth maxWidth="md" aria-labelledby="real-cover-dialog-title" data-testid="real-cover-dialog">
    <DialogTitle id="real-cover-dialog-title">{t('realCover')}</DialogTitle>
    <DialogContent dividers>
      <Typography variant="body2" color="text.secondary" translate="no" sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>{filename}</Typography>
      <Box component="form" role="search" onSubmit={(event) => { event.preventDefault(); if (!busy) void model.search(query); }} sx={{ display: 'flex', gap: 1, mb: 1.5 }}>
        <TextField size="small" fullWidth label={t('realCoverQuery')} value={query} onChange={(event) => setQuery(event.target.value)} inputProps={{ maxLength: 200, 'data-testid': 'real-cover-query' }} disabled={applying} />
        <Button type="submit" variant="contained" disabled={busy || !query.trim()} data-testid="real-cover-search" sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{t('realCoverSearch')}</Button>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2 }}>
        <Button variant="outlined" size="small" disabled={applying} onClick={() => fileInput.current?.click()}>{t(RSC.REAL_COVER_IMAGE_UPLOAD_BUTTON)}</Button>
        <input ref={fileInput} type="file" accept={COVER_IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length) void model.addImages(files, 'upload');
        }} />
        <Typography variant="body2" color="text.secondary">{t(RSC.REAL_COVER_IMAGE_PASTE_MESSAGE)}</Typography>
      </Box>
      {searching ? <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 2 }}><CircularProgress size={20} /><Typography variant="body2">{t('realCoverSearching')}</Typography></Box> : null}
      {applying ? <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 2 }}><CircularProgress size={20} /><Typography variant="body2">{t('realCoverApplying')}</Typography></Box> : null}
      {error !== null ? <DismissibleAlert severity="error" sx={{ mb: 2 }}>{t('realCoverError', { reason: error })}</DismissibleAlert> : null}
      {model.invalidImage ? <DismissibleAlert severity="warning" sx={{ mb: 2 }}>{t(RSC.REAL_COVER_IMAGE_INVALID_ALERT)}</DismissibleAlert> : null}
      {failedSources.size > 0 && searched && !applying ? <DismissibleAlert severity="warning" sx={{ mb: 2 }}>{t('realCoverFailedSources', { sources: [...failedSources].join(', ') })}</DismissibleAlert> : null}
      {searched && !applying && !error && candidates.length === 0 ? <Typography role="status" variant="body2" color="text.secondary" sx={{ py: 2 }}>{t('realCoverEmpty')}</Typography> : null}
      {candidates.length > 0 ? <Box component="ul" aria-label={t('realCover')} data-testid="real-cover-candidates" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 1.5 }}>
        {candidates.map((candidate) => {
          const local = 'file' in candidate ? candidate : null;
          const title = 'title' in candidate ? candidate.title : candidate.source === 'upload' ? candidate.file.name : t(RSC.REAL_COVER_IMAGE_CLIPBOARD_TEXT, { number: candidate.number });
          const source = local ? t(local.source === 'clipboard' ? RSC.REAL_COVER_IMAGE_CLIPBOARD_SOURCE_TEXT : RSC.REAL_COVER_IMAGE_UPLOAD_SOURCE_TEXT) : candidate.source;
          const detail = 'score' in candidate ? `${source} · ${t('realCoverMatch', { score: Math.round(candidate.score * 100) })}` : source;
          const preview = 'imageUrl' in candidate ? coverPreviewUrl(candidate.imageUrl) : candidate.preview;
          const label = t('realCoverApply', { title, source });
          return <Box component="li" key={local?.preview ?? `${candidate.source}:${preview}`} data-testid="real-cover-candidate" data-source={candidate.source} sx={{ minWidth: 0 }}>
            <Box component="button" type="button" aria-label={label} title={label} disabled={applying} onClick={async () => { if (await model.choose(candidate, title)) onClose(); }} sx={{ display: 'flex', flexDirection: 'column', gap: .5, width: '100%', p: .75, textAlign: 'left', font: 'inherit', color: 'inherit', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1, cursor: applying ? 'wait' : 'pointer', '&:hover:not(:disabled), &:focus-visible': { borderColor: 'primary.main', outline: 'none' } }}>
              <Box component="img" src={preview} alt="" loading="lazy" sx={{ display: 'block', width: '100%', aspectRatio: '3 / 4', objectFit: 'contain', bgcolor: 'action.hover' }} />
              <Typography variant="caption" sx={{ fontWeight: 700, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{title}</Typography>
              {'authors' in candidate && candidate.authors ? <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{candidate.authors}</Typography> : null}
              <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3 }}>{detail}</Typography>
            </Box>
          </Box>;
        })}
      </Box> : null}
    </DialogContent>
    <DialogActions>
      {replaced ? <Button onClick={async () => { if (await model.restore()) onClose(); }} disabled={busy} data-testid="real-cover-restore">{t('realCoverRestore')}</Button> : null}
      <Box sx={{ flex: 1 }} />
      <Button onClick={onClose} disabled={applying}>{t('close')}</Button>
    </DialogActions>
  </PopupDialog>;
}
