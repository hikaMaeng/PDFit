import { libraryViewPreference } from '../model/libraryViewPreference.js';
import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, Button, CircularProgress, MenuItem, TextField, ToggleButton, Typography } from '@mui/material';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import { freeDriveMountedFolders, type DriveEntry, type DriveBookCollection } from '../../common/protocol/free-drive/index.js';
import { compareUnicode } from '../../shared/unicodeOrder.js';
import LibraryBookCollection from '../components/LibraryBookCollection.js';
import FreeDriveBookItem from '../components/FreeDriveBookItem.js';
import LibraryFixedControls from '../components/LibraryFixedControls.js';
import { LibraryFolderTitle, LibrarySubfolders, LibraryViewToggle } from '../components/LibraryFolderControls.js';
import PdfListHeader from '../components/PdfListHeader.js';
import { tagsApi, type TagSummary } from '../api/tags.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { subscribeTagChanges, subscribeTagDetailsChanges } from '../model/tagDetailsEvents.js';
import { driveEntryKey, freeDriveFolderHref, freeDriveFolderModel } from '../model/freeDriveModel.js';
import { sameSnapshot } from '../model/sameSnapshot.js';

const noTags: string[] = [];

const DriveBookRow = memo(function DriveBookRow({ file, model, title, mountId, folderId, view, tagColors, tagIcons }: {
  file: DriveEntry;
  model: ReturnType<typeof freeDriveFolderModel>;
  title: string;
  mountId: string;
  folderId?: string | null;
  view: 'list' | 'covers';
  tagColors: Record<string, string>;
  tagIcons: Record<string, TagSummary['icon']>;
}) {
  const sourceMount = file.mountId ?? mountId;
  return <FreeDriveBookItem view={view} folder={file.parentName ?? title} filename={file.name}
    size={file.size} modifiedAt={file.modifiedAt} tags={file.details?.tags ?? noTags} tagColors={tagColors} tagIcons={tagIcons}
    book={{ mountId: sourceMount, fileId: file.id, folderId: file.parentId ?? folderId ?? undefined,
      favorite: file.details?.favorite ?? false, clipCount: file.details?.clipCount ?? 0 }}
    change={(input) => model.changeBook(sourceMount, file.id, input)} />;
});

