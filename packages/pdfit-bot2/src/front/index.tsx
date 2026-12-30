import { pollAttempt } from './pollAttempt.js';
import { Attachments, PreviewContext, type ImagePopup } from './attachments/Attachments.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, MenuItem, Paper, Portal, Select, Tooltip, Typography } from '@mui/material';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { BOT2_PATH, compactBot2Context, isBot2Id, isRecord, parseBot2Context, parseBot2Session, parseBot2Step, summarizeBot2Outline, type Bot2Context, type Bot2Receipt, type Bot2Session,
  type Bot2SessionSummary, type Bot2Step, type Bot2Surface, type Bot2Image, type Bot2Book } from '../common/protocol/bot2/index.js';
import { executeBrowserAction, readPageText } from './actions.js';
import { botText, type BotText } from './messages.js';
import { Composer } from './Composer.js';
import { Transcript, type MarkdownView } from './Transcript.js';
import { WorkingStatus } from './WorkingStatus.js';
import { conversationFor, type Conversation } from './model/Conversation.js';
import AddIcon from '@mui/icons-material/Add';

export type Bot2Host = {
  snapshot(): Bot2Context | Promise<Bot2Context>;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
};

class Bot2RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await window.fetch(`${BOT2_PATH}${path}`, { cache: 'no-store', ...init });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    throw new Bot2RequestError(isRecord(data) && typeof data.error === 'string' ? data.error : `Bot2 request failed (${response.status}).`, response.status);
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
    try {
      if (path.endsWith('/next')) return await pollAttempt(signal, next => request(path, { ...init, signal: next }));
      return await request(path, init);
    }
    catch (error) {
      signal.throwIfAborted();
      const transient = error instanceof TypeError || error instanceof Bot2RequestError && [408, 429, 502, 503, 504].includes(error.status);
      if (!transient || attempt >= 3) throw error;
      await waitForProgress(signal, 500 * 2 ** attempt);
    }
  }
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

/** The app's standard popup: title bar that raises and moves it, resize corner, close, Escape. */
export type Bot2Frame = ComponentType<{ kind: 'bot'; book?: Bot2Book; id: string; testId: string; title: string; icon: ReactNode;
  actions: ReactNode; onClose: () => void; children: ReactNode }>;

