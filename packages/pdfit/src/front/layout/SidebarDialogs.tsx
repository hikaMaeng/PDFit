import { PopupDialog } from '../components/viewer-popup/Popup.js';
import { useEffect, useSyncExternalStore } from 'react';
import { Button, DialogActions, DialogContent, DialogTitle, Menu, MenuItem, Typography } from '@mui/material';
import type { TagSummary } from '../api/tags.js';
import type { FolderInfo } from '../api/folders.js';
import { normalizeTagFolderName, TAG_FOLDER_NAME_MAX, type TagFolder } from '../../common/protocol/tagFolders/index.js';
import { libraryFolderLabel } from '../../common/protocol/library-folder/index.js';
import { LibraryControl } from '../model/libraryControls.js';
import { localFolderParent } from '../model/libraryFoldersModel.js';
import { tagFoldersModel } from '../model/tagFoldersModel.js';
import { usePdfitFrontConfig } from '../context.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pdfitAppearancePreferenceModel } from '../model/appearancePreference.js';
import { RSC } from './resource.js';
import NameDialog from '../components/NameDialog.js';
import TagEditDialog from '../components/TagEditDialog.js';
import TagFolderEditDialog from '../components/TagFolderEditDialog.js';
import TagNoticeSnackbar from '../components/TagNoticeSnackbar.js';
import SidebarPreferencesDialog from './SidebarPreferencesDialog.js';

export type DeleteTarget = { kind: 'folder' | 'tag' | 'all_tags' | 'tag_folder'; name: string; count?: number };
export type TagMenu = { anchor: HTMLElement; tag: string };

export class SidebarDialogControls {
  readonly preferences = new LibraryControl(false);
  readonly shareTag = new LibraryControl<string | null>(null);
  readonly editTag = new LibraryControl<(TagSummary & { id: string }) | null>(null);
  readonly tagFolderMenu = new LibraryControl<TagMenu | null>(null);
  readonly error = new LibraryControl<string | null>(null);
  readonly createTagFolder = new LibraryControl(false);
  readonly editTagFolder = new LibraryControl<TagFolder | null>(null);
  readonly createFolder = new LibraryControl(false);
  readonly rename = new LibraryControl<FolderInfo | null>(null);
  readonly remove = new LibraryControl<DeleteTarget | null>(null);
}

function useControl<T>(control: LibraryControl<T>) {
  return useSyncExternalStore(control.subscribe, control.read, control.read);
}

const noopSubscribe = (_listener: () => void) => () => undefined;
const zeroVersion = () => 0;

