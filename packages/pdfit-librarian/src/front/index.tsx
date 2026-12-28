import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, MenuItem, Paper, Select, Stack, TextField, Tooltip, Typography } from '@mui/material';
import LocalLibraryOutlinedIcon from '@mui/icons-material/LocalLibraryOutlined';
import CloseIcon from '@mui/icons-material/Close';
import AddIcon from '@mui/icons-material/Add';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import StopCircleOutlinedIcon from '@mui/icons-material/StopCircleOutlined';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { LIBRARIAN_PATH, isLibrarianId, isRecord, parseLibrarianContext, parseLibrarianSession, parseLibrarianStep, type LibrarianCommand, type LibrarianContext, type LibrarianReceipt,
  type LibrarianSession, type LibrarianSessionSummary, type LibrarianStep, type LibrarianTurn, type LibrarianImage } from '../common/protocol/librarian/index.js';
import { approvalFor, executeBrowserAction, type Approval } from './actions.js';
import { Artifact } from './artifacts.js';
import { librarianText, type LibrarianText } from './messages.js';
import { internalHref } from './links.js';

export type LibrarianHost = {
  snapshot(): LibrarianContext | Promise<LibrarianContext>;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};

class LibrarianRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await window.fetch(LIBRARIAN_PATH + path, init);
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    throw new LibrarianRequestError(isRecord(data) && typeof data.error === 'string' ? data.error : `Librarian request failed (${response.status}).`, response.status);
  }
  return response.status === 204 ? null : response.json();
}

const post = (body: object, signal?: AbortSignal): RequestInit => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal });

