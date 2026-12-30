import { PopupDialog } from '@pdfit/pdfit/client/shared';

import { Fragment, memo, useEffect, useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import {
  Alert, Box, Button, DialogActions, DialogContent, DialogTitle, IconButton, List,
  ListItem, ListItemButton, ListItemIcon, ListItemText, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import AddToDriveIcon from '@mui/icons-material/AddToDrive';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloudOutlinedIcon from '@mui/icons-material/CloudOutlined';
import CreateNewFolderOutlinedIcon from '@mui/icons-material/CreateNewFolderOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderOpenOutlinedIcon from '@mui/icons-material/FolderOpenOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { SidebarFolderSection, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { driveBookCollections, parseDriveBookCollection, type DriveAccount, type DriveMount } from '@pdfit/pdfit/common/protocol/free-drive';
import { freeDriveFolderHref as folderPath, freeDriveFolderModel, freeDriveLibrary } from '@pdfit/pdfit/front/model/freeDriveModel';
import FreeDriveFolder from '@pdfit/pdfit/front/pages/FreeDriveFolder';
import { driveName, driveText } from './resource';

const drivePath = '/drive';

function useDriveSnapshot<T>(read: () => T) {
  const result = useSyncExternalStore(freeDriveLibrary.events.subscribe, read);
  useEffect(() => freeDriveLibrary.initialize(), []);
  return result;
}

function useLibrary() {
  const { events } = freeDriveLibrary;
  useSyncExternalStore(events.subscribe, events.version);
  useEffect(() => freeDriveLibrary.initialize(), []);
  return freeDriveLibrary;
}

function useFolder(path: string) {
  const model = freeDriveFolderModel(path);
  useSyncExternalStore(model.events.subscribe, model.events.version);
  useEffect(() => { void model.load(); }, [model]);
  return model;
}

function DriveError({ status }: { status: number | null }) {
  const { language } = usePdfitI18n();
  if (status === null) return null;
  const key = status === 409 || status === 401 ? 'reconnect' : status === 410 ? 'expired' : status >= 500 ? 'unavailable' : 'failed';
  return <Alert severity="error">{driveText(language, key)}</Alert>;
}

function DriveSectionAction({ label, to, onNavigate, children }: {
  label: string; to: string; onNavigate: () => void; children: ReactNode;
}) {
  return <Tooltip title={label} placement="right" arrow>
    <IconButton component={Link} to={to} size="small" aria-label={label}
      onClick={onNavigate} sx={{ p: 0.25, color: 'inherit', '& .MuiSvgIcon-root': { fontSize: 16 } }}>
      {children}
    </IconButton>
  </Tooltip>;
}

interface DriveSidebarStyles {
  onNavigate: () => void;
  folderSx: SxProps<Theme>;
  subfolderSx: SxProps<Theme>;
}

export function DriveSidebarSections(styles: DriveSidebarStyles) {
  const state = useDriveSnapshot(() => freeDriveLibrary.state);
  const { language } = usePdfitI18n();
  if (!state?.accounts.length) {
    return <SidebarFolderSection label={driveName} icon={<AddToDriveIcon sx={{ fontSize: 18, color: 'primary.main' }} />}
      actions={<DriveSectionAction to={drivePath} label={driveText(language, 'add')} onNavigate={styles.onNavigate}>
        <AddToDriveIcon />
      </DriveSectionAction>} />;
  }
  return state.accounts.map((account) => <DriveAccountSection key={account.id} account={account}
    mounts={freeDriveLibrary.mountsFor(account.id)} {...styles} />);
}

const DriveAccountSection = memo(function DriveAccountSection({ account, mounts, onNavigate, folderSx, subfolderSx }: DriveSidebarStyles & {
  account: DriveAccount;
  mounts: readonly DriveMount[];
}) {
  const { language } = usePdfitI18n();
  const { pathname, search } = useLocation();
  const activeRoute = mounts.some((mount) => pathname === folderPath(mount.id)) ? pathname + search : undefined;
  const [open, setOpen] = useState(true);
  useEffect(() => { if (activeRoute) setOpen(true); }, [activeRoute]);
  const folderId = new URLSearchParams(search).get('folder');
  const singleRoot = mounts.length === 1 && mounts[0].folders.length > 0 ? mounts[0] : undefined;
  const accountQuery = new URLSearchParams({ account: account.id });
  const manageHref = `${drivePath}?${accountQuery}`;
  const addFolderHref = `${manageHref}&add=folder`;
  return <SidebarFolderSection label={account.email} ariaLabel={`${driveName} (${account.email})`} testId="lnb-drive-section" open={open}
    onToggle={() => setOpen((value) => !value)}
    icon={<AddToDriveIcon sx={{ fontSize: 18, color: 'primary.main' }} />}
    actions={<>
      {singleRoot && <DriveSectionAction label={singleRoot.name} to={folderPath(singleRoot.id)} onNavigate={onNavigate}>
        <FolderOpenOutlinedIcon />
      </DriveSectionAction>}
      <DriveSectionAction label={driveText(language, 'addFolder')} to={addFolderHref} onNavigate={onNavigate}>
        <CreateNewFolderOutlinedIcon />
      </DriveSectionAction>
      <DriveSectionAction label={driveText(language, 'manage')} to={manageHref} onNavigate={onNavigate}>
        <SettingsOutlinedIcon />
      </DriveSectionAction>
    </>}>
    {mounts.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 3, py: 0.5 }}>
      {driveText(language, 'empty')}
    </Typography>}
    <List dense disablePadding data-testid="lnb-drive-folders">
    {mounts.map((mount) => {
      const href = folderPath(mount.id);
      const mountRoute = pathname === href ? activeRoute : undefined;
      const selected = mountRoute ? folderId : null;
      const rows = mount.folders.map((folder) => (
        <DriveSidebarRow key={folder.id} name={folder.name} href={folderPath(mount.id, folder.id)}
          sx={singleRoot ? folderSx : subfolderSx} indentChildren={!singleRoot}
          current={selected === folder.id}
          activeRoute={selected && (selected === folder.id || folder.children.some((child) => child.id === selected)) ? mountRoute : undefined}
          onNavigate={onNavigate}>
          {folder.children.length > 0 && folder.children.map((child) => (
            <DriveSidebarRow key={child.id} name={child.name} href={folderPath(mount.id, child.id)} sx={subfolderSx}
              current={selected === child.id} onNavigate={onNavigate} />
          ))}
        </DriveSidebarRow>
      ));
      if (singleRoot) return <Fragment key={mount.id}>{rows}</Fragment>;
      return <DriveSidebarRow key={mount.id} name={mount.name} href={href} sx={folderSx}
        current={Boolean(mountRoute) && (!selected || selected === mount.rootFolderId)}
        activeRoute={mountRoute} onNavigate={onNavigate}>
        {rows.length > 0 && rows}
      </DriveSidebarRow>;
    })}
    </List>
  </SidebarFolderSection>;
});

function DriveSidebarRow({ name, href, sx, current, activeRoute, onNavigate, children, indentChildren = false }: {
  name: string;
  href: string;
  sx: SxProps<Theme>;
  current: boolean;
  activeRoute?: string;
  onNavigate: () => void;
  children?: ReactNode;
  indentChildren?: boolean;
}) {
  const listId = useId();
  const [expanded, setExpanded] = useState(Boolean(activeRoute));
  useEffect(() => { if (activeRoute) setExpanded(true); }, [activeRoute]);
  return <ListItem disablePadding sx={{ display: 'block' }}>
    <Box sx={{ display: 'flex', alignItems: 'center' }}>
      <ListItemButton component={Link} to={href} onClick={onNavigate} selected={current} aria-current={current ? 'page' : undefined}
        sx={sx} title={name}>
        <ListItemText disableTypography primary={<Typography noWrap variant="body2" translate="no" sx={{ fontSize: '0.8rem' }}>{name}</Typography>} />
      </ListItemButton>
      {children && <IconButton size="small" aria-label={name} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded((value) => !value)} sx={{ flexShrink: 0, marginInlineEnd: 1 }}>
        {expanded ? <ExpandMoreIcon sx={{ fontSize: 16 }} /> : <ChevronRightIcon sx={(theme) => ({
          fontSize: 16, transform: theme.direction === 'rtl' ? 'scaleX(-1)' : undefined,
        })} />}
      </IconButton>}
    </Box>
    {children && <List id={listId} hidden={!expanded} dense disablePadding sx={{ paddingInlineStart: indentChildren ? 2 : 0 }}>{children}</List>}
  </ListItem>;
}

