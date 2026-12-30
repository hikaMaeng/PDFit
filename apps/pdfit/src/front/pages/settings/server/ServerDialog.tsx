import { PopupDialog } from '@pdfit/pdfit/client/shared';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, Box, Button, DialogContent, DialogTitle, Divider, IconButton, MenuItem, Stack,
  Tab, Tabs, TextField, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { DismissibleAlert, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { MEDIA_MODEL_LIMIT } from '@pdfit/pdfit/common/protocol/ai-model';
import type { AiServer, EmbeddingTable } from '@pdfit/pdfit/common/protocol/embedding-search';
import { listEmbeddingTables } from '../../../api/settings';
import { addMediaModelLabels, roleLabels, settingsKeys as keys } from '../resource';
import { modelRoles, type CommonDraft, type ModelDraft, type ModelRole, type ServerEditor } from './editor';
import { ModelForm } from './ModelForm';

function CommonFields({ editor }: { editor: ServerEditor }) {
  const { t } = usePdfitI18n();
  const form = editor.common;
  useSyncExternalStore(form.subscribe, () => form.name);
  useSyncExternalStore(form.subscribe, () => form.url);
  useSyncExternalStore(form.subscribe, () => form.type);
  return <Stack spacing={1.75}>
    <TextField label={t('serverName')} size="small" value={form.name} disabled={editor.pending}
      onChange={event => { form.name = event.target.value; form.change(); }} />
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 29%) minmax(0, 1fr)', gap: 1.5 }}>
      <TextField select size="small" label={t(keys.apiType)} value={form.type} disabled={editor.pending}
        onChange={event => { form.type = event.target.value as AiServer['type']; form.change(); }}>
        <MenuItem value="openai-compat">{t(keys.openaiCompatible)}</MenuItem>
        <MenuItem value="lm-studio">{t(keys.lmStudio)}</MenuItem>
      </TextField>
      <TextField label={t('serverUrl')} size="small" value={form.url} disabled={editor.pending}
        onChange={event => { form.url = event.target.value; form.change(); }} />
    </Box>
    <HeaderFields form={form} pending={editor.pending} />
    <SaveCommon editor={editor} />
  </Stack>;
}

const HeaderRow = memo(function HeaderRow({ form, index, pending }: {
  form: CommonDraft; index: number; pending: boolean;
}) {
  const { t } = usePdfitI18n();
  const name = useSyncExternalStore(form.subscribe, () => form.headers[index]?.[0]);
  const value = useSyncExternalStore(form.subscribe, () => form.headers[index]?.[1]);
  if (name === undefined || value === undefined) return null;
  return <Stack direction="row" spacing={1} alignItems="flex-start" mt={1}>
    {(['header', 'value'] as const).map((label, field) => <TextField key={label} label={t(label)} size="small"
      sx={{ flex: field + 1 }} value={field === 0 ? name : value} disabled={pending}
      helperText={field === 1 && name.trim().toLowerCase() === 'authorization' ? t(keys.authorization) : undefined}
      onChange={event => { form.headers[index][field] = event.target.value; form.change(); }} />)}
    <IconButton aria-label={t('delete')} size="small" disabled={pending} sx={{ alignSelf: 'flex-start', top: 5 }}
      onClick={() => { form.headers.splice(index, 1); form.change(); }}><DeleteOutline fontSize="small" /></IconButton>
  </Stack>;
});

const HeaderFields = memo(function HeaderFields({ form, pending }: { form: CommonDraft; pending: boolean }) {
  const { t } = usePdfitI18n();
  const count = useSyncExternalStore(form.subscribe, () => form.headers.length);
  const valid = useSyncExternalStore(form.subscribe, () => form.validHeaders);
  return <Box>
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography variant="body2" color="text.secondary">{t('additionalHeaders')}</Typography>
      <IconButton size="small" color="primary" aria-label={t('addHeader')} title={t('addHeader')} disabled={pending}
        onClick={() => { form.headers.push(['', '']); form.change(); }}><Add /></IconButton>
    </Stack>
    {Array.from({ length: count }, (_, index) => <HeaderRow key={index} form={form} index={index} pending={pending} />)}
    {!valid && <DismissibleAlert severity="error">{t(keys.headerError)}</DismissibleAlert>}
  </Box>;
});

