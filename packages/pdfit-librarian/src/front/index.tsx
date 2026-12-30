import { Attachments, PreviewContext, type ImagePopup } from './attachments/Attachments.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, MenuItem, Paper, Select, Stack, Tooltip, Typography } from '@mui/material';
import LocalLibraryOutlinedIcon from '@mui/icons-material/LocalLibraryOutlined';
import { LIBRARIAN_PATH, isLibrarianId, isRecord, parseLibrarianContext, parseLibrarianSession, parseLibrarianStep, type LibrarianCommand, type LibrarianContext, type LibrarianReceipt,
  type LibrarianSession, type LibrarianSessionSummary, type LibrarianStep, type LibrarianImage } from '../common/protocol/librarian/index.js';
import { approvalFor, executeBrowserAction, type Approval } from './actions.js';
import { librarianText, type LibrarianText } from './messages.js';
import { Composer } from './Composer.js';
import { Transcript, type MarkdownView } from './Transcript.js';
import { WorkingStatus } from './WorkingStatus.js';
import { conversationFor, type Conversation } from './model/Conversation.js';
import AddIcon from '@mui/icons-material/Add';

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

/** The app's standard popup: title bar that raises and moves it, resize corner, close, Escape. */
export type LibrarianFrame = ComponentType<{ kind: 'bot'; id: string; testId: string; title: string; icon: ReactNode;
  actions: ReactNode; onClose: () => void; children: ReactNode }>;

function SessionPicker({ model, t, disabled, chooseSession }: {
  model: Conversation; t: LibrarianText; disabled: boolean; chooseSession: (id: string) => Promise<void>;
}) {
  useSyncExternalStore(model.history.subscribe, model.history.getVersion, model.history.getVersion);
  useSyncExternalStore(model.selection.subscribe, model.selection.getVersion, model.selection.getVersion);
  const sessions = model.history.value;
  const session = model.selection.value;
  return (
    <Select value={session?.id ?? ''} displayEmpty size="small" inputProps={{ 'aria-label': t.history }} disabled={disabled}
      onChange={event => void chooseSession(event.target.value)} sx={{ flex: 1, minWidth: 0, '.MuiSelect-select': { py: 0.5, fontSize: 13 } }}>
      <MenuItem value="">{t.newConversation}</MenuItem>{session && !sessions.some(item => item.id === session.id) && <MenuItem value={session.id}>{session.title}</MenuItem>}
      {sessions.map(item => <MenuItem key={item.id} value={item.id}>{item.title}</MenuItem>)}
    </Select>
  );
}