function DriveFolderPicker({ accountId }: { accountId: string }) {
  const { language, t } = usePdfitI18n();
  const listing = useFolder('/accounts/' + accountId + '/folders');
  return <Stack spacing={1} sx={{ alignItems: 'flex-start', mt: 1 }}>
    <DriveError status={listing.error} />
    {listing.loading && <Typography role="status">{t('loading')}</Typography>}
    {listing.page?.entries.length === 0 && <Typography>{driveText(language, 'empty')}</Typography>}
    {Boolean(listing.page?.entries.length) && <List dense disablePadding sx={{ width: '100%', maxHeight: '18rem', overflowY: 'auto' }}>
      {listing.page?.entries.map((folder) => <ListItem key={folder.id} disablePadding secondaryAction={
        <Button size="small" onClick={() => void freeDriveLibrary.attach(accountId, folder.id)}>
          {driveText(language, 'addFolder')}
        </Button>
      } sx={{ pr: 21 }}>
        <ListItemIcon sx={{ minWidth: 32 }}><FolderOpenOutlinedIcon /></ListItemIcon>
        <ListItemText primary={folder.name} />
      </ListItem>)}
    </List>}
    {listing.page?.nextPageToken && <Button onClick={() => void listing.load(true)} disabled={listing.loading}>{driveText(language, 'more')}</Button>}
  </Stack>;
}