function waitForProgress(signal: AbortSignal, ms = 500) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timeout = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    function abort() { window.clearTimeout(timeout); reject(signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function reliableRequest(path: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try { return await request(path, init); }
    catch (error) {
      signal.throwIfAborted();
      const transient = error instanceof TypeError || error instanceof LibrarianRequestError && [408, 429, 502, 503, 504].includes(error.status);
      if (!transient || attempt >= 3) throw error;
      await waitForProgress(signal, 500 * 2 ** attempt);
    }
  }
}

function sessionSummary(value: unknown): value is LibrarianSessionSummary {
  return isRecord(value) && isLibrarianId(value.id) && typeof value.title === 'string' && typeof value.updatedAt === 'string';
}

function parseSession(value: unknown): LibrarianSession {
  if (isRecord(value) && 'session' in value) value = value.session;
  const session = parseLibrarianSession(value);
  if (!session) throw new Error('Invalid Librarian conversation.');
  return session;
}

function parseStep(value: unknown): LibrarianStep {
  const step = parseLibrarianStep(value);
  if (!step) throw new Error('Invalid Librarian execution state.');
  return step;
}

function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const data = crypto.getRandomValues(new Uint8Array(16));
  data[6] = data[6] & 15 | 64; data[8] = data[8] & 63 | 128;
  const raw = [...data].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

// Kept across a reload of the same tab, so that a running turn can be picked up again.
const TAB_KEY = 'pdfit-librarian-tab';
const OPEN_KEY = 'pdfit-librarian-open';
const stored = (key: string) => { try { return window.sessionStorage.getItem(key); } catch { return null; } };
const remember = (key: string, value: string) => { try { window.sessionStorage.setItem(key, value); } catch { /* Storage can be disabled. */ } };
let tabId: string | undefined;
function librarianTabId() {
  if (tabId) return tabId;
  const saved = stored(TAB_KEY);
  tabId = isLibrarianId(saved) ? saved : uuid();
  remember(TAB_KEY, tabId);
  return tabId;
}

function Reply({ turn, t }: { turn: LibrarianTurn; t: LibrarianText }) {
  return <Stack spacing={1.25}>
    <Paper elevation={0} sx={{ p: 1.5, bgcolor: 'action.selected', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}><Typography variant="body2" fontWeight={500}>{turn.question === '첨부 이미지' ? t.imageAttachment : turn.question}</Typography></Paper>
    {turn.steps.length > 0 && <Box component="details" open={turn.status === 'running' || turn.status === 'incomplete'} sx={{ color: 'text.secondary', fontSize: 13 }}>
      <summary>{t.actions(turn.steps.length)} · {t.status[turn.status]}</summary>
      <Stack component="ul" spacing={0.5} sx={{ pl: 2.5, mb: 0.5 }}>{turn.steps.map(step => <Box component="li" key={step.id}>
        <Typography variant="body2">{step.label} · {t.status[step.status]}</Typography>{step.message && <Typography variant="caption">{step.message}</Typography>}
      </Box>)}</Stack>
    </Box>}
    {turn.answer && <Box data-testid="librarian-answer" sx={(theme) => ({
      fontSize: '0.9rem', overflowWrap: 'anywhere',
      '& a[href]': theme.palette.mode === 'dark' ? {
        color: '#8ab4f8', textUnderlineOffset: '0.15em',
        '&:visited': { color: '#c4a7ff' },
      } : {},
      '& pre': { overflow: 'auto', bgcolor: 'action.hover', p: 1 },
      '& table': { borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem' },
      '& td, & th': { p: 0.5, border: '1px solid', borderColor: 'divider' },
      '& p': { mt: 0, mb: 1 },
    })}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: () => null, a: ({ href, children }) => {
        // A cited page opens beside the library, so the conversation stays on screen.
        if (internalHref(href) || href && /^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        return <span>{children}</span>;
      } }}>{turn.answer}</ReactMarkdown>
    </Box>}
    {turn.artifacts.map(artifact => <Artifact key={artifact.id} artifact={artifact} />)}
    {!!turn.rounds?.length && <Box component="details" sx={{ fontSize: 12, color: 'text.secondary' }}>
      <summary>{t.rounds(turn.rounds.length, (turn.rounds.reduce((sum, round) => sum + round.elapsedMs, 0) / 1000).toFixed(1))}</summary>
      {turn.rounds.map(round => <Typography key={round.number} variant="caption" component="div" sx={{ overflowWrap: 'anywhere' }}>
        #{round.number} · {(round.elapsedMs / 1000).toFixed(1)}초{round.queueMs !== undefined ? ` · 대기 ${(round.queueMs / 1000).toFixed(1)}초` : ''}
        {round.firstTokenMs !== undefined ? ` · 첫 토큰 ${(round.firstTokenMs / 1000).toFixed(1)}초` : ''}
        {round.promptTokens !== undefined ? ` · 입력 ${round.promptTokens.toLocaleString()} 토큰` : ''}
        {round.cachedTokens !== undefined ? ` · 캐시 적중 ${round.cachedTokens.toLocaleString()}${round.promptTokens ? ` (${(100 * round.cachedTokens / round.promptTokens).toFixed(1)}%)` : ''}` : ' · 캐시 사용량 미보고'}
        {round.backend ? ` · ${round.backend}` : ''}
        {round.model ? ` · ${round.model}` : ''}
        {round.affinity !== undefined ? ` · 릴레이 세션 ${round.affinity ? '지정' : '미지정'}` : ''}
        {round.sharedPrefixCharacters !== undefined ? ` · 동일 입력 접두사 ${round.sharedPrefixCharacters.toLocaleString()}자(로컬 비교)` : ''}
      </Typography>)}
    </Box>}
    {turn.status !== 'complete' && turn.status !== 'running' && <Alert severity={turn.status === 'failed' ? 'error' : 'warning'}>{t.status[turn.status]}</Alert>}
  </Stack>;
}

/** The app's standard popup: title bar that raises and moves it, resize corner, close, Escape. */
export type LibrarianFrame = ComponentType<{ kind: 'bot'; id: string; testId: string; title: string; icon: ReactNode;
  actions: ReactNode; onClose: () => void; children: ReactNode }>;

export function LibrarianAssistant({ host, Frame }: { host: LibrarianHost; Frame: LibrarianFrame }) {
  const [open, setOpen] = useState(() => stored(OPEN_KEY) === '1');
  const [sessions, setSessions] = useState<LibrarianSessionSummary[]>([]);
  const [session, setSession] = useState<LibrarianSession | null>(null);
  const [question, setQuestion] = useState('');
  const [pdfs, setPdfs] = useState<File[]>([]);
  const [images, setImages] = useState<LibrarianImage[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState<string>();
  const [pendingQuestion, setPendingQuestion] = useState<string>();
  const [connection, setConnection] = useState<'owner' | 'observer'>();
  const [approval, setApproval] = useState<Approval & { decide: (approved: boolean) => void }>();
  const runningTurn = session?.turns.find(turn => turn.status === 'running');
  const [elapsed, setElapsed] = useState(Date.now());
  const panelId = useId();
  const t = librarianText();
  const launcherRef = useRef<HTMLButtonElement>(null);
  // Set once the running conversation was looked up after mounting.
  const resumed = useRef(false);
  const currentHost = useRef(host);
  currentHost.current = host;
  const tabHost = useMemo<LibrarianHost>(() => ({
    snapshot: async () => ({ ...await currentHost.current.snapshot(), tabId: librarianTabId() }),
    execute: (action, args) => currentHost.current.execute(action, args),
  }), []);
  type ActiveRun = { id: string; controller: AbortController; sessionId?: string; context: LibrarianContext; consumerId: string;
    attachments: LibrarianImage[]; uploads: File[]; unsubmitted?: { receipt: LibrarianReceipt; context: LibrarianContext } };
  const active = useRef<ActiveRun | null>(null);
  const recoverable = useRef<ActiveRun | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const upload = useRef<HTMLInputElement>(null);
  const pdfUpload = useRef<HTMLInputElement>(null);
  const snapshot = async () => parseLibrarianContext(await tabHost.snapshot());
  const attach = async (files: FileList | File[] | null) => {
    if (!files || busy) return;
    try {
      const batch = Array.from(files).slice(0, Math.max(0, 3 - images.length));
      if (batch.length !== files.length) throw new Error(t.imageLimit);
      const loaded = await Promise.all(batch.map(file => new Promise<LibrarianImage>((resolve, reject) => {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3_000_000) return reject(new Error(t.imageType));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('The image could not be read.'));
        reader.onload = () => typeof reader.result === 'string' && reader.result.includes(',')
          ? resolve({ name: file.name.slice(0, 200), mimeType: file.type as LibrarianImage['mimeType'], base64: reader.result.split(',', 2)[1] })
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
    if (!Array.isArray(list) || !list.every(sessionSummary)) throw new Error('Invalid Librarian session history.');
    setSessions(list);
    return isRecord(value) && isLibrarianId(value.running) ? value.running : undefined;
  }, []);

  useEffect(() => { remember(OPEN_KEY, open ? '1' : '0'); }, [open]);
  // Opening the panel returns to a conversation that is still running, for example after a reload.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void (async () => {
      const running = await reloadHistory();
      if (!current || resumed.current) return;
      resumed.current = true;
      if (!running || active.current) return;
      const found = parseSession(await request(`/sessions/${running}`));
      if (current) setSession(previous => previous ?? found);
    })().catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [open, reloadHistory]);
  useEffect(() => { followEnd.current = true; }, [session?.id, pendingQuestion]);
  // Follow a streaming reply only while the reader is already at the end; an approval card is always shown.
  useEffect(() => { if ((followEnd.current || approval) && log.current) log.current.scrollTop = log.current.scrollHeight; }, [session, pendingQuestion, working, open, approval]);
  useEffect(() => () => { active.current?.controller.abort(); }, []);
  useEffect(() => {
    if (!runningTurn && !busy) return;
    const timer = window.setInterval(() => setElapsed(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runningTurn?.id, busy]);

  const chooseSession = async (id: string) => {
    setConnection(undefined);
    if (!id) { setSession(null); setError(''); return; }
    setLoading(true); setError('');
    try { setSession(parseSession(await request(`/sessions/${encodeURIComponent(id)}`))); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  };

  const decide = (card: Approval, signal: AbortSignal) => new Promise<boolean>((resolve, reject) => {
    const abort = () => { setApproval(undefined); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    setOpen(true);
    setApproval({ ...card, decide: approved => { signal.removeEventListener('abort', abort); setApproval(undefined); resolve(approved); } });
  });

  const driveRun = async (run: ActiveRun, initial: LibrarianStep) => {
    const { id, controller, attachments, uploads, consumerId } = run;
    active.current = run;
    recoverable.current = run;
    setBusy(true);
    setConnection('owner');
    setError('');
    try {
      const executed = new Set<string>();
      let step = initial;
      const sendReceipt = async () => {
        if (!run.unsubmitted) throw new Error('The action receipt is unavailable.');
        const result = parseStep(await reliableRequest(`/turns/${id}/receipt`, post({ ...run.unsubmitted, consumerId }, controller.signal), controller.signal));
        run.unsubmitted = undefined;
        return result;
      };
      const executionHost: LibrarianHost = {
        snapshot: tabHost.snapshot,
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
          const attachment = Number.isInteger(args.attachment) ? attachments[Number(args.attachment) - 1] : undefined;
          if (action === 'host.image_attachment') {
            if (!attachment) throw new Error('The referenced attachment is unavailable.');
            return { imageBase64: attachment.base64, mimeType: attachment.mimeType };
          }
          if (action === 'cover.upload' && args.attachment !== undefined) {
            if (!attachment) throw new Error('The referenced attachment is unavailable.');
            return tabHost.execute(action, { ...args, imageBase64: attachment.base64, mimeType: attachment.mimeType });
          }
          return tabHost.execute(action, args);
        },
      };
      const runCommand = async (command: LibrarianCommand): Promise<LibrarianReceipt> => {
        const failed = (reason: unknown): LibrarianReceipt => ({ commandId: command.id, status: 'failed', message: reason instanceof Error ? reason.message : String(reason) });
        // The command stays claimable until it begins, so a reload during an approval asks again.
        let approved = false, refused: LibrarianReceipt | undefined;
        try {
          const card = await approvalFor(command, controller.signal);
          if (card) { setWorking(t.approval); approved = await decide(card, controller.signal); }
        } catch (reason) {
          controller.signal.throwIfAborted();
          refused = failed(reason);
        }
        await reliableRequest(`/turns/${id}/begin`, post({ tabId: run.context.tabId, consumerId, commandId: command.id }, controller.signal), controller.signal);
        if (refused) return refused;
        setWorking(command.label);
        const before = await snapshot();
        if (!before || before.tabId !== run.context.tabId) return failed(t.documentChanged);
        try { return await executeBrowserAction(command, before, executionHost, controller.signal, approved); }
        catch (reason) { return { ...failed(reason), status: command.kind === 'change' || command.kind === 'job' ? 'unknown' : 'failed' }; }
      };
      if (run.unsubmitted) step = await sendReceipt();
      while (!controller.signal.aborted) {
        run.sessionId = step.session.id;
        setSession(step.session);
        if (step.connection === 'observer') { setConnection('observer'); break; }
        const command = step.command;
        if (!command) {
          const turn = step.session.turns.find(item => item.id === id);
          if (!turn || turn.status !== 'running') break;
          setWorking(turn.activity?.label ?? (turn.activity?.phase === 'queued' ? t.queued : turn.activity?.phase === 'generating' ? t.generating : turn.steps.find(item => item.status === 'running')?.label ?? t.working));
          await waitForProgress(controller.signal, turn.activity?.phase === 'browser' ? 150 : turn.activity?.phase === 'generating' ? 300 : 600);
          const result = await reliableRequest(`/turns/${id}/next`, post({ tabId: run.context.tabId, consumerId, context: await snapshot() ?? undefined, cursor: step.cursor }, controller.signal), controller.signal);
          if (result) step = parseStep(result);
          continue;
        }
        if (executed.has(command.id)) throw new Error(t.alreadyExecuted);
        executed.add(command.id);
        const heartbeat = window.setInterval(() => { void request(`/turns/${id}/heartbeat`, post({ tabId: run.context.tabId, commandId: command.id }, controller.signal)).catch(() => undefined); }, 15_000);
        let receipt: LibrarianReceipt;
        try { receipt = await runCommand(command); }
        finally { window.clearInterval(heartbeat); }
        if (controller.signal.aborted) break;
        setWorking(t.checking);
        run.context = await snapshot() ?? run.context;
        run.unsubmitted = { receipt, context: run.context };
        step = await sendReceipt();
      }
      if (controller.signal.aborted) return;
      if (step.session.turns.find(item => item.id === id)?.status !== 'running') recoverable.current = null;
      await reloadHistory();
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : String(reason));
        if (run.sessionId) {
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

  const submit = async () => {
    const text = question.trim();
    if ((!text && !images.length) || busy || loading || active.current || runningTurn) return;
    setBusy(true); setError(''); setPendingQuestion(text || t.imageAttachment); setWorking(t.reading);
    const controller = new AbortController();
    const id = uuid();
    let run: ActiveRun | undefined;
    try {
      const context = await snapshot();
      if (!context) throw new Error('The PDFit context is unavailable.');
      run = { id, controller, sessionId: session?.id, context, consumerId: uuid(), attachments: images, uploads: pdfs };
      active.current = run;
      const step = parseStep(await reliableRequest('/turns', post({ sessionId: session?.id, turnId: id, question: text, context, images: run.attachments,
        uploads: run.uploads.map(file => ({ name: file.name, size: file.size })) }, controller.signal), controller.signal));
      setQuestion('');
      setImages([]); setPdfs([]); setPendingQuestion(undefined);
      await driveRun(run, step);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted && active.current === run) active.current = null;
      if (!controller.signal.aborted) { setBusy(false); setWorking(undefined); setPendingQuestion(undefined); }
    }
  };

  // Opening a saved conversation observes the actual server state. If the turn belongs to
  // this tab, safely reconnect the browser execution instead.
  useEffect(() => {
    if (!open || busy || loading || !runningTurn || !session) return;
    const controller = new AbortController();
    const turnId = runningTurn.id;
    void (async () => {
      try {
        const context = await snapshot();
        if (!context) return;
        let cursor: string | undefined;
        while (!controller.signal.aborted) {
          const result = await reliableRequest(`/turns/${turnId}/next`, post({ tabId: context.tabId, context, claim: false, cursor }, controller.signal), controller.signal);
          if (result) {
            const step = parseStep(result);
            setSession(step.session);
            cursor = step.cursor;
            setConnection(step.connection);
            if (step.session.turns.find(turn => turn.id === turnId)?.status !== 'running') return;
            if (step.connection === 'owner' && !active.current) {
              const previous = recoverable.current?.id === turnId ? recoverable.current : undefined;
              const run: ActiveRun = previous ? { ...previous, controller: new AbortController() } : { id: turnId, sessionId: session.id, context,
                controller: new AbortController(), consumerId: uuid(), attachments: [], uploads: [] };
              await driveRun(run, step);
              return;
            }
          }
          await waitForProgress(controller.signal, 2000);
        }
      } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    })();
    return () => controller.abort();
    // The running turn ID and open state define the lifetime of the observer.
  }, [open, busy, loading, runningTurn?.id, session?.id]);

  const cancel = async () => {
    const run = active.current;
    if (!run && !runningTurn) return;
    run?.controller.abort();
    setBusy(true);
    setWorking(t.cancelling);
    try {
      const context = run?.context ?? await snapshot();
      if (!context) throw new Error('The PDFit context is unavailable.');
      const turnId = run?.id ?? runningTurn!.id;
      const sessionId = run?.sessionId ?? session?.id;
      const result = await request(`/turns/${turnId}/cancel`, post({ tabId: context.tabId, sessionId, context }));
      if (result) setSession(parseStep(result).session);
      else if (sessionId) await chooseSession(sessionId);
    } catch (reason) { setError(`${t.cancelUnknown} ${reason instanceof Error ? reason.message : String(reason)}`); }
    finally { setWorking(undefined); setBusy(false); setPendingQuestion(undefined); active.current = null; recoverable.current = null; }
  };

  const close = () => { setOpen(false); launcherRef.current?.focus(); };
  return <>
    <Tooltip title={t.name}><IconButton ref={launcherRef} data-testid="library-bot-toggle" aria-haspopup="dialog" aria-label={t.name}
        aria-controls={open ? panelId : undefined} aria-expanded={open} onClick={() => setOpen(value => !value)}
        sx={{ position: 'fixed', right: 18, bottom: 78, zIndex: 30, width: 46, height: 46, color: 'primary.main', bgcolor: 'background.paper', border: '1px solid', borderColor: 'primary.main', boxShadow: 3 }}>
      <LocalLibraryOutlinedIcon />
    </IconButton></Tooltip>
    {open && <Frame kind="bot" id={panelId} testId="librarian-panel" title={t.name} icon={<LocalLibraryOutlinedIcon color="primary" fontSize="small" />} onClose={close}
      actions={<>
        <Select value={session?.id ?? ''} displayEmpty size="small" inputProps={{ 'aria-label': t.history }} disabled={busy || loading}
          onChange={event => void chooseSession(event.target.value)} sx={{ flex: 1, minWidth: 0, '.MuiSelect-select': { py: 0.5, fontSize: 13 } }}>
          <MenuItem value="">{t.newConversation}</MenuItem>{session && !sessions.some(item => item.id === session.id) && <MenuItem value={session.id}>{session.title}</MenuItem>}
          {sessions.map(item => <MenuItem key={item.id} value={item.id}>{item.title}</MenuItem>)}
        </Select>
        <Tooltip title={t.newConversation}><span><IconButton size="small" disabled={busy || loading} onClick={() => { setSession(null); setError(''); }} aria-label={t.newConversation}><AddIcon fontSize="small" /></IconButton></span></Tooltip>
      </>}>
      <Box ref={log} role="log" aria-label={t.name} onScroll={event => { const { scrollTop, clientHeight, scrollHeight } = event.currentTarget; followEnd.current = scrollHeight - scrollTop - clientHeight < 48; }}
        sx={{ flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', p: 1.5 }}>
        {loading && <CircularProgress size={22} />}
        {!session && !pendingQuestion && !loading && <Typography variant="body2" color="text.secondary">{t.empty}</Typography>}
        <Stack spacing={2}>{session?.turns.map(turn => <Reply key={turn.id} turn={turn} t={t} />)}</Stack>
        {pendingQuestion && <Paper elevation={0} sx={{ p: 1.5, mt: 1, bgcolor: 'action.selected' }}><Typography variant="body2">{pendingQuestion}</Typography></Paper>}
        {approval && <Paper variant="outlined" role="group" aria-label={t.approval} data-testid="librarian-approval" sx={{ mt: 2, p: 1.5, borderColor: 'warning.main' }}>
          <Typography variant="caption" color="text.secondary">{t.approval}</Typography>
          <Typography variant="body2" fontWeight={600}>{approval.title}</Typography>
          <Box component="ul" sx={{ pl: 2.5, my: 1, maxHeight: 180, overflow: 'auto', fontSize: 13, overflowWrap: 'anywhere' }}>{approval.items.map((item, index) => <li key={index}>{item}</li>)}</Box>
          {approval.note && <Alert severity="warning" sx={{ mb: 1 }}>{approval.note}</Alert>}
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button size="small" data-testid="librarian-decline" onClick={() => approval.decide(false)}>{t.decline}</Button>
            <Button size="small" variant="contained" data-testid="librarian-approve" onClick={() => approval.decide(true)}>{t.approve}</Button>
          </Stack>
        </Paper>}
        {!approval && (working || runningTurn) && <Stack role="status" direction="row" spacing={1} alignItems="center" sx={{ mt: 2 }}><CircularProgress size={16} /><Typography variant="caption">{working ?? runningTurn?.activity?.label ?? (connection === 'observer' ? t.observing : t.checkingServer)}{runningTurn?.activity && ` · ${t.seconds(Math.max(0, Math.floor((elapsed - runningTurn.activity.startedAt) / 1000)))}`}</Typography></Stack>}
        {runningTurn?.status === 'running' && !busy && connection === 'observer' && <Alert severity="info" sx={{ mt: 1 }}>{t.observerNotice}</Alert>}
        {!runningTurn && !busy && session?.turns.at(-1)?.status === 'incomplete' && <Button size="small" onClick={() => setQuestion(session.turns.at(-1)!.question)}>{t.rewrite}</Button>}
        {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError('')}>{error}</Alert>}
      </Box>
      <Box component="form" onSubmit={event => { event.preventDefault(); void submit(); }} sx={{ p: 1, pr: 3, borderTop: '1px solid', borderColor: 'divider' }}>
        {images.length > 0 && <Stack direction="row" spacing={1} sx={{ mb: 1, overflowX: 'auto' }}>{images.map((image, index) => <Box key={index} sx={{ position: 'relative', width: 62, minWidth: 62 }}>
          <Box component="img" src={`data:${image.mimeType};base64,${image.base64}`} alt={image.name} sx={{ width: '100%', height: 62, objectFit: 'cover', borderRadius: 1 }} />
          <IconButton disabled={busy} size="small" aria-label={t.remove(image.name)} sx={{ position: 'absolute', right: 0, top: 0, bgcolor: 'background.paper', p: 0 }} onClick={() => setImages(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
        </Box>)}</Stack>}
        {pdfs.length > 0 && <Stack direction="row" spacing={0.5} sx={{ mb: 1, overflowX: 'auto' }}>{pdfs.map((file, index) => <Paper key={index} variant="outlined" sx={{ px: 1, display: 'flex', alignItems: 'center' }}>
          <Typography variant="caption" noWrap sx={{ maxWidth: 160 }}>{file.name}</Typography>
          <IconButton size="small" disabled={busy} aria-label={t.remove(file.name)} onClick={() => setPdfs(previous => previous.filter((_, i) => i !== index))}><CloseIcon fontSize="small" /></IconButton>
        </Paper>)}</Stack>}
        <Stack direction="row" spacing={0.5} alignItems="flex-end">
          <input type="file" ref={upload} accept="image/png,image/jpeg,image/webp" multiple hidden onChange={event => void attach(event.target.files)} />
          <Tooltip title={t.attachImages}><span><IconButton aria-label={t.attachImages} color="primary" disabled={busy || images.length >= 3} onClick={() => upload.current?.click()}><AttachFileIcon fontSize="small" /></IconButton></span></Tooltip>
          <input type="file" ref={pdfUpload} accept="application/pdf,.pdf" multiple hidden onChange={event => void attachPdfs(event.target.files)} />
          <Tooltip title={t.attachPdfs}><span><Button size="small" disabled={busy || pdfs.length >= 3} onClick={() => pdfUpload.current?.click()} sx={{ minWidth: 38, px: 0.5 }}>PDF</Button></span></Tooltip>
          <TextField autoFocus inputProps={{ maxLength: 32000, 'aria-label': t.question, dir: 'auto' }} data-testid="librarian-question" size="small" multiline maxRows={5} fullWidth placeholder={t.question} value={question} disabled={busy || !!runningTurn}
            onChange={event => setQuestion(event.target.value)}
            onPaste={event => {
              const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
              if (!files.length) return;
              if (!event.clipboardData.getData('text/plain')) event.preventDefault();
              void attach(files);
            }}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void submit(); } }} />
          {busy || runningTurn ? <IconButton aria-label={t.cancel} color="error" onClick={() => void cancel()}><StopCircleOutlinedIcon /></IconButton> : <IconButton aria-label={t.send} type="submit" color="primary" disabled={(!question.trim() && !images.length) || loading}><SendRoundedIcon /></IconButton>}
        </Stack>
      </Box>
    </Frame>}
  </>;
}