export function LibrarianAssistant({ Preview, Markdown, host, Frame }: { host: LibrarianHost; Frame: LibrarianFrame; Markdown: MarkdownView; Preview: ImagePopup }) {
  const [open, setOpen] = useState(() => stored(OPEN_KEY) === '1');
  const model = useMemo(() => conversationFor(host), []);
  useSyncExternalStore(model.selection.subscribe, model.selection.getVersion, model.selection.getVersion);
  const session = model.selection.value;
  const runningId = session?.runningId;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<string>();
  const [connection, setConnection] = useState<'owner' | 'observer'>();
  const [approval, setApproval] = useState<Approval & { decide: (approved: boolean) => void }>();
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
  const content = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const snapshot = async () => parseLibrarianContext(await tabHost.snapshot());
  const opening = useRef<Promise<unknown>>();
  const toggle = () => {
    if (!open) {
      opening.current = request('/sessions');
      void opening.current.catch(() => {});
    }
    setOpen(!open);
  };
  const reloadHistory = useCallback(async (read = request('/sessions'), current: () => boolean = () => true) => {
    const value = await read;
    if (!current()) return;
    const list = isRecord(value) ? value.sessions : value;
    if (!Array.isArray(list) || !list.every(sessionSummary)) throw new Error('Invalid Librarian session history.');
    model.acceptHistory(list);
    return isRecord(value) && isLibrarianId(value.running) ? value.running : undefined;
  }, [model]);

  useEffect(() => { remember(OPEN_KEY, open ? '1' : '0'); }, [open]);
  // Opening the panel returns to a conversation that is still running, for example after a reload.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void (async () => {
      const read = opening.current;
      opening.current = undefined;
      const running = await reloadHistory(read, () => current);
      if (!current || resumed.current) return;
      resumed.current = true;
      if (!running || active.current) return;
      const found = parseSession(await request(`/sessions/${running}`));
      if (current && !model.selection.value) model.accept(found);
    })().catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [open, reloadHistory, model]);
  // Follow actual changes in transcript height without subscribing the panel
  // to streamed text. Leave a reader who scrolled up at their chosen position.
  useLayoutEffect(() => { followEnd.current = true; }, [session?.id, pendingQuestion]);
  useLayoutEffect(() => {
    const element = log.current;
    if (!open || !element || !content.current) return;
    const follow = () => { if (followEnd.current || approval) element.scrollTop = element.scrollHeight; };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [open, session?.id, pendingQuestion, approval]);
  useEffect(() => () => { active.current?.controller.abort(); }, []);

  const chooseSession = async (id: string) => {
    setConnection(undefined);
    if (!id) { model.accept(null); setError(''); return; }
    setLoading(true); setError('');
    try { model.accept(parseSession(await request(`/sessions/${encodeURIComponent(id)}`))); }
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
          if (card) { model.working.set(t.approval); approved = await decide(card, controller.signal); }
        } catch (reason) {
          controller.signal.throwIfAborted();
          refused = failed(reason);
        }
        await reliableRequest(`/turns/${id}/begin`, post({ tabId: run.context.tabId, consumerId, commandId: command.id }, controller.signal), controller.signal);
        if (refused) return refused;
        model.working.set(command.label);
        const before = await snapshot().catch(() => null);
        if (!before || before.tabId !== run.context.tabId) return failed(t.documentChanged);
        try { return await executeBrowserAction(command, before, executionHost, controller.signal, approved); }
        catch (reason) { return { ...failed(reason), status: command.kind === 'change' || command.kind === 'job' ? 'unknown' : 'failed' }; }
      };
      if (run.unsubmitted) step = await sendReceipt();
      while (!controller.signal.aborted) {
        run.sessionId = step.session.id;
        model.accept(step.session);
        if (step.connection === 'observer') { setConnection('observer'); break; }
        const command = step.command;
        if (!command) {
          const turn = step.session.turns.find(item => item.id === id);
          if (!turn || turn.status !== 'running') break;
          model.working.set(turn.activity?.label ?? (turn.activity?.phase === 'compacting' ? t.compacting : turn.activity?.phase === 'queued' ? t.queued : turn.activity?.phase === 'generating' ? t.generating(turn.activity.prefill) : turn.steps.find(item => item.status === 'running')?.label ?? t.working));
          // 204 means the server cursor is unchanged. Keep polling for work
          // without replaying the last response or touching any UI subscription.
          while (!controller.signal.aborted) {
            await waitForProgress(controller.signal, turn.activity?.phase === 'browser' ? 150 : turn.activity?.phase === 'generating' ? 300 : 600);
            const result = await reliableRequest(`/turns/${id}/next`, post({ tabId: run.context.tabId, consumerId, context: await snapshot() ?? undefined, cursor: step.cursor }, controller.signal), controller.signal);
            if (result) { step = parseStep(result); break; }
          }
          continue;
        }
        if (executed.has(command.id)) throw new Error(t.alreadyExecuted);
        executed.add(command.id);
        const heartbeat = window.setInterval(() => { void request(`/turns/${id}/heartbeat`, post({ tabId: run.context.tabId, commandId: command.id }, controller.signal)).catch(() => undefined); }, 15_000);
        let receipt: LibrarianReceipt;
        try { receipt = await runCommand(command); }
        finally { window.clearInterval(heartbeat); }
        if (controller.signal.aborted) break;
        run.unsubmitted = { receipt, context: run.context };
        model.working.set(t.checking);
        const after = await snapshot().catch(() => null);
        if (after && after.tabId === run.context.tabId) run.unsubmitted.context = run.context = after;
        step = await sendReceipt();
      }
      if (controller.signal.aborted) return;
      if (step.session.turns.find(item => item.id === id)?.status !== 'running') recoverable.current = null;
      await reloadHistory();
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : String(reason));
        if (run.sessionId) {
          try { model.accept(parseSession(await request(`/sessions/${encodeURIComponent(run.sessionId)}`))); } catch { /* Retain the last verified transcript. */ }
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        if (active.current === run) active.current = null;
        setBusy(false); model.working.set(undefined); setPendingQuestion(undefined);
      }
    }
  };

  const submit = async () => {
    const text = model.question.value.trim();
    const images = model.images.value;
    const pdfs = model.pdfs.value;
    if ((!text && !images.length) || busy || loading || model.readingFiles.value || active.current || runningId) return;
    setBusy(true); setError(''); setPendingQuestion(text || t.imageAttachment); model.working.set(t.reading);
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
      model.question.set('');
      model.images.set([]); model.pdfs.set([]); setPendingQuestion(undefined);
      await driveRun(run, step);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted && active.current === run) active.current = null;
      if (!controller.signal.aborted) { setBusy(false); model.working.set(undefined); setPendingQuestion(undefined); }
    }
  };

  // Opening a saved conversation observes the actual server state. If the turn belongs to
  // this tab, safely reconnect the browser execution instead.
  useEffect(() => {
    if (!open || busy || loading || !runningId || !session) return;
    const controller = new AbortController();
    const turnId = runningId;
    void (async () => {
      try {
        const previous = recoverable.current?.id === turnId ? recoverable.current : undefined;
        const context = previous?.unsubmitted?.context ?? await snapshot();
        if (!context) return;
        let cursor: string | undefined;
        while (!controller.signal.aborted) {
          const result = await reliableRequest(`/turns/${turnId}/next`, post({ tabId: context.tabId, context, claim: false, cursor }, controller.signal), controller.signal);
          if (result) {
            const step = parseStep(result);
            model.accept(step.session);
            cursor = step.cursor;
            setConnection(step.connection);
            if (step.session.turns.find(turn => turn.id === turnId)?.status !== 'running') return;
            if (step.connection === 'owner' && !active.current) {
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
  }, [open, busy, loading, runningId, session?.id]);

  const cancel = async () => {
    const run = active.current;
    if (!run && !runningId) return;
    run?.controller.abort();
    setBusy(true);
    model.working.set(t.cancelling);
    try {
      const context = run?.context ?? await snapshot();
      if (!context) throw new Error('The PDFit context is unavailable.');
      const turnId = run?.id ?? runningId!;
      const sessionId = run?.sessionId ?? session?.id;
      const result = await request(`/turns/${turnId}/cancel`, post({ tabId: context.tabId, sessionId, context }));
      if (result) model.accept(parseStep(result).session);
      else if (sessionId) await chooseSession(sessionId);
    } catch (reason) { setError(`${t.cancelUnknown} ${reason instanceof Error ? reason.message : String(reason)}`); }
    finally { model.working.set(undefined); setBusy(false); setPendingQuestion(undefined); active.current = null; recoverable.current = null; }
  };

  const close = () => { setOpen(false); launcherRef.current?.focus(); };
  return <PreviewContext.Provider value={Preview}>
    <Tooltip title={t.name}><IconButton ref={launcherRef} data-testid="library-bot-toggle" aria-haspopup="dialog" aria-label={t.name}
        aria-controls={open ? panelId : undefined} aria-expanded={open} onClick={toggle}
        sx={{ position: 'fixed', right: 18, bottom: 78, zIndex: 30, width: 46, height: 46, color: 'primary.main', bgcolor: 'background.paper', border: '1px solid', borderColor: 'primary.main', boxShadow: 3 }}>
      <LocalLibraryOutlinedIcon />
    </IconButton></Tooltip>
    {open && <Frame kind="bot" id={panelId} testId="librarian-panel" title={t.name} icon={<LocalLibraryOutlinedIcon color="primary" fontSize="small" />} onClose={close}
      actions={<>
        <SessionPicker model={model} t={t} disabled={busy || loading} chooseSession={chooseSession} />
        <Tooltip title={t.newConversation}><span><IconButton size="small" disabled={busy || loading} onClick={() => { model.accept(null); setError(''); }} aria-label={t.newConversation}><AddIcon fontSize="small" /></IconButton></span></Tooltip>
      </>}>
      <Box data-popup-body="" ref={log} role="log" aria-label={t.name} onScroll={event => { const { scrollTop, clientHeight, scrollHeight } = event.currentTarget; followEnd.current = scrollHeight - scrollTop - clientHeight < 48; }}
        sx={{ flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', p: 1.5 }}>
        <Box ref={content}>
          {loading && <CircularProgress size={22} />}
          {!session && !pendingQuestion && !loading && <Typography variant="body2" color="text.secondary">{t.empty}</Typography>}
          {session && <Transcript Markdown={Markdown} key={session.id} model={session.transcript} t={t} />}
          {pendingQuestion && <Box sx={{ mt: 1 }}>
            <Attachments t={t} images={model.images.value} uploads={model.pdfs.value} />
            <Paper elevation={0} sx={{ p: 1.5, mt: 1, bgcolor: 'action.selected', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
              <Typography variant="body2">{pendingQuestion}</Typography>
            </Paper>
          </Box>}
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
          {!approval && <WorkingStatus model={model} running={!!runningId} observer={connection === 'observer'} t={t} />}
          {runningId && !busy && connection === 'observer' && <Alert severity="info" sx={{ mt: 1 }}>{t.observerNotice}</Alert>}
          {!runningId && !busy && session?.rewrite !== undefined && <Button size="small" onClick={() => model.question.set(session.rewrite!)}>{t.rewrite}</Button>}
          {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError('')}>{error}</Alert>}
        </Box>
      </Box>
      <Composer model={model} t={t} busy={busy} running={!!runningId} loading={loading} setError={setError}
        submit={submit} cancel={cancel} />
    </Frame>}
  </PreviewContext.Provider>;
}