const AccountFolders = memo(function AccountFolders({ account, mounts, onDisconnect, focusFolderEntry }: {
  account: DriveAccount; mounts: readonly DriveMount[]; onDisconnect: (account: DriveAccount) => void; focusFolderEntry: boolean;
}) {
  const { language } = usePdfitI18n();
  const label = (key: Parameters<typeof driveText>[1]) => driveText(language, key);
  const [browsing, setBrowsing] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get('folder');
    if (typeof value === 'string' && value.trim()) void freeDriveLibrary.attach(account.id, value.trim(), () => form.reset());
  };
  return <Box component="section" aria-label={account.email} sx={{ borderTop: 1, borderColor: 'divider', py: 2 }}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
      <Typography component="h2" variant="subtitle1" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>{account.email}</Typography>
      <Button size="small" color="error" onClick={() => onDisconnect(account)}>{label('disconnect')}</Button>
    </Stack>
    <Stack component="form" onSubmit={submit} gap={1} direction={{ xs: 'column', sm: 'row' }} sx={{ mt: 1 }}>
      <TextField key={String(focusFolderEntry)} autoFocus={focusFolderEntry} id={'drive-reference-' + account.id}
        name="folder" label={label('folderLink')} required fullWidth size="small" />
      <Button type="submit" variant="outlined" sx={{ flexShrink: 0 }}>{label('addFolder')}</Button>
    </Stack>
    <Button size="small" sx={{ mt: 1 }} aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>{label('browse')}</Button>
    {browsing && <DriveFolderPicker accountId={account.id} />}
    {Boolean(mounts?.length) && <List dense disablePadding sx={{ mt: 1 }}>
      {mounts?.map((mount) => <ListItem key={mount.id} disableGutters secondaryAction={
        <Button size="small" onClick={() => void freeDriveLibrary.remove('mounts', mount.id)}>{label('detach')}</Button>
      } sx={{ pr: 21 }}>
        <ListItemIcon sx={{ minWidth: 32 }}><CloudOutlinedIcon /></ListItemIcon>
        <ListItemText primary={<Link to={folderPath(mount.id)}>{mount.name}</Link>} />
      </ListItem>)}
    </List>}
  </Box>;
});

