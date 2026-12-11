import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, TextField, ToggleButton, Tooltip, Typography } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import { FREE_DRIVE_PATH, freeDriveBookPath, freeDriveMountedFolders, type DriveBookCollection } from '../../common/protocol/free-drive/index.js';
import { compareUnicode } from '../../shared/unicodeOrder.js';
import LibraryBookCollection from '../components/LibraryBookCollection.js';
import LibraryBookItem from '../components/LibraryBookItem.js';
import LibraryFixedControls from '../components/LibraryFixedControls.js';
import { LibraryFolderTitle, LibrarySubfolders, LibraryViewToggle, type LibraryView } from '../components/LibraryFolderControls.js';
import PdfListHeader from '../components/PdfListHeader.js';
import ManualTagInput from '../components/ManualTagInput.js';
import TagChip from '../components/TagChip.js';
import TagManagementDialog from '../components/TagManagementDialog.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';
import { driveEntryKey, freeDriveFolderHref, freeDriveFolderModel } from '../model/freeDriveModel.js';

const viewKey = 'pdfit.library.view';
const noTags: string[] = [];
const noTagDetails = {};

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
  useEffect(() => {
    const refresh = () => { void model.load(); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [model]);
  const { page, error, loading } = model;
  const { t, ui } = usePdfitI18n();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [tag, setTag] = useState('');
  const [editingFileId, setEditingFileId] = useState<string>();
  const [tagInput, setTagInput] = useState('');
  const [view, setView] = useState<LibraryView>(() => localStorage.getItem(viewKey) === 'covers' ? 'covers' : 'list');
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
  const tags = [...new Set(files.flatMap((file) => file.details?.tags ?? []))].sort(compareUnicode);
  const selectedTag = tags.includes(tag) ? tag : '';
  const visible = files.filter(({ name, details }) => terms.every((term) => name.normalize('NFC').toLocaleLowerCase().includes(term))
    && (!onlyFavorites || details?.favorite) && (!selectedTag || details?.tags.includes(selectedTag)));
  const editingFile = files.find((file) => driveEntryKey(file, mountId) === editingFileId);
  const editPending = loading || Boolean(editingFileId && model.pendingBooks.has(editingFileId));
  const addTag = async (value: string) => {
    if (editingFile && value.trim() && await model.changeBook(editingFile.mountId ?? mountId, editingFile.id, { tag: value, assigned: true })) setTagInput('');
  };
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
        <LibraryViewToggle view={view} onChange={(value) => { setView(value); localStorage.setItem(viewKey, value); }} />
      </Box>}
      {visible.length > 0 && view === 'list' && <PdfListHeader />}
    </LibraryFixedControls>
    {error !== null && renderError(error)}
    {model.bookChangeFailed && !editingFile && <Alert severity="error">{t('favoriteUpdateFailed', { message: '' })}</Alert>}
    {loading && !page && <Typography role="status" sx={{ p: 2 }}>{t('loading')}</Typography>}
    <LibrarySubfolders folders={subfolders} />
    {page && !visible.length && (files.length > 0 || !subfolders.length) && <Box sx={{ py: 6, textAlign: 'center' }}>
      <DescriptionOutlinedIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
      <Typography color="text.secondary">{t(files.length > 0 ? 'noPdfSearchResults' : 'noPdfs')}</Typography>
    </Box>}
    <LibraryBookCollection view={view} resetKey={path} items={visible} renderItem={(file) => {
      const sourceMount = file.mountId ?? mountId;
      const sourceFolder = file.parentId ?? folderId;
      const sourceFolderName = file.parentName ?? title;
      const key = driveEntryKey(file, mountId);
      const resourcePath = encodeURIComponent(sourceMount) + '/' + encodeURIComponent(file.id);
      const query = new URLSearchParams({ name: file.name, folderName: sourceFolderName });
      if (sourceFolder) query.set('folder', sourceFolder);
      const viewerHref = '/viewer/drive/' + resourcePath + '?' + query;
      const details = file.details;
      const thumbnailUrl = accountScopedResourceUrl(FREE_DRIVE_PATH + freeDriveBookPath(sourceMount, file.id) + '/cover?revision='
        + encodeURIComponent(JSON.stringify([file.modifiedAt, file.size])));
      const clipCount = details?.clipCount ?? 0;
      return <LibraryBookItem key={key} view={view} folder={sourceFolderName} filename={file.name}
        size={file.size} modifiedAt={file.modifiedAt} driveFileId={file.id}
        tags={details?.tags ?? noTags} tagColors={noTagDetails} tagIcons={noTagDetails}
        onManageTags={() => { setTagInput(''); setEditingFileId(key); }}
        readOnlySource={{
          url: FREE_DRIVE_PATH + '/mounts/' + encodeURIComponent(sourceMount) + '/pdf/' + encodeURIComponent(file.id),
          viewerHref: accountScopedResourceUrl(viewerHref), thumbnailUrl,
          commentBook: { folder: sourceMount, filename: file.name, driveFileId: file.id, freeDrive: true },
          favorite: {
            value: details?.favorite ?? false, disabled: loading || model.pendingBooks.has(key),
            toggle: () => { void model.changeBook(sourceMount, file.id, { favorite: !details?.favorite }); },
          },
          clipButton: <Tooltip title={t('bookClipCount', { count: clipCount })}>
            <IconButton href={accountScopedResourceUrl(viewerHref + '&clips=1')} target="_blank" rel="noopener" size="small"
              aria-label={t('viewBookmarks')} sx={{ color: 'primary.main', pointerEvents: 'auto' }}>
              <AttachFileIcon fontSize="small" />
            </IconButton>
          </Tooltip>,
          onSelectTag: setTag,
        }} />;
    }} />
    {editingFile && <TagManagementDialog open onClose={() => { if (!editPending) setEditingFileId(undefined); }}>
      <DialogTitle>{t('manageTags')}</DialogTitle>
      <DialogContent>
        {model.bookChangeFailed && <Alert severity="error">{t('tag.editor.failed.alert')}</Alert>}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: .5, mb: 1 }}>
          {editingFile.details?.tags.map((name) => <TagChip key={name} tag={name} disabled={editPending}
            onDelete={() => void model.changeBook(editingFile.mountId ?? mountId, editingFile.id, { tag: name, assigned: false })} />)}
        </Box>
        <ManualTagInput tags={tags} assignedTags={editingFile.details?.tags} value={tagInput} disabled={editPending}
          onInputChange={setTagInput} onAdd={(name) => void addTag(name)}>
          <Button onClick={() => void addTag(tagInput)} disabled={editPending || !tagInput.trim()}>{t('addTag')}</Button>
        </ManualTagInput>
      </DialogContent>
      <DialogActions><Button onClick={() => setEditingFileId(undefined)} disabled={editPending}>{t('close')}</Button></DialogActions>
    </TagManagementDialog>}
  </Box>;
}
