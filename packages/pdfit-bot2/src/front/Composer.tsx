import { useRef, useSyncExternalStore } from 'react';
import { Box, Button, IconButton, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import CloseIcon from '@mui/icons-material/Close';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import StopCircleOutlinedIcon from '@mui/icons-material/StopCircleOutlined';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import type { Bot2Image } from '../common/protocol/bot2/index.js';
import type { Conversation } from './model/Conversation.js';
import type { BotText } from './messages.js';

type InputProps = {
  model: Conversation;
  t: BotText;
  busy: boolean;
  running: boolean;
  loading: boolean;
  submit: (prompt?: string) => Promise<void>;
  cancel: () => Promise<void>;
};

function QuestionInput({ model, t, busy, running, loading, hasImages, attach, submit, cancel }: InputProps & {
  hasImages: boolean;
  attach: (files: File[]) => Promise<void>;
}) {
  useSyncExternalStore(model.question.subscribe, model.question.getVersion, model.question.getVersion);
  const question = model.question.value;
  return <>
    <TextField autoFocus inputProps={{ maxLength: 32000, 'aria-label': t.question, dir: 'auto' }} data-testid="bot2-question" size="small" multiline maxRows={5} fullWidth placeholder={t.question} value={question} disabled={busy || running}
      onChange={event => model.question.set(event.target.value)}
      onPaste={event => {
        const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
        if (!files.length) return;
        if (!event.clipboardData.getData('text/plain')) event.preventDefault();
        void attach(files);
      }}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void submit(); } }} />
    {busy || running ? <IconButton aria-label={t.cancel} color="error" onClick={() => void cancel()}><StopCircleOutlinedIcon /></IconButton> : <IconButton aria-label={t.send} type="submit" color="primary" disabled={(!question.trim() && !hasImages) || loading}><SendRoundedIcon /></IconButton>}
  </>;
}

export function Composer({ model, t, busy, running, loading, submit, cancel, setError, viewer }: InputProps & {
  setError: (message: string) => void; viewer: boolean;
}) {
  useSyncExternalStore(model.images.subscribe, model.images.getVersion, model.images.getVersion);
  useSyncExternalStore(model.pdfs.subscribe, model.pdfs.getVersion, model.pdfs.getVersion);
  const images = model.images.value;
  const pdfs = model.pdfs.value;
  const upload = useRef<HTMLInputElement>(null);
  const pdfUpload = useRef<HTMLInputElement>(null);
  const attach = async (files: FileList | File[] | null) => {
    if (!files || busy) return;
    try {
      const batch = Array.from(files).slice(0, Math.max(0, 3 - images.length));
      if (batch.length !== files.length) throw new Error(t.imageLimit);
      const loaded = await Promise.all(batch.map(file => new Promise<Bot2Image>((resolve, reject) => {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3_000_000) return reject(new Error(t.imageType));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('The image could not be read.'));
        reader.onload = () => typeof reader.result === 'string' && reader.result.includes(',')
          ? resolve({ name: file.name.slice(0, 200), mimeType: file.type as Bot2Image['mimeType'], base64: reader.result.split(',', 2)[1] })
          : reject(new Error('Invalid image.'));
        reader.readAsDataURL(file);
      })));
      model.images.set(previous => [...previous, ...loaded].slice(0, 3));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (upload.current) upload.current.value = ''; }
  };
  const attachPdfs = async (files: FileList | null) => {
    if (!files || busy) return;
    try {
      const selected = Array.from(files);
      if (pdfs.length + selected.length > 3) throw new Error('Attach up to 3 PDF files.');
      for (const file of selected) {
        if (!/\.pdf$/i.test(file.name) || file.size < 5 || await file.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF attachment.');
      }
      model.pdfs.set(previous => [...previous, ...selected]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (pdfUpload.current) pdfUpload.current.value = ''; }
  };
  return (
    <Box component="form" onSubmit={event => { event.preventDefault(); void submit(); }} sx={{ p: 1, pr: 3, borderTop: '1px solid', borderColor: 'divider' }}>
      {images.length > 0 && <Stack direction="row" spacing={1} sx={{ mb: 1, overflowX: 'auto' }}>{images.map((image, index) => <Box key={index} sx={{ position: 'relative', width: 62, minWidth: 62 }}>
        <Box component="img" src={`data:${image.mimeType};base64,${image.base64}`} alt={image.name} sx={{ width: '100%', height: 62, objectFit: 'cover', borderRadius: 1 }} />
        <IconButton disabled={busy} size="small" aria-label={t.remove(image.name)} sx={{ position: 'absolute', right: 0, top: 0, bgcolor: 'background.paper', p: 0 }} onClick={() => model.images.set(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
      </Box>)}</Stack>}
      {pdfs.length > 0 && <Stack direction="row" spacing={0.5} sx={{ mb: 1, overflowX: 'auto' }}>{pdfs.map((file, index) => <Paper key={index} variant="outlined" sx={{ px: 1, display: 'flex', alignItems: 'center' }}>
        <Typography variant="caption" noWrap sx={{ maxWidth: 160 }}>{file.name}</Typography>
        <IconButton size="small" disabled={busy} aria-label={t.remove(file.name)} onClick={() => model.pdfs.set(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
      </Paper>)}</Stack>}
      <Stack direction="row" spacing={0.5} alignItems="flex-end">
        <input type="file" ref={upload} accept="image/png,image/jpeg,image/webp" multiple hidden onChange={event => void attach(event.target.files)} />
        <Tooltip title={t.attachImages}><span><IconButton aria-label={t.attachImages} color="primary" disabled={busy || images.length >= 3} onClick={() => upload.current?.click()}><AttachFileIcon fontSize="small" /></IconButton></span></Tooltip>
        <input type="file" ref={pdfUpload} accept="application/pdf,.pdf" multiple hidden onChange={event => void attachPdfs(event.target.files)} />
        <Tooltip title={t.attachPdfs}><span><Button size="small" disabled={busy || pdfs.length >= 3} onClick={() => pdfUpload.current?.click()} sx={{ minWidth: 38, px: 0.5 }}>PDF</Button></span></Tooltip>
        {viewer && <Tooltip title={t.ideas}><span><IconButton type="button" aria-label={t.ideas} disabled={busy || running || loading} onClick={() => void submit(t.ideaPrompt)}><LightbulbOutlinedIcon fontSize="small" /></IconButton></span></Tooltip>}
        <QuestionInput model={model} t={t} busy={busy} running={running} loading={loading} hasImages={!!images.length}
          attach={attach} submit={submit} cancel={cancel} />
      </Stack>
    </Box>
  );
}