export default function FreeDriveFolder({ mountId = '', folderId, collection, mountName, renderError }: {
  mountId?: string;
  folderId?: string | null;
  collection?: DriveBookCollection;
  mountName: string;
  renderError: (status: number) => ReactNode;
}) {
  const path = collection ? '/books?' + new URLSearchParams({ collection })
    : freeDriveMountedFolders.forMount(mountId) + (folderId ? '?' + new URLSearchParams({ folder: folderId }) : '');
  const model = freeDriveFolderModel(path);
  useSyncExternalStore(model.events.subscribe, model.events.version);
  const [tagSummary, setTagSummary] = useState<TagSummary[]>([]);
  useEffect(() => {
    let active = true;
    const readTags = () => { void tagsApi.listSummary().then((tags) => { if (active) setTagSummary(before => sameSnapshot(before, tags) ? before : tags); }).catch(() => {}); };
    const refresh = () => { void model.load(); readTags(); };
    refresh();
    window.addEventListener('focus', refresh);
    const stopTags = subscribeTagChanges(refresh);
    const stopDetails = subscribeTagDetailsChanges(refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); stopTags(); stopDetails(); };
  }, [model]);
  const { page, error, loading } = model;
  const { t, ui } = usePdfitI18n();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [tag, setTag] = useState('');
  useSyncExternalStore(libraryViewPreference.subscribe, libraryViewPreference.getVersion);
  const view = libraryViewPreference.view;
  const { files, subfolders } = useMemo(() => {
    const entries = [...(page?.entries ?? [])].sort((a, b) => compareUnicode(a.name, b.name));
    return {
      files: entries.filter((entry) => entry.kind === 'pdf'),
      subfolders: entries.filter((entry) => entry.kind === 'folder').map(({ id, name, pdfCount }) => ({
        name, href: freeDriveFolderHref(mountId, id), count: pdfCount,
      })),
    };
  }, [mountId, page]);
  const terms = search.normalize('NFC').trim().toLocaleLowerCase().split(/\s+/);
  const tags = useMemo(() => [...new Set(files.flatMap(file => file.details?.tags ?? []))].sort(compareUnicode), [files]);
  const selectedTag = tags.includes(tag) ? tag : '';
  const visible = files.filter(({ name, details }) => terms.every((term) => name.normalize('NFC').toLocaleLowerCase().includes(term))
    && (!onlyFavorites || details?.favorite) && (!selectedTag || details?.tags.includes(selectedTag)));
  const tagColors = useMemo(() => Object.fromEntries(tagSummary.map(({ name, color }) => [name, color])), [tagSummary]);
  const tagIcons = useMemo(() => Object.fromEntries(tagSummary.map(({ name, icon }) => [name, icon])), [tagSummary]);
  const title = collection ? t(collection) : page?.name ?? mountName;

  return <Box aria-busy={loading} sx={{ minHeight: 'calc(100vh - 96px)' }}>
    <Box sx={{ px: 1, mb: 0.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
      <LibraryFolderTitle name={title} parent={page?.parentId ? {
        name: page.parentName ?? mountName, href: freeDriveFolderHref(mountId, page.parentId),
      } : undefined} />
      {searchOpen ? <TextField autoFocus size="small" placeholder={t('searchPdfs')} inputProps={{ 'aria-label': t('searchPdfs') }}
        value={search} onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); setSearchOpen(false); } }} />
        : <Button size="small" startIcon={<SearchIcon />} onClick={() => setSearchOpen(true)}>{t('searchPdfs')}</Button>}
      <Button data-testid="refresh-folder" variant="outlined" size="small" disabled={loading || model.pendingBooks.size > 0}
        startIcon={loading ? <CircularProgress size={16} color="inherit" /> : <RefreshIcon />}
        onClick={() => void (collection ? model.load() : model.sync())} sx={{ ml: 'auto' }}>{t('refresh')}</Button>
    </Box>
    <LibraryFixedControls>
      {files.length > 0 && <Box data-testid="folder-list-toolbar" role="toolbar" aria-label={t('bookList')}
        sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.5, mt: 2, px: 0.5, py: 0.5,
          minHeight: 44, borderTop: '1px solid', borderBottom: '1px solid', borderColor: 'divider' }}>
        <Typography data-testid="folder-document-count" variant="body2" color="text.secondary" sx={{ mx: 0.75 }}>
          {t('pdfCount', { count: files.length })}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          {!collection && <ToggleButton size="small" value="favorites" selected={onlyFavorites} onChange={() => setOnlyFavorites((value) => !value)}>
            {t('favorites')}
          </ToggleButton>}
          {tags.length > 0 && <TextField select size="small" label={t('tags')} value={selectedTag} onChange={(event) => setTag(event.target.value)} sx={{ minWidth: 132 }}>
            <MenuItem value="">{ui('전체')}</MenuItem>
            {tags.map((name) => <MenuItem key={name} value={name}>{name}</MenuItem>)}
          </TextField>}
        </Box>
        <LibraryViewToggle view={view} onChange={libraryViewPreference.select} />
      </Box>}
      {visible.length > 0 && view === 'list' && <PdfListHeader />}
    </LibraryFixedControls>
    {error !== null && renderError(error)}
    {loading && !page && <Typography role="status" sx={{ p: 2 }}>{t('loading')}</Typography>}
    <LibrarySubfolders folders={subfolders} />
    {page && !visible.length && (files.length > 0 || !subfolders.length) && <Box sx={{ py: 6, textAlign: 'center' }}>
      <DescriptionOutlinedIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
      <Typography color="text.secondary">{t(files.length > 0 ? 'noPdfSearchResults' : 'noPdfs')}</Typography>
    </Box>}
    <LibraryBookCollection view={view} resetKey={path} items={visible} renderItem={file =>
      <DriveBookRow key={driveEntryKey(file, mountId)} file={file} model={model} title={title} view={view}
        mountId={mountId} folderId={folderId} tagColors={tagColors} tagIcons={tagIcons} />} />
  </Box>;
}