export function DriveLibrary() {
  const { language, t } = usePdfitI18n();
  const [search] = useSearchParams();
  const label = (key: Parameters<typeof driveText>[1]) => driveText(language, key);
  const model = useLibrary();
  const { state, waiting, busy, authorizationUrl, error } = model;
  const [disconnect, setDisconnect] = useState<DriveAccount | null>(null);
  const accounts = state?.accounts ?? [];
  const requestedAccount = accounts.find((account) => account.id === search.get('account'));
  const orderedAccounts = requestedAccount ? [requestedAccount, ...accounts.filter((account) => account !== requestedAccount)] : accounts;

  const connect = () => {
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    void model.connect((url) => { if (popup && !popup.closed) popup.location.replace(url); })
      .finally(() => { if (!model.authorizationUrl) popup?.close(); });
  };

  return <Stack spacing={2} sx={{ p: { xs: 1, sm: 2 }, maxWidth: 960 }}>
    <Typography variant="h5" component="h1">{label('add')}</Typography>
    {Boolean(state?.mounts.length) && <Stack direction="row" gap={1} flexWrap="wrap">
      {driveBookCollections.map((collection) => <Button key={collection} component={Link}
        to={collection === 'tags' ? '/tag-index' : `${drivePath}/library?collection=${collection}`}>
        {t(collection)}
      </Button>)}
    </Stack>}
    <Stack direction="row" gap={1} flexWrap="wrap">
      <Button startIcon={<AddToDriveIcon />} variant="contained" onClick={connect} disabled={busy || waiting}>{label('connect')}</Button>
      {waiting && <Button disabled={busy} onClick={() => model.cancel()}>{t('cancel')}</Button>}
    </Stack>
    {waiting && <>
      <Typography role="status">{label('waiting')}</Typography>
      {authorizationUrl && <Box><Button href={authorizationUrl} rel="noreferrer" target="_blank">{label('signIn')}</Button></Box>}
    </>}
    <DriveError status={error} />
    {state === null && error === null && <Typography role="status">{t('loading')}</Typography>}
    {orderedAccounts.length > 0 && <Stack component="fieldset" disabled={busy} sx={{ border: 0, p: 0, minWidth: 0 }}>
      {orderedAccounts.map(account => <AccountFolders key={account.id} account={account} mounts={model.mountsFor(account.id)}
        onDisconnect={setDisconnect} focusFolderEntry={account === requestedAccount && search.get('add') === 'folder'} />)}
    </Stack>}
    <PopupDialog open={disconnect !== null} onClose={() => setDisconnect(null)} aria-labelledby="drive-disconnect-title">
      <DialogTitle id="drive-disconnect-title">{label('disconnect')}</DialogTitle>
      <DialogContent>
        <Typography>{disconnect?.email}</Typography>
        <Typography>{label('confirmDisconnect')}</Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setDisconnect(null)}>{t('cancel')}</Button>
        <Button color="error" onClick={() => {
          if (disconnect) void model.remove('accounts', disconnect.id);
          setDisconnect(null);
        }}>{label('disconnect')}</Button>
      </DialogActions>
    </PopupDialog>
  </Stack>;
}

export function DriveBookCollection() {
  const [search] = useSearchParams();
  const collection = parseDriveBookCollection(search.get('collection')) ?? 'favorites';
  return <FreeDriveFolder key={collection} collection={collection} mountName={driveName} renderError={(status) => <DriveError status={status} />} />;
}

export function DriveMountedFolder() {
  const { mountId = '' } = useParams<{ mountId: string }>();
  const [search] = useSearchParams();
  const folderId = search.get('folder');
  const { language } = usePdfitI18n();
  const name = useDriveSnapshot(() => freeDriveLibrary.state?.mounts.find(item => item.id === mountId)?.name);
  return <FreeDriveFolder key={JSON.stringify([mountId, folderId])} mountId={mountId} folderId={folderId}
    mountName={name ?? driveName} renderError={(status) => <>
      <DriveError status={status} />
      {(status === 409 || status === 401) && <Button component={Link} to={drivePath}>{driveText(language, 'connect')}</Button>}
    </>} />;
}