function SaveCommon({ editor }: { editor: ServerEditor }) {
  const { t } = usePdfitI18n();
  const form = editor.common;
  const canSave = useSyncExternalStore(form.subscribe,
    () => form.dirty && !!form.name.trim() && !!form.url.trim() && form.validHeaders);
  return <Button size="small" variant="contained" disabled={!canSave || editor.pending}
    sx={{ alignSelf: 'flex-end' }} onClick={() => void editor.save()}>{t(keys.saveCommon)}</Button>;
}

function EmbeddingTables() {
  const { t } = usePdfitI18n();
  const [tables, setTables] = useState<EmbeddingTable[] | null>();
  useEffect(() => {
    let active = true;
    void listEmbeddingTables().then(rows => { if (active) setTables(rows); }, () => { if (active) setTables(null); });
    return () => { active = false; };
  }, []);
  return <Box>
    <Typography variant="subtitle2" mb={0.75}>{t(keys.tables)}</Typography>
    {tables === null ? <DismissibleAlert severity="error">{t(keys.modelError)}</DismissibleAlert>
      : !tables?.length ? <Typography variant="body2" color="text.secondary">
      {t(tables ? keys.noTables : 'loading')}
    </Typography> : <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', typography: 'body2',
      '& th, & td': { textAlign: 'end', px: 1, py: 0.75, borderBottom: 1, borderColor: 'divider' },
      '& th:first-of-type, & td:first-of-type': { textAlign: 'start', width: '55%', overflowWrap: 'anywhere' } }}>
      <thead><tr><th>{t('embeddingModel')}</th><th>{t(keys.dimensions)}</th><th>{t(keys.indexDimensions)}</th></tr></thead>
      <tbody>{tables.map(row => <tr key={row.table}>
        <td>{row.model} {row.active && <Typography component="span" variant="caption" color="primary">{t(keys.active)}</Typography>}
          <Typography display="block" variant="caption" color="text.secondary">{row.table}</Typography></td>
        <td>{row.dimensions ?? '—'}</td><td>{row.indexDimensions ?? '—'}</td>
      </tr>)}</tbody>
    </Box>}
  </Box>;
}