export function SidebarDialogs({ controls, tagFolderMenuId, sidebarAccent, onCreate, onCreateTagFolder,
  onRename, onDelete, onAssign, onReveal }: {
  controls: SidebarDialogControls;
  tagFolderMenuId: string;
  sidebarAccent: string;
  onCreate: (name: string) => Promise<void>;
  onCreateTagFolder: (name: string) => Promise<void>;
  onRename: (folder: FolderInfo, name: string) => Promise<void>;
  onDelete: (target: DeleteTarget) => Promise<void>;
  onAssign: (folder: string, tag: string) => void;
  onReveal: () => void;
}) {
  const { t, ui } = usePdfitI18n();
  const { ShareDialog, languagePreference } = usePdfitFrontConfig();
  useSyncExternalStore(
    languagePreference?.model.subscribe ?? noopSubscribe,
    languagePreference?.model.getVersion ?? zeroVersion,
    languagePreference?.model.getVersion ?? zeroVersion,
  );
  const selectedLanguage = languagePreference?.model.language;
  const colorMode = pdfitAppearancePreferenceModel.mode;
  const tagFolders = tagFoldersModel.list();
  const preferencesOpen = useControl(controls.preferences);
  const shareTag = useControl(controls.shareTag);
  const editTag = useControl(controls.editTag);
  const tagFolderMenu = useControl(controls.tagFolderMenu);
  const sidebarError = useControl(controls.error);
  const tagFolderDialogOpen = useControl(controls.createTagFolder);
  const editTagFolder = useControl(controls.editTagFolder);
  const dialogOpen = useControl(controls.createFolder);
  const renameTarget = useControl(controls.rename);
  const confirmDelete = useControl(controls.remove);
  useEffect(() => { if (!dialogOpen) onReveal(); }, [dialogOpen, onReveal]);
  return (
    <>
      {editTag && <TagEditDialog tag={editTag} onClose={() => controls.editTag.set(null)}
        onShare={ShareDialog && editTag.bookCount > 0 ? () => { controls.shareTag.set(editTag.name); controls.editTag.set(null); } : undefined} />}
      {shareTag && ShareDialog && <ShareDialog source={{ kind: 'tag', tag: shareTag }} onClose={() => controls.shareTag.set(null)} />}
      {editTagFolder && <TagFolderEditDialog folder={editTagFolder} defaultColor={sidebarAccent} onClose={() => controls.editTagFolder.set(null)} />}

      <Menu
        anchorEl={tagFolderMenu?.anchor}
        open={tagFolderMenu !== null}
        onClose={() => controls.tagFolderMenu.set(null)}
        MenuListProps={{ id: tagFolderMenuId, 'aria-label': t(RSC.SIDEBAR_TAGFOLDER_MOVE_BUTTON) }}
        PaperProps={{ sx: { maxHeight: 320, maxWidth: 'min(320px, calc(100vw - 32px))' } }}
      >
        {tagFolders.length === 0
          ? <MenuItem disabled>{t(RSC.SIDEBAR_TAGFOLDER_NOFOLDERS_MESSAGE)}</MenuItem>
          : tagFolders.map((folder) => (
            <MenuItem
              key={folder.name}
              onClick={() => {
                if (!tagFolderMenu) return;
                controls.tagFolderMenu.set(null);
                onAssign(folder.name, tagFolderMenu.tag);
              }}
            >
              <Typography noWrap variant="body2" translate="no">{folder.name}</Typography>
            </MenuItem>
          ))}
      </Menu>
      <TagNoticeSnackbar
        notice={sidebarError ? { severity: 'error', message: sidebarError } : null}
        onClose={() => controls.error.set(null)}
      />

      <SidebarPreferencesDialog
        open={preferencesOpen}
        onClose={() => controls.preferences.set(false)}
        t={t}
        colorMode={colorMode}
        onColorModeChange={(value) => pdfitAppearancePreferenceModel.setMode(value)}
        language={languagePreference && selectedLanguage ? {
          value: selectedLanguage,
          labels: languagePreference.labels(selectedLanguage),
          onChange: (value) => languagePreference.model.setLanguage(value),
        } : undefined}
      />

      {dialogOpen && <NameDialog title={t('createFolder')} label={t('folderName')} submitLabel={t('create')}
        pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')}
        onSubmit={onCreate} onClose={() => controls.createFolder.set(false)} />}
      {tagFolderDialogOpen && <NameDialog title={t('createTagFolder')} label={t('tagFolderName')} submitLabel={t('create')}
        pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')} normalize={normalizeTagFolderName} maxLength={TAG_FOLDER_NAME_MAX}
        testId="create-tag-folder-dialog" inputTestId="create-tag-folder-input" submitTestId="create-tag-folder-save"
        onSubmit={onCreateTagFolder} onClose={() => controls.createTagFolder.set(false)} />}
      {renameTarget && <NameDialog key={renameTarget.name} title={t('renameFolder')} label={t('folderName')} submitLabel={t('save')}
        pendingLabel={t('renaming')} fallbackError={ui('폴더 이름을 변경하지 못했습니다.')} initialValue={localFolderParent(renameTarget) ? libraryFolderLabel(renameTarget.name) : renameTarget.name}
        inputTestId="rename-folder-input" submitTestId="rename-folder-save"
        onSubmit={name => onRename(renameTarget, name)} onClose={() => controls.rename.set(null)} />}
      <PopupDialog open={!!confirmDelete} onClose={() => controls.remove.set(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
        <DialogContent>
          <Typography translate="no" sx={{ whiteSpace: confirmDelete?.kind === 'all_tags' ? 'pre-line' : 'normal' }}>
            {confirmDelete?.kind === 'folder'
              ? t('deleteFolderQuestion', { name: confirmDelete.name })
              : confirmDelete?.kind === 'tag_folder'
                ? t('deleteTagFolderQuestion', { name: confirmDelete.name })
              : confirmDelete?.kind === 'all_tags'
                ? t('deleteAllTagsQuestion', { count: confirmDelete.count ?? 0 })
                : t('deleteTagQuestion', { name: confirmDelete?.name ?? '', count: confirmDelete?.count ?? 0 })}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="error" onClick={() => controls.remove.set(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" sx={{ bgcolor: "error.dark", "&:hover": { bgcolor: "error.main" } }} onClick={() => confirmDelete && void onDelete(confirmDelete)}>{t('delete')}</Button>
        </DialogActions>
      </PopupDialog>
    </>
  );
}
