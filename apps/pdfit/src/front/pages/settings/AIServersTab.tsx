import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import {
  deleteAiServer,
  listAiServers,
  type AiServer,
} from '../../api/settings';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { roleLabels, settingsKeys } from './resource';
import { DefaultModelSelects } from './AiModelSettings';
import { DefaultModelsModel } from './aiModelSettingsModel';
import { ServerDialog } from './server/ServerDialog';
import { ServerEditor, modelRoles } from './server/editor';

export default function AIServersTab({ serversOnEntry, defaultsOnEntry }: {
  serversOnEntry: typeof listAiServers; defaultsOnEntry: typeof import('../../api/settings').readDefaultAiModels;
}) {
  const { t } = usePdfitI18n();
  const defaults = useMemo(() => new DefaultModelsModel(), []);
  const [servers, setServers] = useState<AiServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<ServerEditor | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [mutationError, setMutationError] = useState(false);

  async function load(read = listAiServers) {
    try {
      setServers(await read());
    } catch {
      setMutationError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(serversOnEntry);
    void defaults.load(defaultsOnEntry);
  }, [defaults, serversOnEntry, defaultsOnEntry]);

  function openEditor(server?: AiServer) {
    setEditor(new ServerEditor(server, defaults, saved => {
      setServers(rows => rows.some(row => row.id === saved.id)
        ? rows.map(row => row.id === saved.id ? saved : row) : [...rows, saved]);
      setMutationError(false);
    }));
  }

  async function handleDelete() {
    if (deleteId === null) return;
    const id = deleteId;
    setDeleteId(null);
    try { await deleteAiServer(id); await load(); setMutationError(false); }
    catch { setMutationError(true); }
  }

  const serverTypeLabel: Record<string, string> = {
    'openai-compat': t(settingsKeys.openaiCompatible),
    'lm-studio': t(settingsKeys.lmStudio),
  };

  return (
    <Box>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="subtitle1" fontWeight={600}>
          {t('aiServers')}
        </Typography>
        <Button
          variant="contained"
          size="small"
          startIcon={<AddIcon />}
          onClick={() => {
            openEditor();
          }}
        >
          {t('addServer')}
        </Button>
      </Stack>
      <DefaultModelSelects servers={servers} model={defaults} />
      {mutationError && <DismissibleAlert severity="error" sx={{ mb: 1 }}>{t(settingsKeys.modelError)}</DismissibleAlert>}

      {loading ? (
        <Typography color="text.secondary" variant="body2">
          {t('loading')}
        </Typography>
      ) : servers.length === 0 ? (
        <Typography color="text.secondary" variant="body2">
          {t('noAiServers')}
        </Typography>
      ) : (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('name')}</TableCell>
                <TableCell>{t('type')}</TableCell>
                <TableCell>{t('serverUrl')}</TableCell>
                <TableCell>{t('models')}</TableCell>
                <TableCell align="right">{t('actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {servers.map((server) => (
                <TableRow key={server.id} hover>
                  <TableCell>{server.name}</TableCell>
                  <TableCell>
                    <Chip label={serverTypeLabel[server.type] ?? server.type} size="small" />
                  </TableCell>
                  <TableCell>
                    <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>
                      {server.url}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: '4px', rowGap: '3px' }}>
                      {modelRoles.flatMap(role => {
                        const rows = role === 'llm' ? server.llmCandidates : role === 'embedding' ? server.embeddingCandidates
                          : server.mediaCandidates.filter(row => row.role === role);
                        return rows.map(row => <Chip key={role + row.id} label={t(roleLabels[role]) + ' ' + row.name}
                          size="small" variant="outlined" />);
                      })}
                    </Box>
                  </TableCell>
                  <TableCell align="right">
                    <Tooltip title={t('edit')}>
                      <IconButton
                        size="small"
                        onClick={() => {
                          openEditor(server);
                        }}
                      >
                        <EditIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title={t('delete')}>
                      <IconButton size="small" color="error" onClick={() => setDeleteId(server.id)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {editor && <ServerDialog editor={editor} onClose={() => {
        if (editor.error === settingsKeys.stale) { void load(); void defaults.load(); }
        setEditor(null);
      }} />}
      <PopupDialog open={deleteId !== null} onClose={() => setDeleteId(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('deleteAiServer')}</DialogTitle>
        <DialogContent>
          <Typography>{t('deleteAiServerQuestion')}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteId(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" onClick={() => void handleDelete()}>{t('delete')}</Button>
        </DialogActions>
      </PopupDialog>
    </Box>
  );
}
