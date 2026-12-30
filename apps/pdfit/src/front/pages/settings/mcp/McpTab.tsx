import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { memo, useEffect, useSyncExternalStore } from 'react';
import {
  Box, Button, Checkbox, DialogActions, DialogContent, DialogTitle, Divider,
  FormControlLabel, LinearProgress, Paper, Stack, Switch, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import RefreshIcon from '@mui/icons-material/Refresh';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { mcp, type McpService } from './model';
import { RSC, mcpText } from './resource';

const ServicePanel = memo(function ServicePanel({ service }: { service: McpService }) {
  const { t, language } = usePdfitI18n();
  const { name, url, enabled, selected, tools } = service;
  return <Paper variant="outlined" sx={{ p: 2, overflowWrap: 'anywhere' }}>
    <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
      <Switch checked={enabled} inputProps={{ 'aria-label': name }}
        onChange={(_, checked) => void mcp.change('PATCH', service, { enabled: checked, selected })} />
      <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
        <Typography fontWeight={600}>{name}</Typography>
        <Typography dir="ltr" variant="body2" color="text.secondary">{url}</Typography>
      </Box>
      <Stack direction="row" flexWrap="wrap">
        <Button size="small" startIcon={<RefreshIcon />}
          onClick={() => void mcp.change('PUT', service, { name, url })}>{mcpText(language, RSC.SETTINGS_MCP_REFRESH_BUTTON)}</Button>
        <Button size="small" onClick={() => mcp.open({ kind: 'edit', service })}>{t('edit')}</Button>
        <Button size="small" color="error" onClick={() => mcp.open({ kind: 'delete', service })}>{t('delete')}</Button>
      </Stack>
    </Stack>
    <Divider sx={{ my: 1.5 }} />
    <Typography variant="subtitle2" color="text.secondary">
      {mcpText(language, RSC.SETTINGS_MCP_TOOLS_TEXT)} {selected.length} / {tools.length}
    </Typography>
    <Stack sx={{ maxHeight: 420, overflowY: 'auto' }}>
      {tools.map(tool => <FormControlLabel key={tool.name} sx={{ m: 0, py: 0.5, alignItems: 'flex-start' }}
        disabled={!enabled} control={<Checkbox size="small" checked={selected.includes(tool.name)}
          onChange={(_, checked) => void mcp.change('PATCH', service, { enabled,
            selected: checked ? [...selected, tool.name] : selected.filter(item => item !== tool.name) })} />}
        label={<Box component="span" sx={{ display: 'block', pt: 0.75 }}>
          <Typography component="code" variant="body2" fontWeight={600} dir="ltr">{tool.name}</Typography>
          <Typography component="span" display="block" variant="body2" color="text.secondary">{tool.description}</Typography>
        </Box>} />)}
    </Stack>
  </Paper>;
});

const ServiceDialog = memo(function ServiceDialog() {
  useSyncExternalStore(mcp.subscribe, () => mcp.dialog ? mcp.getVersion() : null);
  const { language, t } = usePdfitI18n();
  if (!mcp.dialog) return null;
  const { service, kind } = mcp.dialog;
  const removing = kind === 'delete';
  return <PopupDialog open onClose={() => mcp.open()} maxWidth="sm" fullWidth>
    <form onSubmit={event => {
      event.preventDefault();
      if (removing) void mcp.change('DELETE', service);
      else {
        const fields = new FormData(event.currentTarget);
        void mcp.change(service ? 'PUT' : 'POST', service, {
          name: fields.get('name'), url: fields.get('url'),
          token: fields.has('clear') ? '' : fields.get('token') || undefined,
        });
      }
    }}>
      <DialogTitle>{t(removing ? 'deleteConfirmation' : service ? 'edit' : 'addServer')}</DialogTitle>
      <DialogContent>
        {removing ? <Typography>{t('deletePdfQuestion', { name: service.name })}</Typography> :
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField name="name" size="small" label={t('serverName')} defaultValue={service?.name} required
              inputProps={{ maxLength: 100, pattern: '.*\\S.*' }} />
            <TextField name="url" size="small" label={mcpText(language, RSC.SETTINGS_MCP_URL_LABEL)} required
              defaultValue={service?.url} type="url" inputProps={{ dir: 'ltr', maxLength: 2048, pattern: 'https?://.+' }} />
            <TextField name="token" size="small" autoComplete="new-password" type="password"
              label={mcpText(language, RSC.SETTINGS_MCP_TOKEN_LABEL)} inputProps={{ maxLength: 4096 }}
              helperText={service?.hasToken && mcpText(language, RSC.SETTINGS_MCP_KEEP_MESSAGE)} />
            {service?.hasToken && <FormControlLabel control={<Checkbox name="clear" />}
              label={mcpText(language, RSC.SETTINGS_MCP_CLEAR_LABEL)} />}
          </Stack>}
        {mcp.error && <DismissibleAlert sx={{ mt: 2 }} severity="error">{mcpText(language, mcp.error)}</DismissibleAlert>}
      </DialogContent>
      {mcp.busy && <LinearProgress />}
      <DialogActions>
        <Button disabled={mcp.busy} onClick={() => mcp.open()}>{t('cancel')}</Button>
        <Button type="submit" disabled={mcp.busy} color={removing ? 'error' : 'primary'} variant="contained">
          {removing ? t('delete') : mcpText(language, RSC.SETTINGS_MCP_CONNECT_BUTTON)}
        </Button>
      </DialogActions>
    </form>
  </PopupDialog>;
});

export default function McpTab({ onEntry }: { onEntry: () => Promise<McpService[]> }) {
  const { language, t } = usePdfitI18n();
  useSyncExternalStore(mcp.subscribe, mcp.getVersion);
  useEffect(() => { void mcp.load(onEntry); }, [onEntry]);
  return <Stack spacing={2}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
      <Typography variant="subtitle1" fontWeight={600}>{mcpText(language, RSC.SETTINGS_MCP_TAB_TEXT)}</Typography>
      <Button size="small" variant="contained" startIcon={<AddIcon />} disabled={mcp.busy || !mcp.services}
        onClick={() => mcp.open({ kind: 'edit' })}>{t('addServer')}</Button>
    </Stack>
    <Typography variant="body2" color="text.secondary">{mcpText(language, RSC.SETTINGS_MCP_GUIDE_MESSAGE)}</Typography>
    {mcp.busy && !mcp.dialog && <LinearProgress />}
    {mcp.error && !mcp.dialog && <DismissibleAlert severity="error"
      action={<Button onClick={() => void mcp.load()}>{t('retry')}</Button>}>{mcpText(language, mcp.error)}</DismissibleAlert>}
    {mcp.services?.length === 0 && <Typography color="text.secondary">{mcpText(language, RSC.SETTINGS_MCP_EMPTY_MESSAGE)}</Typography>}
    {!!mcp.services?.length && <Stack component="fieldset" spacing={2} disabled={mcp.busy}
      sx={{ border: 0, p: 0, minWidth: 0, '&:disabled': { opacity: 0.65 } }}>
      {mcp.services.map(service => <ServicePanel key={service.id} service={service} />)}
    </Stack>}
    <ServiceDialog />
  </Stack>;
}
