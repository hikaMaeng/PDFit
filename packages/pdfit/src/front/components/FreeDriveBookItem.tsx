import { DismissibleAlert } from './DismissibleAlert.js';
import { useCallback, useMemo, useState } from 'react';
import { Box, Button, DialogActions, DialogContent, DialogTitle, IconButton, Tooltip } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import { FREE_DRIVE_PATH, freeDriveBookPath, freeDriveViewerHref, type DriveBookChange, type FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';
import type { TagIconName } from '../../shared/tagDetails.js';
import { tagsApi } from '../api/tags.js';
import { driveCoverIdentity } from '../api/covers.js';
import { usePdfitI18n } from '../i18n/usePdfitI18n.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';
import BookCoverReplaceButton from './BookCoverReplaceButton.js';
import LibraryBookItem from './LibraryBookItem.js';
import ManualTagInput from './ManualTagInput.js';
import TagChip from './TagChip.js';
import TagManagementDialog from './TagManagementDialog.js';

export default function FreeDriveBookItem({ book, folder, filename, tags, tagColors, tagIcons, size, modifiedAt, view, change }: {
  book: FreeDriveBookReference;
  folder: string;
  filename: string;
  tags: string[];
  tagColors: Record<string, string>;
  tagIcons: Record<string, TagIconName | undefined>;
  size?: number;
  modifiedAt?: string;
  view: 'list' | 'covers';
  change: (input: DriveBookChange) => Promise<unknown>;
}) {
  const { t } = usePdfitI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'tag' | 'favorite' | null>(null);
  const [options, setOptions] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const { mountId, fileId, favorite, clipCount } = book;
  const viewerHref = accountScopedResourceUrl(freeDriveViewerHref(book, folder, filename));
  const bookPath = FREE_DRIVE_PATH + freeDriveBookPath(mountId, fileId);
  const thumbnailUrl = accountScopedResourceUrl(bookPath + '/cover?revision=' + encodeURIComponent(JSON.stringify([modifiedAt, size])));

  const save = useCallback(async (value: DriveBookChange) => {
    setBusy(true);
    setError(null);
    try {
      if (await change(value) === false) throw new Error('Drive book update failed');
      if ('tag' in value) {
        if (value.assigned) setOptions((current) => current.includes(value.tag.trim()) ? current : [...current, value.tag.trim()]);
        setInput('');
      }
    } catch { setError('tag' in value ? 'tag' : 'favorite'); }
    finally { setBusy(false); }
  }, [change]);

  const source = useMemo(() => ({
    url: FREE_DRIVE_PATH + '/mounts/' + encodeURIComponent(mountId) + '/pdf/' + encodeURIComponent(fileId),
    viewerHref, thumbnailUrl,
    commentBook: { folder: mountId, filename, driveFileId: fileId, freeDrive: true as const },
    favorite: { value: favorite, disabled: busy, toggle: () => void save({ favorite: !favorite }) },
    clipButton: <Tooltip title={t('bookClipCount', { count: clipCount })}>
      <IconButton href={accountScopedResourceUrl(freeDriveViewerHref(book, folder, filename, true))} target="_blank" rel="noopener"
        size="small" aria-label={t('viewBookmarks')} sx={{ color: 'primary.main', pointerEvents: 'auto' }}>
        <AttachFileIcon fontSize="small" />
      </IconButton>
    </Tooltip>,
    coverButton: <BookCoverReplaceButton folder={folder} filename={filename} driveBook={book} />,
    coverIdentity: driveCoverIdentity(book),
  }), [book, busy, clipCount, favorite, fileId, filename, folder, mountId, save, t, thumbnailUrl, viewerHref]);

  return <>
    <LibraryBookItem view={view} folder={folder} filename={filename} size={size} modifiedAt={modifiedAt}
      driveFileId={fileId} tags={tags} tagColors={tagColors} tagIcons={tagIcons}
      onManageTags={() => {
        setInput('');
        setError(null);
        setOpen(true);
        void tagsApi.list().then(setOptions).catch(() => setOptions(tags));
      }}
      readOnlySource={source} />
    {!open && error === 'favorite' && <DismissibleAlert severity="error">{t('favoriteUpdateFailed', { message: '' })}</DismissibleAlert>}
    {open && <TagManagementDialog open onClose={() => { if (!busy) setOpen(false); }}>
      <DialogTitle>{t('manageTags')}</DialogTitle>
      <DialogContent>
        {error === 'tag' && <DismissibleAlert severity="error">{t('tag.editor.failed.alert')}</DismissibleAlert>}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: .5, mb: 1 }}>
          {tags.map((tag) => <TagChip key={tag} tag={tag} color={tagColors[tag]} glyph={tagIcons[tag]} disabled={busy}
            onDelete={() => void save({ tag, assigned: false })} />)}
        </Box>
        <ManualTagInput tags={options} assignedTags={tags} value={input} disabled={busy}
          onInputChange={setInput} onAdd={(tag) => void save({ tag, assigned: true })}>
          <Button onClick={() => void save({ tag: input, assigned: true })} disabled={busy || !input.trim()}>{t('addTag')}</Button>
        </ManualTagInput>
      </DialogContent>
      <DialogActions><Button onClick={() => setOpen(false)} disabled={busy}>{t('close')}</Button></DialogActions>
    </TagManagementDialog>}
  </>;
}
