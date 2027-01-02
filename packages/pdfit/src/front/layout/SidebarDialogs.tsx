import { PopupDialog } from '../components/viewer-popup/Popup.js';
import { useSyncExternalStore } from 'react';
import { Button, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { normalizeTagFolderName, TAG_FOLDER_NAME_MAX, type TagFolder } from '../../common/protocol/tagFolders/index.js';
import { tagFoldersModel } from '../model/tagFoldersModel.js';
import { LibraryControl } from '../model/libraryControls.js';
import { usePdfitFrontConfig } from '../context.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { pdfitAppearancePreferenceModel } from '../model/appearancePreference.js';
import NameDialog from '../components/NameDialog.js';
import TagFolderEditDialog from '../components/TagFolderEditDialog.js';
import TagNoticeSnackbar from '../components/TagNoticeSnackbar.js';
import SidebarPreferencesDialog from './SidebarPreferencesDialog.js';

export class SidebarDialogControls {
  readonly preferences = new LibraryControl(false);
  readonly error = new LibraryControl<string | null>(null);
  readonly createTagFolder = new LibraryControl(false);
  readonly editTagFolder = new LibraryControl<TagFolder | null>(null);
  readonly removeTagFolder = new LibraryControl<string | null>(null);
}

function useControl<T>(control: LibraryControl<T>) {
  return useSyncExternalStore(control.subscribe, control.read, control.read);
}

const noopSubscribe = (_listener: () => void) => () => undefined;
const zeroVersion = () => 0;

export function SidebarDialogs({ controls, sidebarAccent, onCreateTagFolder }: {
  controls: SidebarDialogControls;
  sidebarAccent: string;
  onCreateTagFolder: (name: string) => Promise<void>;
}) {
  const { t, ui } = usePdfitI18n();
  const { languagePreference } = usePdfitFrontConfig();
  useSyncExternalStore(
    languagePreference?.model.subscribe ?? noopSubscribe,
    languagePreference?.model.getVersion ?? zeroVersion,
    languagePreference?.model.getVersion ?? zeroVersion,
  );
  const selectedLanguage = languagePreference?.model.language;
  const colorMode = pdfitAppearancePreferenceModel.mode;
  const preferencesOpen = useControl(controls.preferences);
  const sidebarError = useControl(controls.error);
  const tagFolderDialogOpen = useControl(controls.createTagFolder);
  const editTagFolder = useControl(controls.editTagFolder);
  const removeTagFolder = useControl(controls.removeTagFolder);
  const deleteTagFolder = async () => {
    if (!removeTagFolder) return;
    controls.removeTagFolder.set(null);
    controls.error.set(null);
    try {
      await tagFoldersModel.remove(removeTagFolder);
    } catch (error) {
      controls.error.set(error instanceof Error ? error.message : ui('요청에 실패했습니다.'));
    }
  };
  return (
    <>
      {editTagFolder && <TagFolderEditDialog folder={editTagFolder} defaultColor={sidebarAccent} onClose={() => controls.editTagFolder.set(null)} />}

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

      {tagFolderDialogOpen && <NameDialog title={t('createTagFolder')} label={t('tagFolderName')} submitLabel={t('create')}
        pendingLabel={t('creating')} fallbackError={ui('요청에 실패했습니다.')} normalize={normalizeTagFolderName} maxLength={TAG_FOLDER_NAME_MAX}
        testId="create-tag-folder-dialog" inputTestId="create-tag-folder-input" submitTestId="create-tag-folder-save"
        onSubmit={onCreateTagFolder} onClose={() => controls.createTagFolder.set(false)} />}
      {removeTagFolder && <PopupDialog open onClose={() => controls.removeTagFolder.set(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('deleteConfirmation')}</DialogTitle>
        <DialogContent>
          <Typography translate="no">{t('deleteTagFolderQuestion', { name: removeTagFolder })}</Typography>
        </DialogContent>
        <DialogActions>
          <Button color="error" onClick={() => controls.removeTagFolder.set(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" sx={{ bgcolor: "error.dark", "&:hover": { bgcolor: "error.main" } }} onClick={() => void deleteTagFolder()}>{t('delete')}</Button>
        </DialogActions>
      </PopupDialog>}
    </>
  );
}
