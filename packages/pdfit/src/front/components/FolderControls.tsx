import { memo, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, Button, IconButton, InputAdornment, LinearProgress, TextField, Typography } from '@mui/material';
import ClearIcon from '@mui/icons-material/Clear';
import SearchIcon from '@mui/icons-material/Search';
import FindInPageOutlinedIcon from '@mui/icons-material/FindInPageOutlined';
import type { PdfInfo } from '../api/folders.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import type { folderResults, LibraryControl, UploadProgress } from '../model/libraryControls.js';
import LibraryBookCollection, { libraryRowKeys } from './LibraryBookCollection.js';
import PdfListHeader from './PdfListHeader.js';

type Results = ReturnType<typeof folderResults>;

export function FolderSearch({ query }: { query: LibraryControl<string> }) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(() => query.read().length > 0);
  const draft = useSyncExternalStore(query.subscribe, query.read, query.read);
  const close = () => { query.set(''); setOpen(false); };
  if (!open) return <Button data-testid="pdf-search-button" size="small" startIcon={<SearchIcon />}
    onClick={() => setOpen(true)} sx={{ flexShrink: 0 }}>{t('searchPdfs')}</Button>;
  return <TextField autoFocus onKeyDown={event => { if (event.key === 'Escape') close(); }}
    value={draft} onChange={event => query.set(event.target.value)} placeholder={t('searchPdfs')} size="small"
    inputProps={{ 'aria-label': t('searchPdfs'), 'data-testid': 'pdf-search-input' }} InputProps={{
      startAdornment: <InputAdornment position="start"><SearchIcon sx={{ fontSize: 19, color: 'text.secondary' }} /></InputAdornment>,
      endAdornment: <InputAdornment position="end" sx={{ gap: 0.25 }}>
        <IconButton aria-label={t('closeSearch')} size="small" onClick={close} edge="end">
          <ClearIcon sx={{ fontSize: 17 }} />
        </IconButton>
      </InputAdornment>,
    }}
    sx={{ flex: '1 1 240px', width: { xs: '100%', sm: 'auto' }, minWidth: { sm: 210 }, maxWidth: { xs: 'none', sm: 360 },
      '& .MuiOutlinedInput-root': { height: 32, bgcolor: 'background.paper' } }} />;
}

export function FolderListHeader({ results }: { results: Results }) {
  const visible = useSyncExternalStore(results.subscribe, results.hasRows, results.hasRows);
  return visible ? <PdfListHeader /> : null;
}

export const FolderRows = memo(function FolderRows({ results, view, folderName, renderItem }: {
  results: Results;
  view: 'list' | 'covers';
  folderName: string;
  renderItem: (file: PdfInfo, key: string) => ReactNode;
}) {
  const { t } = usePdfitI18n();
  const files = useSyncExternalStore(results.subscribe, results.read, results.read);
  const keys = useMemo(() => libraryRowKeys(files, file => file.driveFileId || file.name), [files]);
  if (!files.length) return <Box data-testid="pdf-search-empty" sx={{ py: 8, textAlign: 'center' }}>
    <FindInPageOutlinedIcon sx={{ fontSize: 44, color: 'text.disabled', mb: 1 }} />
    <Typography color="text.secondary">{t('noPdfSearchResults')}</Typography>
    <Button startIcon={<ClearIcon />} onClick={results.clear} sx={{ mt: 1.5 }}>{t('clearPdfSearch')}</Button>
  </Box>;
  return <LibraryBookCollection view={view} resetKey={folderName} items={files}
    renderItem={(file, index) => renderItem(file, keys[index])} />;
});

export function FolderUploadProgress({ progress }: { progress: UploadProgress }) {
  const { t } = usePdfitI18n();
  const phase = useSyncExternalStore(progress.phase.subscribe, progress.phase.read, progress.phase.read);
  const percent = useSyncExternalStore(progress.percent.subscribe, progress.percent.read, progress.percent.read);
  return <Box sx={{ mt: 2 }}>
    <LinearProgress variant="determinate" value={percent} />
    <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
      {phase === 'uploading' ? t('transferringFiles') : phase === 'indexing' ? t('indexingMetadata') : t('refreshingList')}
      {percent}%
    </Typography>
  </Box>;
}
