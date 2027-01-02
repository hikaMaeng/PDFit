import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Button, DialogActions, DialogContent, DialogTitle, Menu, MenuItem, Typography } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import FolderOffOutlinedIcon from '@mui/icons-material/FolderOffOutlined';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import { useNavigate } from 'react-router-dom';
import { tagsApi, type TagSummary } from '../api/tags.js';
import TagEditDialog from '../components/TagEditDialog.js';
import { PopupDialog } from '../components/viewer-popup/Popup.js';
import { usePdfitFrontConfig } from '../context.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { folderLibraryModel } from '../model/folderLibraryModel.js';
import { tagNameFromPath } from '../model/tagDetailsEvents.js';
import { tagFoldersModel } from '../model/tagFoldersModel.js';
import { RSC } from './resource.js';

export default function TagHeaderActions({ tag, onError }: {
  tag: TagSummary;
  onError: (message: string | null) => void;
}) {
  const { t, ui } = usePdfitI18n();
  const navigate = useNavigate();
  const { navigationGuard } = usePdfitFrontConfig();
  const menuId = useId();
  const [menu, setMenu] = useState<{ anchor: HTMLElement; remove: boolean } | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  useSyncExternalStore(tagFoldersModel.subscribe, tagFoldersModel.getVersion, tagFoldersModel.getVersion);
  const folders = tagFoldersModel.list();
  const memberships = folders.filter(folder => folder.tags.includes(tag.name));
  const remove = memberships.length > 0;
  const chooseFolder = memberships.length !== 1;
  const label = remove ? t('removeTagFromFolder') : t(RSC.TAG_FOLDER_MOVE_BUTTON);
  const menuOpen = menu !== null && menu.remove === remove && chooseFolder;
  useEffect(() => {
    if (menu && !menuOpen) setMenu(null);
  }, [menu, menuOpen]);
  const current = () => tagNameFromPath(window.location.pathname) === tag.name;

  async function changeMembership(folder: string) {
    setMenu(null);
    setBusy(true);
    onError(null);
    try {
      if (remove) await tagFoldersModel.removeTag(folder, tag.name);
      else await tagFoldersModel.addTag(folder, tag.name);
    } catch {
      if (current()) onError(remove ? ui('요청에 실패했습니다.') : t(RSC.SIDEBAR_TAGFOLDER_ASSIGNFAILED_ALERT));
    } finally {
      setBusy(false);
    }
  }

  async function deleteTag() {
    setDialog(null);
    setBusy(true);
    onError(null);
    try {
      await tagsApi.delete(tag.name);
      folderLibraryModel.invalidateTags();
      void tagFoldersModel.load();
      window.dispatchEvent(new Event('tags-changed'));
      if (current()) navigate(navigationGuard?.('/') ?? '/', { replace: true });
    } catch (error) {
      if (current()) onError(error instanceof Error ? error.message : ui('요청에 실패했습니다.'));
    } finally {
      setBusy(false);
    }
  }

  return <>
    {tagFoldersModel.isAvailable() && <Button data-testid="tag-folder-action" variant="outlined" size="small"
      startIcon={remove ? <FolderOffOutlinedIcon /> : <FolderOutlinedIcon />}
      disabled={busy || !tagFoldersModel.isLoaded()} aria-haspopup={chooseFolder ? 'menu' : undefined}
      aria-controls={menuOpen ? menuId : undefined} aria-expanded={chooseFolder ? menuOpen : undefined}
      onClick={event => {
        if (chooseFolder) setMenu({ anchor: event.currentTarget, remove });
        else void changeMembership(memberships[0].name);
      }}>{label}</Button>}
    {tag.id && <Button data-testid="tag-edit" variant="outlined" size="small" startIcon={<EditOutlinedIcon />}
      disabled={busy} aria-haspopup="dialog" onClick={() => setDialog('edit')}>{t(RSC.TAG_EDITOR_TITLE_TEXT)}</Button>}
    <Button data-testid="tag-delete" variant="outlined" size="small" color="error" startIcon={<DeleteIcon />}
      disabled={busy} aria-haspopup="dialog" onClick={() => setDialog('delete')}>{t('deleteTag')}</Button>
    {menuOpen && <Menu anchorEl={menu.anchor} open onClose={() => setMenu(null)}
      MenuListProps={{ id: menuId, 'aria-label': label }}
      PaperProps={{ sx: { maxHeight: 320, maxWidth: 'min(320px, calc(100vw - 32px))' } }}>
      {!folders.length && <MenuItem disabled>{t(RSC.TAG_FOLDER_NOFOLDERS_MESSAGE)}</MenuItem>}
      {(remove ? memberships : folders).map(folder => (
        <MenuItem key={folder.id} onClick={() => void changeMembership(folder.name)}>
          <Typography noWrap variant="body2" translate="no">{folder.name}</Typography>
        </MenuItem>
      ))}
    </Menu>}
    {dialog === 'edit' && tag.id && <TagEditDialog tag={{ ...tag, id: tag.id }} onClose={() => setDialog(null)} />}
    {dialog === 'delete' && <PopupDialog open onClose={() => setDialog(null)} maxWidth="xs" fullWidth>
      <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
      <DialogContent><Typography translate="no">{t('deleteTagQuestion', { name: tag.name, count: tag.bookCount })}</Typography></DialogContent>
      <DialogActions>
        <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
        <Button color="error" variant="contained" disabled={busy} onClick={() => void deleteTag()}>{t('delete')}</Button>
      </DialogActions>
    </PopupDialog>}
  </>;
}