function SessionPicker({ model, t, disabled, chooseSession }: {
  model: Conversation; t: BotText; disabled: boolean; chooseSession: (id: string) => Promise<void>;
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

export function Bot2Assistant({ ask, Preview, Markdown, host, surface, launcher, Frame }: { host: Bot2Host; surface: Bot2Surface; launcher?: Element | null; Frame: Bot2Frame; Markdown: MarkdownView; Preview: ImagePopup; ask: (message: string, signal: AbortSignal) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const model = useMemo(() => conversationFor(host), []);
  useSyncExternalStore(model.selection.subscribe, model.selection.getVersion, model.selection.getVersion);
  const session = model.selection.value;
  const runningId = session?.runningId;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<string>();
  const [connection, setConnection] = useState<'owner' | 'observer'>();
  const panelId = useId();
  const t = botText();
  const [book, setBook] = useState<Bot2Book>();
  const launcherRef = useRef<HTMLButtonElement>(null);
  // The book whose conversation is on screen; `undefined` until the panel first looks.
  const shownBook = useRef<string>();
  // Set only after the lookup finished, so an interrupted one runs again.
  const resumedBook = useRef<string>();
  const selectionVersion = useRef(0);
  const currentHost = useRef(host);
  currentHost.current = host;
  const onPage = useCallback((page: number) => { void currentHost.current.execute('viewer.navigate', { page }).catch(() => undefined); }, []);
  type ActiveRun = { id: string; controller: AbortController; sessionId?: string; context: Bot2Context; consumerId: string;
    attachments: Bot2Image[]; uploads: File[]; unsubmitted?: { receipt: Bot2Receipt; context: Bot2Context } };
  const active = useRef<ActiveRun | null>(null);
  const recoverable = useRef<ActiveRun | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const acceptHistory = useCallback((value: unknown) => {
    const list = isRecord(value) ? value.sessions : value;
    if (!Array.isArray(list) || !list.every(sessionSummary)) throw new Error('Invalid Bot2 session history.');
    if (isRecord(value) && typeof value.contextLimit === 'number' && Number.isSafeInteger(value.contextLimit) && value.contextLimit > 0) {
      model.contextLimit.set(value.contextLimit);
    }
    model.acceptHistory(list);
  }, [model]);

  const reloadHistory = async () => acceptHistory(await request('/sessions'));
  const readHistory = useCallback(async (source: Bot2Host, opening: boolean) => {
    const snapshot = source.snapshot();
    const book = parseBot2Context(snapshot instanceof Promise ? await snapshot : snapshot)?.book;
    const key = book ? JSON.stringify([book.folder, book.filename, book.driveFileId ?? '']) : '';
    const resume = resumedBook.current !== key;
    if (!opening && !resume) return;
    const path = resume && book ? `/sessions?${new URLSearchParams({ folder: book.folder, filename: book.filename, ...(book.driveFileId && { driveFileId: book.driveFileId }) })}` : '/sessions';
    const history = request(path);
    void history.catch(() => {}); // A different book may supersede this request.
    return { book, key, resume, history };
  }, []);
  const opening = useRef<{ host: Bot2Host; read: ReturnType<typeof readHistory> }>();
  const toggle = () => {
    if (!open && !busy) {
      const read = readHistory(host, true);
      void read.catch(() => {}); // The panel may close before its effect subscribes.
      opening.current = { host, read };
    }
    setOpen(!open);
  };

  useEffect(() => {
    const version = selectionVersion.current;
    const entry = opening.current;
    opening.current = undefined;
    if (!open || busy) return;
    let current = true;
    void (async () => {
      const result = await (entry?.host === host ? entry.read : readHistory(host, !!entry));
      if (!current || !result) return;
      const { book, key, resume, history } = result;
      if (shownBook.current !== key) {
        const first = shownBook.current === undefined;
        shownBook.current = key;
        setBook(book);
        if (!first) { model.accept(null); setError(''); setConnection(undefined); }
      }
      const value = await history;
      if (!current) return;
      acceptHistory(value);
      if (!resume || version !== selectionVersion.current) return;
      if (!book) { resumedBook.current = key; return; }
      if (!isRecord(value) || !isBot2Id(value.latest)) { resumedBook.current = key; return; }
      const latest = parseSession(await request(`/sessions/${value.latest}`));
      if (!current || version !== selectionVersion.current || shownBook.current !== key || active.current) return;
      resumedBook.current = key;
      if (!model.selection.value) model.accept(latest);
    })().catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [open, busy, host, model, acceptHistory, readHistory]);
  // Follow actual changes in transcript height without subscribing the panel
  // to streamed text. Leave a reader who scrolled up at their chosen position.
  useLayoutEffect(() => { followEnd.current = true; }, [session?.id, pendingQuestion]);
  useLayoutEffect(() => {
    const element = log.current;
    if (!open || !element || !content.current) return;
    const follow = () => { if (followEnd.current) element.scrollTop = element.scrollHeight; };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [open, session?.id, pendingQuestion]);
  const preparing = useRef<AbortController>();
  useEffect(() => {
    const stop = () => {
      preparing.current?.abort();
      active.current?.controller.abort();
      active.current = recoverable.current = null;
    };
    const hide = () => {
      stop();
      setBusy(false);
      setPendingQuestion(undefined);
      model.working.set(undefined);
    };
    if (surface === 'viewer') window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      stop();
    };
  }, [surface, model]);

  const chooseSession = async (id: string) => {
    selectionVersion.current++;
    resumedBook.current = shownBook.current;
    setConnection(undefined);
    if (!id) { model.accept(null); setError(''); return; }
    setLoading(true); setError('');
    try { model.accept(parseSession(await request(`/sessions/${encodeURIComponent(id)}`))); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  };

  const driveRun = async (run: ActiveRun, initial: Bot2Step) => {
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
            const live = parseBot2Context(await currentHost.current.snapshot());
            const result = await reliableRequest(`/turns/${id}/next`, post({ tabId: run.context.tabId, consumerId, context: live && compactBot2Context(live), cursor: step.cursor }, controller.signal), controller.signal);
            if (result) { step = parseStep(result); break; }
          }
          continue;
        }
        if (executed.has(command.id)) throw new Error(t.alreadyExecuted);
        executed.add(command.id);
        await reliableRequest(`/turns/${id}/begin`, post({ tabId: run.context.tabId, consumerId, commandId: command.id }, controller.signal), controller.signal);
        model.working.set(command.label);
        const before = await Promise.resolve().then(() => currentHost.current.snapshot()).then(parseBot2Context).catch(() => null);
        let receipt: Bot2Receipt;
        const contextChanged = !before || before.tabId !== run.context.tabId || before.surface !== run.context.surface || JSON.stringify(before.book) !== JSON.stringify(run.context.book) ||
          before.revision !== run.context.revision;
        if (contextChanged || !before) {
          receipt = { commandId: command.id, status: 'failed', message: t.documentChanged };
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
              if (action === 'host.image_attachment') {
                const attachment = Number.isInteger(args.attachment) ? attachments[Number(args.attachment) - 1] : undefined;
                if (!attachment) throw new Error('The referenced reader attachment is unavailable.');
                return { imageBase64: attachment.base64, mimeType: attachment.mimeType };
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
          const heartbeat = window.setInterval(() => { void request(`/turns/${id}/heartbeat`, post({ tabId: run.context.tabId, commandId: command.id }, controller.signal)).catch(() => undefined); }, 15_000);
          try { receipt = await executeBrowserAction(command, before, executionHost, controller.signal, ask); }
          catch (reason) { receipt = { commandId: command.id, status: command.kind === 'change' || command.kind === 'job' ? 'unknown' : 'failed', message: reason instanceof Error ? reason.message : String(reason) }; }
          finally { window.clearInterval(heartbeat); }
        }
        if (controller.signal.aborted) break;
        if (command.action === 'viewer.outline') receipt.data = summarizeBot2Outline(receipt.data, Number(command.args.offset ?? 0), Number(command.args.limit ?? 25));
        if (command.action === 'viewer.state' && isRecord(receipt.data)) receipt.data = { ...receipt.data, outline: summarizeBot2Outline(receipt.data.outline) };
        run.unsubmitted = { receipt, context: run.context };
        model.working.set(t.checking);
        const currentAfter = await Promise.resolve().then(() => currentHost.current.snapshot()).then(parseBot2Context).catch(() => null);
        if (currentAfter && currentAfter.tabId === run.context.tabId && currentAfter.surface === run.context.surface) {
          run.unsubmitted.context = compactBot2Context(currentAfter);
          if (!contextChanged && JSON.stringify(currentAfter.book) === JSON.stringify(run.context.book)) run.context = run.unsubmitted.context;
        } else if (currentAfter) {
          run.unsubmitted.receipt = { commandId: command.id, status: 'unknown', message: t.documentChanged };
        }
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

  const submit = async (prompt?: string) => {
    const text = (prompt ?? model.question.value).trim();
    const images = model.images.value;
    const pdfs = surface === 'viewer' ? [] : model.pdfs.value;
    if ((!text && !images.length) || busy || loading || model.readingFiles.value || active.current || runningId) return;
    setBusy(true); setError(''); setPendingQuestion(text || t.imageAttachment); model.working.set(t.reading);
    const controller = new AbortController();
    const id = uuid();
    let run: ActiveRun | undefined;
    preparing.current = controller;
    try {
      const context = parseBot2Context(await currentHost.current.snapshot());
      controller.signal.throwIfAborted();
      if (!context) throw new Error('The PDFit context is unavailable.');
      run = { id, controller, sessionId: session?.id, context: compactBot2Context(context), consumerId: uuid(), attachments: images, uploads: pdfs };
      active.current = run;
      const pageText = await readPageText(context, controller.signal);
      const step = parseStep(await reliableRequest('/turns', post({ sessionId: session?.id, turnId: id, question: text, context: { ...run.context, ...(pageText && { pageText }) }, images: run.attachments,
        uploads: run.uploads.map(file => ({ name: file.name, size: file.size })) }, controller.signal), controller.signal));
      if (prompt === undefined) model.question.set('');
      model.images.set([]); model.pdfs.set([]); setPendingQuestion(undefined);
      await driveRun(run, step);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (preparing.current === controller) preparing.current = undefined;
      if (!controller.signal.aborted && active.current === run) active.current = null;
      if (!controller.signal.aborted) { setBusy(false); model.working.set(undefined); setPendingQuestion(undefined); }
    }
  };

  // Opening a saved conversation observes the actual server state. If the original
  // document is still this tab, safely reconnect the browser execution instead.
  useEffect(() => {
    if (!open || busy || loading || !runningId || !session) return;
    const controller = new AbortController();
    const turnId = runningId;
    void (async () => {
      try {
        const previous = recoverable.current?.id === turnId ? recoverable.current : undefined;
        const context = previous?.unsubmitted?.context ?? parseBot2Context(await currentHost.current.snapshot());
        if (!context) return;
        let cursor: string | undefined;
        while (!controller.signal.aborted) {
          const result = await reliableRequest(`/turns/${turnId}/next`, post({ tabId: context.tabId, context: compactBot2Context(context), claim: false, cursor }, controller.signal), controller.signal);
          if (result) {
            const step = parseStep(result);
            model.accept(step.session);
            cursor = step.cursor;
            setConnection(step.connection);
            if (step.session.turns.find(turn => turn.id === turnId)?.status !== 'running') return;
            if (step.connection === 'owner' && !active.current) {
              const run: ActiveRun = previous ? { ...previous, controller: new AbortController() } : { id: turnId, sessionId: session.id, context: compactBot2Context(context),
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
      const context = run?.context ?? parseBot2Context(await currentHost.current.snapshot());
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
  const toolbar = surface === 'viewer' && launcher !== null;
  const launcherButton = <Tooltip title={t.name}><IconButton ref={launcherRef} data-testid={surface === 'viewer' ? 'viewer-bot-toggle' : 'library-bot-toggle'} aria-haspopup="dialog" aria-label={t.name}
      aria-controls={open ? panelId : undefined} aria-expanded={open} color={open ? 'primary' : 'default'} onClick={toggle}
      sx={toolbar ? { borderRadius: 1, gap: '3px', px: 0.75, py: 0, height: 24, '& .MuiSvgIcon-root': { fontSize: '0.625rem' } } : { position: 'fixed', right: 18, bottom: 78, zIndex: 30, width: 46, height: 46, color: 'primary.main', bgcolor: 'background.paper', border: '1px solid', borderColor: 'primary.main', boxShadow: 3 }}>
      <SmartToyOutlinedIcon fontSize={surface === 'viewer' ? 'small' : 'medium'} />{surface === 'viewer' && <Typography noWrap fontSize="0.625rem" lineHeight={1}>{t.name}</Typography>}
    </IconButton></Tooltip>;
  return <PreviewContext.Provider value={Preview}>
    {launcher ? <Portal container={launcher}>{launcherButton}</Portal> : launcherButton}
    {open && <Frame kind="bot" book={book} id={panelId} testId="bot2-panel" title={t.name} icon={<SmartToyOutlinedIcon color="primary" fontSize="small" />} onClose={close}
      actions={<>
        <SessionPicker model={model} t={t} disabled={busy || loading} chooseSession={chooseSession} />
        <Tooltip title={t.newConversation}><span><IconButton size="small" disabled={busy || loading} onClick={() => { void chooseSession(''); }} aria-label={t.newConversation}><AddIcon fontSize="small" /></IconButton></span></Tooltip>
      </>}>
      <Box data-popup-body="" ref={log} role="log" aria-label={t.name} onScroll={event => { const { scrollTop, clientHeight, scrollHeight } = event.currentTarget; followEnd.current = scrollHeight - scrollTop - clientHeight < 48; }}
        sx={{ flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', p: 1.5 }}>
        <Box ref={content}>
          {loading && <CircularProgress size={22} />}
          {!session && !pendingQuestion && !loading && <Typography variant="body2" color="text.secondary">{t.empty}</Typography>}
          {session && <Transcript Markdown={Markdown} key={session.id} model={session.transcript} t={t} onPage={onPage} />}
          {pendingQuestion && <Box sx={{ mt: 1 }}>
            <Attachments t={t} images={model.images.value} uploads={model.pdfs.value} />
            <Paper elevation={0} sx={{ p: 1.5, mt: 1, bgcolor: 'action.selected', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
              <Typography variant="body2">{pendingQuestion}</Typography>
            </Paper>
          </Box>}
          <WorkingStatus model={model} running={!!runningId} observer={connection === 'observer'} t={t} />
          {runningId && !busy && connection === 'observer' && <Alert severity="info" sx={{ mt: 1 }}>{t.observerNotice}</Alert>}
          {!runningId && !busy && session?.rewrite !== undefined && <Button size="small" onClick={() => model.question.set(session.rewrite!)}>{t.rewrite}</Button>}
          {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError('')}>{error}</Alert>}
        </Box>
      </Box>
      <Composer model={model} t={t} busy={busy} running={!!runningId} loading={loading} setError={setError}
        submit={submit} cancel={cancel} viewer={surface === 'viewer'} />
    </Frame>}
  </PreviewContext.Provider>;
}
