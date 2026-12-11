
import { useEffect, useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List,
  ListItem, ListItemButton, ListItemIcon, ListItemText, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import AddToDriveIcon from '@mui/icons-material/AddToDrive';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloudOutlinedIcon from '@mui/icons-material/CloudOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderOpenOutlinedIcon from '@mui/icons-material/FolderOpenOutlined';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { usePdfitI18n } from '@pdfit/pdfit/client/service';
import { driveBookCollections, parseDriveBookCollection, type DriveAccount } from '@pdfit/pdfit/common/protocol/free-drive';
import { freeDriveFolderHref as folderPath, freeDriveFolderModel, freeDriveLibrary } from '@pdfit/pdfit/front/model/freeDriveModel';
import FreeDriveFolder from '@pdfit/pdfit/front/pages/FreeDriveFolder';
import { driveText } from './resource';

const drivePath = '/drive';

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

export function DriveSidebarAction({ onNavigate }: { onNavigate: () => void }) {
  const { language } = usePdfitI18n();
  const label = driveText(language, 'add');
  return <Tooltip title={label} placement="right" arrow>
    <IconButton component={Link} to={drivePath} size="small" aria-label={label}
      onClick={(event) => { event.stopPropagation(); onNavigate(); }} sx={{ p: 0.25 }}>
      <AddToDriveIcon sx={{ fontSize: 16 }} />
    </IconButton>
  </Tooltip>;
}

export function DriveSidebarFolders({ onNavigate }: { onNavigate: () => void }) {
  const { state } = useLibrary();
  const { pathname, search } = useLocation();
  if (!state?.mounts.length) return null;
  const folderId = new URLSearchParams(search).get('folder');
  return <List dense disablePadding data-testid="lnb-drive-folders" sx={{ mx: 1 }}>
    {state.mounts.map((mount) => {
      const href = folderPath(mount.id);
      const activeRoute = pathname === href ? pathname + search : undefined;
      const selected = activeRoute ? folderId : null;
      return <DriveSidebarRow key={mount.id} name={mount.name} href={href}
        account={state.accounts.find((account) => account.id === mount.accountId)?.email}
        current={Boolean(activeRoute) && (!selected || selected === mount.rootFolderId)}
        activeRoute={activeRoute} initiallyExpanded onNavigate={onNavigate}>
        {mount.folders.length > 0 && mount.folders.map((folder) => (
          <DriveSidebarRow key={folder.id} name={folder.name} href={folderPath(mount.id, folder.id)}
            current={selected === folder.id}
            activeRoute={selected && (selected === folder.id || folder.children.some((child) => child.id === selected)) ? activeRoute : undefined}
            onNavigate={onNavigate}>
            {folder.children.length > 0 && folder.children.map((child) => (
              <DriveSidebarRow key={child.id} name={child.name} href={folderPath(mount.id, child.id)}
                current={selected === child.id} onNavigate={onNavigate} />
            ))}
          </DriveSidebarRow>
        ))}
      </DriveSidebarRow>;
    })}
  </List>;
}

// The sidebar stops at two subfolder levels. See apps/pdfit/docs/usage.md#google-drive-folders.
function DriveSidebarRow({ name, href, account, current, activeRoute, initiallyExpanded = false, onNavigate, children }: {
  name: string;
  href: string;
  account?: string;
  current: boolean;
  activeRoute?: string;
  initiallyExpanded?: boolean;
  onNavigate: () => void;
  children?: ReactNode;
}) {
  const listId = useId();
  const [expanded, setExpanded] = useState(initiallyExpanded || Boolean(activeRoute));
  useEffect(() => { if (activeRoute) setExpanded(true); }, [activeRoute]);
  return <ListItem disablePadding sx={{ display: 'block' }}>
    <Box sx={{ display: 'flex', alignItems: 'center' }}>
      {children ? <IconButton size="small" aria-label={name} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded((value) => !value)} sx={{ flexShrink: 0 }}>
        {expanded ? <ExpandMoreIcon sx={{ fontSize: 16 }} /> : <ChevronRightIcon sx={(theme) => ({
          fontSize: 16, transform: theme.direction === 'rtl' ? 'scaleX(-1)' : undefined,
        })} />}
      </IconButton> : <Box aria-hidden sx={{ width: 26, flexShrink: 0 }} />}
      <ListItemButton component={Link} to={href} onClick={onNavigate} selected={current} aria-current={current ? 'page' : undefined}
        sx={{ minWidth: 0, borderRadius: 1, py: 0.5, px: 1 }} title={name}>
        <ListItemIcon sx={{ minWidth: 24 }}>
          {initiallyExpanded ? <CloudOutlinedIcon sx={{ fontSize: 16 }} /> : <FolderOutlinedIcon sx={{ fontSize: 16 }} />}
        </ListItemIcon>
        <ListItemText primary={name} secondary={account}
          primaryTypographyProps={{ noWrap: true, variant: 'body2' }} secondaryTypographyProps={{ noWrap: true, variant: 'caption' }} />
      </ListItemButton>
    </Box>
    {children && <List id={listId} hidden={!expanded} dense disablePadding sx={{ paddingInlineStart: 2 }}>{children}</List>}
  </ListItem>;
}

