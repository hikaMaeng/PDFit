import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, Button, CircularProgress, TextField, Typography } from '@mui/material';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import { FREE_DRIVE_PATH, freeDriveMountedFolders } from '../../common/protocol/free-drive/index.js';
import { compareUnicode } from '../../shared/unicodeOrder.js';
import LibraryBookCollection from '../components/LibraryBookCollection.js';
import LibraryBookItem from '../components/LibraryBookItem.js';
import LibraryFixedControls from '../components/LibraryFixedControls.js';
import { LibraryFolderTitle, LibrarySubfolders, LibraryViewToggle, type LibraryView } from '../components/LibraryFolderControls.js';
import PdfListHeader from '../components/PdfListHeader.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { freeDriveFolderHref, freeDriveFolderModel } from '../model/freeDriveModel.js';

const viewKey = 'pdfit.library.view';
const noTags: string[] = [];
const noTagDetails = {};

export default function FreeDriveFolder({ mountId, folderId, mountName, renderError }: {
  mountId: string;
  folderId: string | null;
  mountName: string;
  renderError: (status: number) => ReactNode;
}) {
  const path = freeDriveMountedFolders.forMount(mountId) + (folderId ? '?' + new URLSearchParams({ folder: folderId }) : '');
  const model = freeDriveFolderModel(path);
  useSyncExternalStore(model.events.subscribe, model.events.version);
  useEffect(() => { void model.load(); }, [model]);
  const { page, error, loading } = model;
  const { t } = usePdfitI18n();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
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
  const visible = files.filter(({ name }) => terms.every((term) => name.normalize('NFC').toLocaleLowerCase().includes(term)));
  const title = page?.name ?? mountName;

  return <Box aria-busy={loading} sx={{ minHeight: 'calc(100vh - 96px)' }}>
    <Box sx={{ px: 1, mb: 0.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
      <LibraryFolderTitle name={title} parent={page?.parentId ? {
        name: page.parentName ?? mountName, href: freeDriveFolderHref(mountId, page.parentId),
      } : undefined} />
      {searchOpen ? <TextField autoFocus size="small" placeholder={t('searchPdfs')} inputProps={{ 'aria-label': t('searchPdfs') }}
        value={search} onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); setSearchOpen(false); } }} />
        : <Button size="small" startIcon={<SearchIcon />} onClick={() => setSearchOpen(true)}>{t('searchPdfs')}</Button>}
      <Button data-testid="refresh-folder" variant="outlined" size="small" disabled={loading}
        startIcon={loading ? <CircularProgress size={16} color="inherit" /> : <RefreshIcon />}
        onClick={() => void model.sync()} sx={{ ml: 'auto' }}>{t('refresh')}</Button>
    </Box>
    <LibraryFixedControls>
      {files.length > 0 && <Box data-testid="folder-list-toolbar" role="toolbar" aria-label={t('bookList')}
        sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.5, mt: 2, px: 0.5, py: 0.5,
          minHeight: 44, borderTop: '1px solid', borderBottom: '1px solid', borderColor: 'divider' }}>
        <Typography data-testid="folder-document-count" variant="body2" color="text.secondary" sx={{ mx: 0.75 }}>
          {t('pdfCount', { count: files.length })}
        </Typography>
        <LibraryViewToggle view={view} onChange={(value) => { setView(value); localStorage.setItem(viewKey, value); }} />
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
    <LibraryBookCollection view={view} resetKey={path} items={visible} renderItem={(file) => {
      const resourcePath = encodeURIComponent(mountId) + '/' + encodeURIComponent(file.id);
      const query = new URLSearchParams({ name: file.name, folderName: title });
      if (folderId) query.set('folder', folderId);
      return <LibraryBookItem key={file.id} view={view} folder={title} filename={file.name}
        size={file.size} modifiedAt={file.modifiedAt} tags={noTags} tagColors={noTagDetails} tagIcons={noTagDetails}
        readOnlySource={{
          url: FREE_DRIVE_PATH + '/mounts/' + encodeURIComponent(mountId) + '/pdf/' + encodeURIComponent(file.id),
          viewerHref: '/viewer/drive/' + resourcePath + '?' + query,
        }} />;
    }} />
  </Box>;
}
