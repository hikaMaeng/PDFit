import { PopupDialog } from '../viewer-popup/Popup.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import type { BookGrant } from '../../../common/protocol/book-sharing/index.js';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button, DialogActions, DialogContent, DialogTitle, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, TextField, Tooltip } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ShareOutlinedIcon from '@mui/icons-material/ShareOutlined';
import { usePdfitFrontConfig } from '../../context.js';
import { isValidPdfFilename } from '../../../common/protocol/file-rename/index.js';
import { FileRenameError, foldersApi } from '../../api/folders.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { FILE_ACTION } from './resource.js';

type Book = { folder: string; filename: string; driveFileId?: string };

function RenameDialog({ book, onClose }: { book: Book; onClose: () => void }) {
  const { t } = usePdfitI18n();
  const titleId = useId();
  const formId = useId();
  const [name, setName] = useState(book.filename);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'conflict' | 'failed' | null>(null);
  const trimmedName = name.trim();
  const newName = /\.pdf$/i.test(trimmedName) ? trimmedName : trimmedName + book.filename.slice(-4);
  const valid = isValidPdfFilename(newName);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !valid || newName === book.filename) return;
    setSaving(true);
    setError(null);
    try {
      await foldersApi.renameFile({ ...book, newName });
      onClose();
    } catch (cause) {
      setError(cause instanceof FileRenameError && cause.status === 409 ? 'conflict' : 'failed');
    } finally {
      setSaving(false);
    }
  };

  return <PopupDialog open fullWidth maxWidth="xs" aria-labelledby={titleId} onClose={saving ? undefined : onClose}>
    <DialogTitle id={titleId}>{t(FILE_ACTION.RENAME)}</DialogTitle>
    <DialogContent>
      {error && <DismissibleAlert severity="error" sx={{ mb: 2 }}>{t(error === 'conflict' ? FILE_ACTION.CONFLICT : FILE_ACTION.ERROR)}</DismissibleAlert>}
      <form id={formId} onSubmit={(event) => void submit(event)}>
        <TextField autoFocus fullWidth value={name} label={t(FILE_ACTION.NAME)} margin="dense" disabled={saving}
          error={Boolean(trimmedName) && !valid} helperText={trimmedName && !valid ? <DismissibleAlert compact>{t(FILE_ACTION.INVALID)}</DismissibleAlert> : undefined}
          onFocus={(event) => event.target.setSelectionRange(0, Math.max(0, event.target.value.length - 4))}
          onChange={(event) => { setName(event.target.value); setError(null); }} />
      </form>
    </DialogContent>
    <DialogActions>
      <Button disabled={saving} onClick={onClose}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="contained" disabled={saving || !valid || newName === book.filename}>{t('save')}</Button>
    </DialogActions>
  </PopupDialog>;
}

type BookFileActionsProps = {
  book: Book;
  disabled: boolean;
  onMove?: (folder: string, filename: string) => void;
  onDelete?: (folder: string, filename: string) => void;
};

export function BookRenameButton({ book, disabled }: Pick<BookFileActionsProps, 'book' | 'disabled'>) {
  const { t } = usePdfitI18n();
  const [renaming, setRenaming] = useState(false);
  const label = t(FILE_ACTION.RENAME);
  return <>
    <Tooltip title={label}><span>
      <IconButton aria-label={label} aria-haspopup="dialog" size="small" disabled={disabled} onClick={() => setRenaming(true)}>
        <DriveFileRenameOutlineIcon sx={{ fontSize: 18 }} />
      </IconButton>
    </span></Tooltip>
    {renaming && <RenameDialog book={book} onClose={() => setRenaming(false)} />}
  </>;
}

const operations = [
  { handler: 'onMove', label: 'moveToFolder', Icon: DriveFileMoveIcon, color: 'inherit' },
  { handler: 'onDelete', label: 'delete', Icon: DeleteOutlineIcon, color: 'error.main' },
] as const;

export function BookFileButtons(props: BookFileActionsProps) {
  const { t } = usePdfitI18n();
  return operations.map(({ handler, label, Icon, color }) => {
    const action = props[handler];
    if (!action) return null;
    return <Tooltip key={handler} title={t(label)}><span>
      <IconButton aria-label={t(label)} aria-haspopup="dialog" size="small" disabled={props.disabled}
        onClick={() => action(props.book.folder, props.book.filename)} sx={{ '&:hover, &.Mui-focusVisible': { color } }}>
        <Icon fontSize="small" />
      </IconButton>
    </span></Tooltip>;
  });
}

export default function BookFileActions(props: BookFileActionsProps) {
  const { book, disabled } = props;
  const { t } = usePdfitI18n();
  const { ShareDialog, loadBookGrants } = usePdfitFrontConfig();
  const [sharing, setSharing] = useState<BookGrant[] | null>(null);
  const [grants, setGrants] = useState<BookGrant[] | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const menuId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const canShare = Boolean(ShareDialog && !book.driveFileId);

  useEffect(() => {
    if (!anchor || !canShare) return;
    if (!loadBookGrants) { setGrants([]); return; }
    const abort = new AbortController();
    setGrants(null);
    void loadBookGrants(book.folder, book.filename, abort.signal)
      .then(rows => { if (!abort.signal.aborted) setGrants(rows); })
      .catch(() => { if (!abort.signal.aborted) setGrants('failed'); });
    return () => abort.abort();
  }, [anchor, canShare, book.folder, book.filename, loadBookGrants, attempt]);
  const [renaming, setRenaming] = useState(false);

  return <>
    <Tooltip title={t(FILE_ACTION.MENU)}>
      <span><IconButton aria-label={t(FILE_ACTION.MENU)} aria-haspopup="menu" aria-controls={anchor ? menuId : undefined}
        aria-expanded={Boolean(anchor)} disabled={disabled} onClick={(event) => { setGrants(null); setAnchor(event.currentTarget); }}>
        <MoreVertIcon fontSize="small" />
      </IconButton></span>
    </Tooltip>
    <Menu MenuListProps={{ id: menuId }} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
      <MenuItem onClick={() => { setAnchor(null); setRenaming(true); }}>
        <ListItemIcon><DriveFileRenameOutlineIcon fontSize="small" /></ListItemIcon>
        <ListItemText>{t(FILE_ACTION.RENAME)}</ListItemText>
      </MenuItem>
      {canShare && <MenuItem disabled={!grants} onClick={() => {
        if (grants === 'failed') setAttempt(value => value + 1);
        else if (grants) { setAnchor(null); setSharing(grants); }
      }}>
        <ListItemIcon><ShareOutlinedIcon fontSize="small" /></ListItemIcon>
        <ListItemText>{!grants ? t('loading') : grants === 'failed' ? t('retry')
          : t(grants.length ? FILE_ACTION.REVOKE : FILE_ACTION.SHARE)}</ListItemText>
      </MenuItem>}
      {operations.map(({ handler, label, Icon, color }) => {
        const action = props[handler];
        return action && <MenuItem key={handler} sx={{ color }} onClick={() => { setAnchor(null); action(book.folder, book.filename); }}>
          <ListItemIcon sx={color === 'inherit' ? undefined : { color: 'inherit' }}><Icon fontSize="small" /></ListItemIcon>
          <ListItemText>{t(label)}</ListItemText>
        </MenuItem>;
      })}
    </Menu>
    {sharing && ShareDialog && <ShareDialog source={{ kind: 'book', folder: book.folder, filename: book.filename }}
      grants={sharing} onClose={() => setSharing(null)} />}
    {renaming && <RenameDialog book={book} onClose={() => setRenaming(false)} />}
  </>;
}