function DriveFolderPicker({ accountId }: { accountId: string }) {
  const { language, t } = usePdfitI18n();
  const listing = useFolder('/accounts/' + accountId + '/folders');
  const { busy } = useLibrary();
  return <Stack spacing={1} sx={{ alignItems: 'flex-start', mt: 1 }}>
    <DriveError status={listing.error} />
    {listing.loading && <Typography role="status">{t('loading')}</Typography>}
    {listing.page?.entries.length === 0 && <Typography>{driveText(language, 'empty')}</Typography>}
    {Boolean(listing.page?.entries.length) && <List dense disablePadding sx={{ width: '100%', maxHeight: '18rem', overflowY: 'auto' }}>
      {listing.page?.entries.map((folder) => <ListItem key={folder.id} disablePadding secondaryAction={
        <Button size="small" disabled={busy} onClick={() => void freeDriveLibrary.attach(accountId, folder.id)}>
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

function AccountFolders({ account, onDisconnect }: { account: DriveAccount; onDisconnect: () => void }) {
  const { language } = usePdfitI18n();
  const label = (key: Parameters<typeof driveText>[1]) => driveText(language, key);
  const { busy, state } = useLibrary();
  const [browsing, setBrowsing] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get('folder');
    if (typeof value === 'string' && value.trim()) void freeDriveLibrary.attach(account.id, value.trim(), () => form.reset());
  };
  const mounts = state?.mounts.filter((mount) => mount.accountId === account.id);
  return <Box component="section" aria-label={account.email} sx={{ borderTop: 1, borderColor: 'divider', py: 2 }}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
      <Typography component="h2" variant="subtitle1" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>{account.email}</Typography>
      <Button size="small" color="error" disabled={busy} onClick={onDisconnect}>{label('disconnect')}</Button>
    </Stack>
    <Stack component="form" onSubmit={submit} gap={1} direction={{ xs: 'column', sm: 'row' }} sx={{ mt: 1 }}>
      <TextField id={'drive-reference-' + account.id} name="folder" label={label('folderLink')} required fullWidth size="small" />
      <Button type="submit" variant="outlined" disabled={busy} sx={{ flexShrink: 0 }}>{label('addFolder')}</Button>
    </Stack>
    <Button size="small" sx={{ mt: 1 }} aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>{label('browse')}</Button>
    {browsing && <DriveFolderPicker accountId={account.id} />}
    {Boolean(mounts?.length) && <List dense disablePadding sx={{ mt: 1 }}>
      {mounts?.map((mount) => <ListItem key={mount.id} disableGutters secondaryAction={
        <Button size="small" disabled={busy} onClick={() => void freeDriveLibrary.remove('mounts', mount.id)}>{label('detach')}</Button>
      } sx={{ pr: 21 }}>
        <ListItemIcon sx={{ minWidth: 32 }}><CloudOutlinedIcon /></ListItemIcon>
        <ListItemText primary={<Link to={folderPath(mount.id)}>{mount.name}</Link>} />
      </ListItem>)}
    </List>}
  </Box>;
}

export function DriveLibrary() {
  const { language, t } = usePdfitI18n();
  const label = (key: Parameters<typeof driveText>[1]) => driveText(language, key);
  const model = useLibrary();
  const { state, waiting, busy, authorizationUrl, error } = model;
  const [disconnect, setDisconnect] = useState<DriveAccount | null>(null);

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
    {state?.accounts.map((account) => <AccountFolders key={account.id} account={account} onDisconnect={() => setDisconnect(account)} />)}
    <Dialog open={disconnect !== null} onClose={() => setDisconnect(null)} aria-labelledby="drive-disconnect-title">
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
    </Dialog>
  </Stack>;
}

export function DriveBookCollection() {
  const [search] = useSearchParams();
  const collection = parseDriveBookCollection(search.get('collection')) ?? 'favorites';
  return <FreeDriveFolder key={collection} collection={collection} mountName="Google Drive" renderError={(status) => <DriveError status={status} />} />;
}

export function DriveMountedFolder() {
  const { mountId = '' } = useParams<{ mountId: string }>();
  const [search] = useSearchParams();
  const folderId = search.get('folder');
  const { language } = usePdfitI18n();
  const { state } = useLibrary();
  const mount = state?.mounts.find((item) => item.id === mountId);
  return <FreeDriveFolder key={JSON.stringify([mountId, folderId])} mountId={mountId} folderId={folderId}
    mountName={mount?.name ?? 'Google Drive'} renderError={(status) => <>
      <DriveError status={status} />
      {(status === 409 || status === 401) && <Button component={Link} to={drivePath}>{driveText(language, 'connect')}</Button>}
    </>} />;
}
