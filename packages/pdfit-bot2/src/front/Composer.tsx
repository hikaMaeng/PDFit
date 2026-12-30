import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Box, Button, IconButton, CircularProgress, Stack, TextField, Tooltip } from '@mui/material';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import { Attachments } from './attachments/Attachments.js';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import StopCircleOutlinedIcon from '@mui/icons-material/StopCircleOutlined';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import { clipboardImages, readImage } from './attachments/clipboard.js';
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

function ContextMeter({ model, t }: Pick<InputProps, 'model' | 't'>) {
  useSyncExternalStore(model.usage.subscribe, model.usage.getVersion, model.usage.getVersion);
  useSyncExternalStore(model.contextLimit.subscribe, model.contextLimit.getVersion, model.contextLimit.getVersion);
  const usage = model.usage.value;
  const limit = usage?.limit ?? model.contextLimit.value;
  const used = usage?.used ?? 0;
  const percent = limit ? Math.min(100, used * 100 / limit) : 0;
  const lines = [t.context, t.contextPercent(Math.floor(percent)),
    t.contextCount(used.toLocaleString(), limit?.toLocaleString() ?? '…') + (usage?.estimated ? ` (${t.estimated})` : ''),
    usage?.compactions ? t.compactCount(usage.compactions) : '', usage?.failed ? t.compactFailed : t.compactAt].filter(Boolean);
  return <Tooltip arrow placement="top" title={<Box sx={{ textAlign: 'center', lineHeight: 1.6 }}>
    {lines.map((line, i) => <Box key={line} sx={{ fontWeight: i === 1 ? 700 : 400 }}>{line}</Box>)}
  </Box>}>
    <Box tabIndex={0} role="img" aria-label={lines.join(' · ')} data-testid="bot2-context"
      sx={{ position: 'relative', display: 'grid', placeItems: 'center', height: 40, minWidth: 28, cursor: 'help', borderRadius: 1 }}>
      <CircularProgress aria-hidden variant="determinate" size={18} thickness={5} value={100} sx={{ color: 'text.disabled' }} />
      <CircularProgress aria-hidden variant="determinate" size={18} thickness={5} value={percent}
        sx={{ position: 'absolute', color: percent >= 80 ? 'warning.main' : 'primary.main' }} />
    </Box>
  </Tooltip>;
}

function QuestionInput({ model, t, busy, running, loading, hasImages, submit, cancel }: InputProps & {
  hasImages: boolean;
}) {
  useSyncExternalStore(model.question.subscribe, model.question.getVersion, model.question.getVersion);
  const question = model.question.value;
  return <>
    <TextField autoFocus inputProps={{ maxLength: 32000, 'aria-label': t.question, dir: 'auto' }} data-testid="bot2-question" size="small" multiline maxRows={5} fullWidth placeholder={t.question} value={question} disabled={busy || running}
      onChange={event => model.question.set(event.target.value)}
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
  useSyncExternalStore(model.readingFiles.subscribe, model.readingFiles.getVersion, model.readingFiles.getVersion);
  const reading = model.readingFiles.value;
  const attach = (files: File[], pasted = false) => {
    if (!files.length || busy || running) return;
    setError('');
    model.enqueueFiles(async () => {
      if (model.images.value.length + files.length > 3) throw new Error(t.imageLimit);
      const loaded = await Promise.all(files.map(file => readImage(file, pasted, t.imageType)));
      model.images.set(previous => [...previous, ...loaded]);
    }, setError);
  };

  // The popup header and toolbar can own focus when the reader pastes.
  // Never take clipboard input from the book or another open popup.
  useEffect(() => {
    const form = upload.current?.form;
    if (!form || busy || running) return;
    const panel = form.closest<HTMLElement>('[role="dialog"]') ?? form;
    const paste = (event: ClipboardEvent) => {
      if (!event.clipboardData || event.defaultPrevented) return;
      const files = clipboardImages(event.clipboardData);
      if (!files.length) return;
      if (!event.clipboardData.getData('text/plain')) event.preventDefault();
      attach(files, true);
      form.querySelector('textarea')?.focus({ preventScroll: true });
    };
    panel.addEventListener('paste', paste, true);
    return () => panel.removeEventListener('paste', paste, true);
  });

  const attachPdfs = (selected: File[]) => {
    if (!selected.length || busy || running) return;
    setError('');
    model.enqueueFiles(async () => {
      if (model.pdfs.value.length + selected.length > 3) throw new Error('Attach up to 3 PDF files.');
      for (const file of selected) {
        if (!/\.pdf$/i.test(file.name) || file.size < 5 || await file.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF attachment.');
      }
      model.pdfs.set(previous => [...previous, ...selected]);
    }, setError);
  };
  return (
    <Box data-popup-footer="" component="form" onSubmit={event => { event.preventDefault(); void submit(); }} sx={{ p: 1, pr: 3, borderTop: '1px solid', borderColor: 'divider' }}>
      {!busy && <Attachments t={t} images={images} uploads={pdfs} draft={model} />}
      {reading && <CircularProgress size={18} />}
      <Stack direction="row" spacing={0.5} alignItems="flex-end">
        {viewer && <Tooltip title={t.ideas}><span><IconButton type="button" aria-label={t.ideas} disabled={busy || running || loading || reading} onClick={() => void submit(t.ideaPrompt)}><LightbulbOutlinedIcon fontSize="small" /></IconButton></span></Tooltip>}
        <input type="file" ref={upload} accept="image/png,image/jpeg,image/webp" multiple hidden onChange={event => { attach(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
        <Tooltip title={t.attachImages}><span><IconButton aria-label={t.attachImages} color="primary" disabled={busy || running || images.length >= 3} onClick={() => upload.current?.click()}><AttachFileIcon fontSize="small" /></IconButton></span></Tooltip>
        {!viewer && <>
          <input type="file" ref={pdfUpload} accept="application/pdf,.pdf" multiple hidden onChange={event => { attachPdfs(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
          <Tooltip title={t.attachPdfs}><span><Button size="small" disabled={busy || running || pdfs.length >= 3} onClick={() => pdfUpload.current?.click()} sx={{ minWidth: 38, px: 0.5 }}>PDF</Button></span></Tooltip>
        </>}
        <QuestionInput model={model} t={t} busy={busy} running={running} loading={loading || reading} hasImages={!!images.length}
          submit={submit} cancel={cancel} />
        {viewer && <ContextMeter model={model} t={t} />}
      </Stack>
    </Box>
  );
}