function ModelList({ editor, server, role }: { editor: ServerEditor; server: AiServer; role: ModelRole }) {
  const { t } = usePdfitI18n();
  const drafts = editor.drafts;
  useSyncExternalStore(drafts.subscribe, drafts.getVersion);
  const draft = drafts.current(role);
  const rows: ModelDraft[] = role === 'llm'
    ? server.llmCandidates.map(row => ({ ...row, role, contextTokens: row.contextTokens === undefined ? server.botContextTokens : row.contextTokens }))
    : role === 'embedding' ? server.embeddingCandidates.map(row => ({ ...row, role }))
      : server.mediaCandidates.filter(row => row.role === role);
  const add = role === 'llm' ? keys.addLlm : role === 'embedding' ? keys.addEmbedding : addMediaModelLabels[role];
  const count = role === 'llm' || role === 'embedding' ? rows.length : server.mediaCandidates.length;
  const [confirm, setConfirm] = useState<string>();
  const active = useSyncExternalStore(editor.defaults.subscribe, () => editor.defaults.defaults?.embedding);
  const activeId = active?.serverId === server.id ? active.modelId : undefined;
  const clearDefault = role === 'embedding' && !!confirm && confirm === activeId;
  return <Stack spacing={1.5}>
    {role === 'embedding' && <>
      <EmbeddingTables key={activeId} />
      <Typography variant="subtitle2">{t(keys.registered)}</Typography>
    </>}
    {role === 'video' && <Typography variant="body2" color="text.secondary">{t(keys.videoNote)}</Typography>}
    {rows.map(row => draft?.id === row.id && draft ? <ModelForm key={row.id} editor={editor} row={draft} /> :
      <Stack key={row.id} spacing={1} sx={{ borderBottom: 1, borderColor: 'divider', pb: 1 }}>
        {clearDefault && confirm === row.id && <Alert severity="warning">{t(keys.removeDefault)}</Alert>}
        <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
          <Box flex={1} minWidth={0} sx={{ overflowWrap: 'anywhere' }}>
            <Typography variant="body2" fontWeight={600}>{row.name}
              {role === 'embedding' && row.id === activeId && <Typography component="span" variant="caption" color="primary" ml={1}>{t(keys.active)}</Typography>}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {row.role === 'embedding' ? [t(keys.dimensions) + ' ' + row.dimensions, t(keys.indexDimensions) + ' ' + row.indexDimensions].join(' · ')
                : row.role === 'llm' ? [row.contextTokens && t(keys.context) + ' ' + row.contextTokens,
                  row.temperature != null && t(keys.temperature) + ' ' + row.temperature,
                  row.reasoning != null && t(keys.reasoning) + ' ' + (row.reasoning ? row.reasoningReserve : t(keys.off))].filter(Boolean).join(' · ')
                : row.role === 'tts' ? row.voice : row.role === 'imageEdit' && row.useForEdits ? t(keys.active) : ''}
            </Typography>
          </Box>
          {confirm === row.id ? <>
            <Button size="small" disabled={editor.pending} onClick={() => setConfirm(undefined)}>{t('cancel')}</Button>
            <Button size="small" color="error" disabled={editor.pending}
              onClick={() => { setConfirm(undefined); void editor.save(row, true, clearDefault); }}>
              {t(clearDefault ? keys.clearDefault : 'delete')}
            </Button>
          </> : <>
            <IconButton size="small" aria-label={t('edit') + ' ' + row.name} disabled={editor.pending || !!draft}
              onClick={() => { setConfirm(undefined); drafts.edit(row); }}><EditOutlined fontSize="small" /></IconButton>
            <IconButton size="small" aria-label={t('delete') + ' ' + row.name} disabled={editor.pending || !!draft}
              onClick={() => setConfirm(row.id)}><DeleteOutline fontSize="small" /></IconButton>
          </>}
        </Stack>
      </Stack>)}
    {draft && !draft.id && <ModelForm editor={editor} row={draft} />}
    {!draft && <Button size="small" sx={{ alignSelf: 'flex-start' }} startIcon={<Add />}
      disabled={editor.pending || count >= MEDIA_MODEL_LIMIT}
      onClick={() => { setConfirm(undefined); drafts.add(role, server); }}>{t(add)}</Button>}
    {role === 'embedding' && <Alert severity="info">{t(keys.modelNotice)}</Alert>}
  </Stack>;
}

export function ServerDialog({ editor, onClose }: { editor: ServerEditor; onClose: () => void }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(editor.subscribe, editor.getVersion);
  const [role, setRole] = useState<ModelRole>('llm');
  return <PopupDialog open maxWidth="md" fullWidth onClose={editor.pending ? undefined : onClose}
    PaperProps={{ sx: { maxWidth: 760, m: { xs: 1, sm: 3 }, width: '100%' } }}>
    <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', py: 1.5 }}>
      {t(editor.server ? 'editAiServer' : 'addAiServer')}
      <IconButton size="small" aria-label={t('close')} disabled={editor.pending} onClick={onClose}><Close /></IconButton>
    </DialogTitle>
    <DialogContent sx={{ px: { xs: 2, sm: 3 } }}>
      <Box pt={1}><CommonFields editor={editor} /></Box>
      <Divider sx={{ mt: 2 }} />
      <Tabs value={role} onChange={(_, next) => setRole(next)} variant="scrollable" scrollButtons="auto"
        allowScrollButtonsMobile aria-label={t('models')} sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
        {modelRoles.map(key => <Tab key={key} value={key} label={t(roleLabels[key])}
          sx={{ minWidth: 0, px: 2, textTransform: 'none' }} />)}
      </Tabs>
      {editor.server ? <ModelList key={role} editor={editor} server={editor.server} role={role} />
        : <Typography variant="body2" color="text.secondary">{t(keys.saveFirst)}</Typography>}
    </DialogContent>
    {editor.error && <DismissibleAlert severity="error" sx={{ mx: 3, mb: 2 }}>{t(editor.error)}</DismissibleAlert>}
  </PopupDialog>;
}
