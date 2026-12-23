import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, MenuItem, Paper, Portal, Select, Stack, TextField, Tooltip, Typography } from '@mui/material';
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import CloseIcon from '@mui/icons-material/Close';
import AddIcon from '@mui/icons-material/Add';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import StopCircleOutlinedIcon from '@mui/icons-material/StopCircleOutlined';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BOT2_PATH, isBot2Id, isRecord, parseBot2Context, parseBot2Session, parseBot2Step, type Bot2Context, type Bot2Receipt, type Bot2Session,
  type Bot2SessionSummary, type Bot2Step, type Bot2Turn, type Bot2Surface, type Bot2Image } from '../common/protocol/bot2/index.js';
import { executeBrowserAction } from './actions.js';
import { Artifact } from './artifacts.js';

export type Bot2Host = {
  snapshot(): Bot2Context | Promise<Bot2Context>;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await window.fetch(`${BOT2_PATH}${path}`, { cache: 'no-store', ...init });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `Bot2 request failed (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

const post = (body: object, signal?: AbortSignal): RequestInit => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal });

function waitForProgress(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timeout = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 1000);
    function abort() { window.clearTimeout(timeout); reject(signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
  });
}

function sessionSummary(value: unknown): value is Bot2SessionSummary {
  return isRecord(value) && isBot2Id(value.id) && typeof value.title === 'string' && typeof value.updatedAt === 'string';
}

function parseSession(value: unknown): Bot2Session {
  if (isRecord(value) && 'session' in value) value = value.session;
  const session = parseBot2Session(value);
  if (!session) throw new Error('Invalid Bot2 conversation.');
  return session;
}

function parseStep(value: unknown): Bot2Step {
  const step = parseBot2Step(value);
  if (!step) throw new Error('Invalid Bot2 execution state.');
  return step;
}

function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const data = crypto.getRandomValues(new Uint8Array(16));
  data[6] = data[6] & 15 | 64; data[8] = data[8] & 63 | 128;
  const raw = [...data].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

const statusLabels = { running: 'Working', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled', incomplete: 'Incomplete',
  done: 'Done', pending: 'Pending', unknown: 'Result unknown' };

function Reply({ turn, host }: { turn: Bot2Turn; host: Bot2Host }) {
  return <Stack spacing={1.25}>
    <Paper elevation={0} sx={{ p: 1.5, bgcolor: 'action.selected', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}><Typography variant="body2" fontWeight={500}>{turn.question || 'Image attachment'}</Typography></Paper>
    {turn.steps.length > 0 && <Box component="details" open={turn.status === 'running' || turn.status === 'incomplete'} sx={{ color: 'text.secondary', fontSize: 13 }}>
      <summary>{turn.steps.length} actions · {statusLabels[turn.status]}</summary>
      <Stack component="ul" spacing={0.5} sx={{ pl: 2.5, mb: 0.5 }}>{turn.steps.map(step => <Box component="li" key={step.id}>
        <Typography variant="body2">{step.label} · {statusLabels[step.status]}</Typography>{step.message && <Typography variant="caption">{step.message}</Typography>}
      </Box>)}</Stack>
    </Box>}
    {turn.answer && <Box sx={{ fontSize: '0.9rem', overflowWrap: 'anywhere', '& pre': { overflow: 'auto', bgcolor: 'action.hover', p: 1 }, '& table': { borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem' }, '& td, & th': { p: 0.5, border: '1px solid', borderColor: 'divider' }, '& p': { mt: 0, mb: 1 } }}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: () => null, a: ({ href, children }) => {
        const page = /^#pdfit-page-(\d+)$/.exec(href ?? '');
        if (page) return <Button size="small" sx={{ textTransform: 'none', p: 0, minWidth: 0, verticalAlign: 'baseline' }} onClick={() => void host.execute('viewer.navigate', { page: Number(page[1]) }).catch(() => undefined)}>{children}</Button>;
        return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
      } }}>{turn.answer.replace(/\[PDF\s+p\.\s*(\d+)\]/gi, '[PDF p. $1](#pdfit-page-$1)')}</ReactMarkdown>
    </Box>}
    {turn.artifacts.map(artifact => <Artifact key={artifact.id} artifact={artifact} />)}
    {turn.status !== 'complete' && turn.status !== 'running' && <Alert severity={turn.status === 'failed' ? 'error' : 'warning'}>{statusLabels[turn.status]}</Alert>}
  </Stack>;
}

export function Bot2Assistant({ host, surface }: { host: Bot2Host; surface: Bot2Surface }) {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<Bot2SessionSummary[]>([]);
  const [session, setSession] = useState<Bot2Session | null>(null);
  const [question, setQuestion] = useState('');
  const [pdfs, setPdfs] = useState<File[]>([]);
  const [images, setImages] = useState<Bot2Image[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState<string>();
  const [pendingQuestion, setPendingQuestion] = useState<string>();
  const abandoned = !busy ? session?.turns.find(turn => turn.status === 'running') : undefined;
  const panelId = useId();
  const currentHost = useRef(host);
  currentHost.current = host;
  type ActiveRun = { id: string; controller: AbortController; sessionId?: string; context: Bot2Context };
  const active = useRef<ActiveRun | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const pdfUpload = useRef<HTMLInputElement>(null);
  const attach = async (files: FileList | null) => {
    if (!files || busy) return;
    try {
      const batch = Array.from(files).slice(0, Math.max(0, 3 - images.length));
      if (batch.length !== files.length) throw new Error('Attach up to 3 images.');
      const loaded = await Promise.all(batch.map(file => new Promise<Bot2Image>((resolve, reject) => {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3_000_000) return reject(new Error('Attach PNG, JPEG or WebP images of at most 3 MB.'));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('The image could not be read.'));
        reader.onload = () => typeof reader.result === 'string' && reader.result.includes(',')
          ? resolve({ name: file.name.slice(0, 200), mimeType: file.type as Bot2Image['mimeType'], base64: reader.result.split(',', 2)[1] })
          : reject(new Error('Invalid image.'));
        reader.readAsDataURL(file);
      })));
      setImages(previous => [...previous, ...loaded].slice(0, 3));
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
      setPdfs(previous => [...previous, ...selected]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (pdfUpload.current) pdfUpload.current.value = ''; }
  };
  const reloadHistory = useCallback(async () => {
    const value = await request('/sessions');
    const list = isRecord(value) ? value.sessions : value;
    if (!Array.isArray(list) || !list.every(sessionSummary)) throw new Error('Invalid Bot2 session history.');
    setSessions(list);
  }, []);

  useEffect(() => {
    if (open) void reloadHistory().catch(reason => setError(String(reason instanceof Error ? reason.message : reason)));
  }, [open, reloadHistory]);
  useEffect(() => { tail.current?.scrollIntoView({ block: 'end', behavior: 'instant' }); }, [session, pendingQuestion, working]);
  useEffect(() => () => { active.current?.controller.abort(); }, []);

  const chooseSession = async (id: string) => {
    if (!id) { setSession(null); setError(''); return; }
    setLoading(true); setError('');
    try { setSession(parseSession(await request(`/sessions/${encodeURIComponent(id)}`))); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  };

  const submit = async () => {
    const text = question.trim();
    if ((!text && !images.length) || busy || loading || active.current || abandoned) return;
    const attachments = images;
    const uploads = pdfs;
    setBusy(true); setError(''); setPendingQuestion(text || 'Image attachment'); setWorking('Reading context');
    const controller = new AbortController();
    const id = uuid();
    let run: ActiveRun | undefined;
    try {
      const context = parseBot2Context(await currentHost.current.snapshot());
      if (!context) throw new Error('The PDFit context is unavailable.');
      run = { id, controller, sessionId: session?.id, context };
      active.current = run;
      const executed = new Set<string>();
      let step = parseStep(await request('/turns', post({ sessionId: session?.id, turnId: id, question: text, context, images: attachments,
        uploads: uploads.map(file => ({ name: file.name, size: file.size })) }, controller.signal)));
      setQuestion(''); setImages([]); setPdfs([]); setPendingQuestion(undefined);
      while (!controller.signal.aborted) {
        run.sessionId = step.session.id;
        setSession(step.session);
        const command = step.command;
        if (!command) {
          const turn = step.session.turns.find(item => item.id === id);
          if (!turn || turn.status !== 'running') break;
          setWorking(turn.steps.find(item => item.status === 'running')?.label ?? 'Working');
          await waitForProgress(controller.signal);
          step = parseStep(await request(`/turns/${id}/next`, post({ tabId: run.context.tabId }, controller.signal)));
          continue;
        }
        if (executed.has(command.id)) throw new Error('This action was already executed. Check the saved result before retrying.');
        executed.add(command.id);
        setWorking(command.label);
        const before = parseBot2Context(await currentHost.current.snapshot());
        let receipt: Bot2Receipt;
        const contextChanged = !before || before.tabId !== run.context.tabId || before.surface !== run.context.surface || JSON.stringify(before.book) !== JSON.stringify(run.context.book) ||
          before.revision !== run.context.revision;
        if (contextChanged || !before) {
          receipt = { commandId: command.id, status: 'failed', message: 'The active PDFit document or tab changed.' };
        } else {
          const executionHost: Bot2Host = {
            snapshot: () => currentHost.current.snapshot(),
            async execute(action, args) {
              if (action === 'library.upload_pdf') {
                const file = typeof args.attachment === 'number' ? uploads[args.attachment - 1] : undefined;
                const folder = args.folder;
                if (!file || typeof folder !== 'string' || !folder || folder === '.' || folder === '..') throw new Error('The requested PDF attachment or folder is unavailable.');
                const body = new FormData();
                body.append('files', file);
                const response = await window.fetch(`/api/folders/${encodeURIComponent(folder)}/files`, { method: 'POST', body, signal: controller.signal, redirect: 'error' });
                if (!response.ok) throw new Error(`PDFit upload failed (${response.status}).`);
                const result: unknown = await response.json();
                if (!Array.isArray(result) || !result.some(item => isRecord(item) && item.name === file.name && item.size === file.size)) throw new Error('The uploaded PDF could not be verified.');
                window.dispatchEvent(new Event('folders-changed'));
                return { folder, files: result };
              }
              const hostArgs = action.startsWith('viewer.') ? { ...args, __assistantRevision: before.revision } : args;
              if ((action === 'viewer.edit_pdf' || action === 'cover.upload') && args.attachment !== undefined) {
                const attachment = typeof args.attachment === 'number' ? attachments[args.attachment - 1] : undefined;
                if (!attachment) return Promise.reject(new Error('The referenced reader attachment is unavailable.'));
                return currentHost.current.execute(action, { ...hostArgs, imageBase64: attachment.base64, mimeType: attachment.mimeType });
              }
              return currentHost.current.execute(action, hostArgs);
            },
          };
          try { receipt = await executeBrowserAction(command, before, executionHost, controller.signal); }
          catch (reason) { receipt = { commandId: command.id, status: command.kind === 'change' || command.kind === 'job' ? 'unknown' : 'failed', message: reason instanceof Error ? reason.message : String(reason) }; }
        }
        if (controller.signal.aborted) break;
        const currentAfter = parseBot2Context(await currentHost.current.snapshot()) ?? before ?? context;
        const sameDocument = currentAfter.tabId === run.context.tabId && currentAfter.surface === run.context.surface &&
          JSON.stringify(currentAfter.book) === JSON.stringify(run.context.book);
        const expectedRevision = currentAfter.revision === run.context.revision || command.action === 'viewer.edit_pdf' && receipt.status === 'done';
        const after = sameDocument && !contextChanged && expectedRevision ? currentAfter : run.context;
        setWorking('Checking action result');
        run.context = after;
        step = parseStep(await request(`/turns/${id}/receipt`, post({ receipt, context: after }, controller.signal)));
      }
      if (controller.signal.aborted) return;
      await reloadHistory();
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : String(reason));
        if (run?.sessionId) {
          try { setSession(parseSession(await request(`/sessions/${encodeURIComponent(run.sessionId)}`))); } catch { /* Retain the last verified transcript. */ }
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        if (active.current === run) active.current = null;
        setBusy(false); setWorking(undefined); setPendingQuestion(undefined);
      }
    }
  };

  const cancel = async () => {
    const run = active.current;
    if (!run && !abandoned) return;
    run?.controller.abort();
    setBusy(true);
    setWorking('Cancelling');
    try {
      const context = run?.context ?? parseBot2Context(await currentHost.current.snapshot());
      if (!context) throw new Error('The PDFit context is unavailable.');
      const turnId = run?.id ?? abandoned!.id;
      const sessionId = run?.sessionId ?? session?.id;
      const result = await request(`/turns/${turnId}/cancel`, post({ tabId: context.tabId, sessionId, context }));
      if (result) setSession(parseStep(result).session);
      else if (sessionId) await chooseSession(sessionId);
    } catch (reason) { setError(`Cancellation status unknown. ${reason instanceof Error ? reason.message : String(reason)}`); }
    finally { setWorking(undefined); setBusy(false); setPendingQuestion(undefined); active.current = null; }
  };

  return <>
    <Tooltip title="Bot2"><IconButton data-testid={surface === 'viewer' ? 'viewer-bot2-toggle' : 'library-bot2-toggle'} aria-haspopup="dialog" aria-label="Bot2"
      aria-controls={open ? panelId : undefined} aria-expanded={open} color={open ? 'primary' : 'default'} onClick={() => setOpen(value => !value)}
      sx={surface === 'viewer' ? { flexDirection: 'column', borderRadius: 1, gap: 0.25, px: 0.8, py: 0.4 } : { position: 'fixed', right: 18, bottom: 78, zIndex: 45, width: 46, height: 46, color: 'primary.main', bgcolor: 'background.paper', border: '1px solid', borderColor: 'primary.main', boxShadow: 3 }}>
      <AutoAwesomeOutlinedIcon fontSize={surface === 'viewer' ? 'small' : 'medium'} />{surface === 'viewer' && <Typography fontSize="0.625rem" lineHeight={1}>Bot2</Typography>}
    </IconButton></Tooltip>
    {open && <Portal><Paper id={panelId} role="dialog" aria-label="Bot2" aria-modal={false} data-testid="bot2-panel" elevation={16}
      sx={{ position: 'fixed', right: { xs: 6, md: 14 }, top: { xs: 58, md: 72 }, zIndex: 1200, width: { xs: 'calc(100vw - 12px)', sm: 440 }, height: 'min(760px, calc(100dvh - 95px))', minHeight: 240, maxWidth: 'calc(100vw - 12px)', maxHeight: 'calc(100dvh - 72px)', resize: 'both', overflow: 'hidden', display: 'flex', flexDirection: 'column', border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ p: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
        <AutoAwesomeOutlinedIcon color="primary" fontSize="small" /><Typography variant="subtitle1" fontWeight={700}>Bot2</Typography>
        <Select value={session?.id ?? ''} displayEmpty size="small" inputProps={{ 'aria-label': 'Bot2 conversation history' }} disabled={busy || loading}
          onChange={event => void chooseSession(event.target.value)} sx={{ flex: 1, minWidth: 0, '.MuiSelect-select': { py: 0.75, fontSize: 13 } }}>
          <MenuItem value="">New conversation</MenuItem>{session && !sessions.some(item => item.id === session.id) && <MenuItem value={session.id}>{session.title}</MenuItem>}
          {sessions.map(item => <MenuItem key={item.id} value={item.id}>{item.title}</MenuItem>)}
        </Select>
        <Tooltip title="New conversation"><span><IconButton size="small" disabled={busy || loading} onClick={() => { setSession(null); setError(''); }} aria-label="New Bot2 conversation"><AddIcon fontSize="small" /></IconButton></span></Tooltip>
        <IconButton size="small" aria-label="Close Bot2" onClick={() => setOpen(false)}><CloseIcon fontSize="small" /></IconButton>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 1.5 }}>
        {loading && <CircularProgress size={22} />}
        {!session && !pendingQuestion && !loading && <Typography variant="body2" color="text.secondary">Ask about your reading or ask Bot2 to operate PDFit.</Typography>}
        <Stack spacing={2}>{session?.turns.map(turn => <Reply key={turn.id} turn={turn} host={host} />)}</Stack>
        {pendingQuestion && <Paper elevation={0} sx={{ p: 1.5, mt: 1, bgcolor: 'action.selected' }}><Typography variant="body2">{pendingQuestion}</Typography></Paper>}
        {working && <Stack role="status" direction="row" spacing={1} alignItems="center" sx={{ mt: 2 }}><CircularProgress size={16} /><Typography variant="caption">{working}</Typography></Stack>}
        {abandoned && <Alert severity="warning" sx={{ mt: 1 }}>An earlier Bot2 turn is still marked as running. Cancel it to check its recorded state.</Alert>}
        {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError('')}>{error}</Alert>}
        <div ref={tail} />
      </Box>
      <Box component="form" onSubmit={event => { event.preventDefault(); void submit(); }} sx={{ p: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        {images.length > 0 && <Stack direction="row" spacing={1} sx={{ mb: 1, overflowX: 'auto' }}>{images.map((image, index) => <Box key={index} sx={{ position: 'relative', width: 62, minWidth: 62 }}>
          <Box component="img" src={`data:${image.mimeType};base64,${image.base64}`} alt={image.name} sx={{ width: '100%', height: 62, objectFit: 'cover', borderRadius: 1 }} />
          <IconButton disabled={busy} size="small" aria-label={`Remove ${image.name}`} sx={{ position: 'absolute', right: 0, top: 0, bgcolor: 'background.paper', p: 0 }} onClick={() => setImages(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
        </Box>)}</Stack>}
        {pdfs.length > 0 && <Stack direction="row" spacing={0.5} sx={{ mb: 1, overflowX: 'auto' }}>{pdfs.map((file, index) => <Paper key={index} variant="outlined" sx={{ px: 1, display: 'flex', alignItems: 'center' }}>
          <Typography variant="caption" noWrap sx={{ maxWidth: 160 }}>{file.name}</Typography>
          <IconButton size="small" disabled={busy} aria-label={`Remove ${file.name}`} onClick={() => setPdfs(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
        </Paper>)}</Stack>}
        <Stack direction="row" spacing={1} alignItems="flex-end">
          <input type="file" ref={upload} accept="image/png,image/jpeg,image/webp" multiple hidden onChange={event => void attach(event.target.files)} />
          <IconButton aria-label="Attach images to Bot2" color="primary" disabled={busy || images.length >= 3} onClick={() => upload.current?.click()}><AttachFileIcon fontSize="small" /></IconButton>
          <input type="file" ref={pdfUpload} accept="application/pdf,.pdf" multiple hidden onChange={event => void attachPdfs(event.target.files)} />
          <Tooltip title="Attach PDFs for library upload"><Button size="small" disabled={busy || pdfs.length >= 3} onClick={() => pdfUpload.current?.click()} sx={{ minWidth: 38, px: 0.5 }}>PDF</Button></Tooltip>
          <TextField aria-label="Bot2 question" inputProps={{ maxLength: 32000, 'aria-label': 'Bot2 question' }} data-testid="bot2-question" size="small" multiline maxRows={5} fullWidth placeholder="Ask Bot2" value={question} disabled={busy}
            onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
          {busy || abandoned ? <IconButton aria-label="Cancel Bot2 turn" color="error" onClick={() => void cancel()}><StopCircleOutlinedIcon /></IconButton> : <IconButton aria-label="Send Bot2 question" type="submit" color="primary" disabled={(!question.trim() && !images.length) || loading}><SendRoundedIcon /></IconButton>}
        </Stack>
      </Box>
    </Paper></Portal>}
  </>;
}
