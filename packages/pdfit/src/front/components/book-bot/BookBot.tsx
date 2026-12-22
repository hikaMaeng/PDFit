import { DismissibleAlert } from '../DismissibleAlert.js';
import { memo, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { Box, Button, CircularProgress, IconButton, Link, List, ListItem, ListItemButton, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import HistoryIcon from '@mui/icons-material/History';
import AddCommentOutlinedIcon from '@mui/icons-material/AddCommentOutlined';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import SendOutlinedIcon from '@mui/icons-material/SendOutlined';
import Markdown from 'react-markdown';
import { BOOK_BOT_QUESTION_LIMIT } from '../../../common/protocol/book-bot/index.js';
import { bookIndexDestination, type BookIndexPageMap } from '../../../common/protocol/book-index/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { ViewerPopupLayer, useViewerPopupGeometry } from '../../hooks/useViewerPopupGeometry.js';
import { VIEWER_POPUP_CLOSE_INSET, ViewerPopupCloseButton } from '../viewer-popup/ViewerPopupCloseButton.js';
import { viewerPopupTitleBarProps, viewerPopupTitleBarSx } from '../viewer-popup/viewerPopupTitleBar.js';
import { ViewerPopupResizeHandle } from '../viewer-popup/ViewerPopupResizeHandle.js';
import { popupTextFontSize, ViewerPopupText } from '../viewer-popup/ViewerPopupText.js';
import { ToolbarButton } from '../ViewerToolbar/index.js';
import type { getBookBotModel } from './model.js';
import type { BookBotSessionModel } from './sessionModel.js';
import { BOT } from './resource.js';
import { bookBotWebCitationUrls, pdfPageFromCitation, remarkPdfPageCitations } from './pageCitations.js';
import { BookBotAttachments, imagesFromPaste } from './BookBotAttachments.js';
import { BookBotContextMeter } from './BookBotContextMeter.js';
import { BookBotEditCard } from './BookBotEditCard.js';
import { BookBotThinking, BookBotToolActivity } from './BookBotToolActivity.js';
import type { BookBotTurn } from '../../../common/protocol/book-bot/index.js';
import type { BookBotTranscriptPart } from '../../../common/protocol/book-bot/transcript.js';

type Model = ReturnType<typeof getBookBotModel>;
type ToolProps = { model: Model; buttonId: string; panelId: string };
type PageNavigation = { pageCount: number; onPage: (page: number) => void };
type PanelProps = ToolProps & PageNavigation & { documentUrl: string; currentPage: number };

export function BookBotButton({ model, buttonId, panelId, documentUrl }: ToolProps & { documentUrl: string }) {
  const { t } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, () => model.open, () => model.open);
  return <ToolbarButton id={buttonId} icon={<SmartToyOutlinedIcon />} caption={t(BOT.BUTTON)} label={t(BOT.BUTTON)}
    aria-haspopup="dialog" aria-expanded={model.open} aria-controls={model.open ? panelId : undefined}
    color={model.open ? 'primary' : 'default'} onClick={() => model.toggle(documentUrl)} />;
}

export const BookBotPanel = memo(function BookBotPanel(props: PanelProps) {
  const { model } = props;
  useSyncExternalStore(model.subscribe, () => model.open, () => model.open);
  return model.open ? <FloatingChat {...props} /> : null;
});

const errorKeys = { send: BOT.SEND_ERROR, settings: BOT.SETTINGS_ERROR, conflict: BOT.CONFLICT, image: BOT.IMAGE_ERROR, ideaSource: BOT.IDEA_SOURCE_ERROR };

function FloatingChat({ model, buttonId, panelId, documentUrl, pageCount, currentPage, onPage }: PanelProps) {
  const { t } = usePdfitI18n();
  useEffect(() => model.watchUpdates(documentUrl), [documentUrl, model]);
  const titleId = useId();
  const { popupRef, rect, layerId, moveHandleProps, resizeHandleProps } = useViewerPopupGeometry({
    kind: 'bot', bookKey: model.popupBookKey, open: true, minWidth: 320, minHeight: 300,
    defaultRect: ({ width }) => ({ x: width - 488, y: 12, width: 480, height: 600 }),
  });
  const headingRef = useRef<HTMLDivElement>(null);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const active = model.active;
  const title = active?.session?.title;
  useEffect(() => { headingRef.current?.focus(); }, []);

  const close = () => {
    model.close();
    document.getElementById(buttonId)?.focus();
  };
  return <ViewerPopupLayer id={layerId}><Paper ref={popupRef} id={panelId} role="dialog" aria-modal={false} aria-labelledby={titleId} elevation={16}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    }}
    sx={{
      position: 'absolute', left: rect.x, top: rect.y, display: 'flex', flexDirection: 'column',
      width: rect.width, height: rect.height, boxSizing: 'border-box',
      border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden',
      bgcolor: 'background.paper', backgroundImage: 'none',
    }}>
    <Stack component="header" ref={headingRef} {...viewerPopupTitleBarProps(moveHandleProps, t(BOT.MOVE))}
      direction="row" alignItems="center" gap={0.25} sx={{ ...viewerPopupTitleBarSx,
        direction: 'ltr', pl: 1, paddingRight: VIEWER_POPUP_CLOSE_INSET, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 0.75, p: 0.5 }}>
        <DragIndicatorIcon fontSize="small" color="action" />
        <SmartToyOutlinedIcon fontSize="small" color="primary" />
        <Typography id={titleId} component="h2" variant="subtitle2" fontWeight={700}>{t(BOT.BUTTON)}</Typography>
        {title && !model.history &&
          <Typography variant="caption" color="text.secondary" title={title} noWrap dir="auto">{title}</Typography>}
      </Box>
      <Tooltip title={t(model.history ? BOT.CHAT : BOT.HISTORY)}>
        <span><IconButton size="small" disabled={model.loading} aria-label={t(model.history ? BOT.CHAT : BOT.HISTORY)}
          onClick={() => model.history ? model.showChat() : void model.loadHistory()}>
          {model.history ? <ArrowBackIcon fontSize="small" /> : <HistoryIcon fontSize="small" />}
        </IconButton></span>
      </Tooltip>
      <Tooltip title={t(BOT.NEW)}>
        <span><IconButton size="small" disabled={model.loading} aria-label={t(BOT.NEW)} onClick={() => void model.newSession()}>
          <AddCommentOutlinedIcon fontSize="small" />
        </IconButton></span>
      </Tooltip>
      <ViewerPopupCloseButton onClose={close} />
    </Stack>
    {model.loading && <Typography role="status" color="text.secondary" sx={{ px: 2, py: 1 }}>{t(BOT.LOADING)}</Typography>}
    {model.loadError && <DismissibleAlert severity="error" sx={{ mx: 1, mt: 1 }}
      action={<Button size="small" onClick={() => model.retry()}>{t('retry')}</Button>}>{t(BOT.LOAD_ERROR)}</DismissibleAlert>}
    {model.history ? <SessionList model={model} /> :
      active && <Conversation key={active.key} bookKey={model.popupBookKey} model={active} documentUrl={documentUrl} pageCount={pageCount}
        currentPage={currentPage} onPage={onPage} />}
    <ViewerPopupResizeHandle {...resizeHandleProps} />
  </Paper></ViewerPopupLayer>;
}

function SessionList({ model }: { model: Model }) {
  const { t, language } = usePdfitI18n();
  const format = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  const sessions = model.historySessions;
  return <Box sx={{ overflowY: 'auto', flex: 1, minHeight: 0, px: 1 }}>
    {!model.loading && !model.loadError && sessions.length === 0 &&
      <Typography color="text.secondary" sx={{ p: 2 }}>{t(BOT.NO_HISTORY)}</Typography>}
    <List aria-label={t(BOT.HISTORY)} disablePadding>
      {sessions.map((session) => <ListItem key={session.id} disablePadding>
        <ListItemButton component="button" disabled={model.loading} selected={session.id === model.active?.summary?.id}
          onClick={() => void model.loadSession(session.id)} sx={{ alignItems: 'start', flexDirection: 'column', py: 1.25, textAlign: 'start' }}>
          <Typography variant="body2" fontWeight={600} dir="auto" noWrap sx={{ maxWidth: '100%' }}>
            {session.title ?? t(BOT.UNTITLED)}
          </Typography>
          <Typography component="time" dateTime={session.createdAt} variant="caption" color="text.secondary">
            {format.format(new Date(session.createdAt))}
          </Typography>
        </ListItemButton>
      </ListItem>)}
    </List>
  </Box>;
}

const progressLabels = {
  preparing: BOT.PREPARING, clips: BOT.CLIPS, history: BOT.HISTORY_PROGRESS, evidence: BOT.EVIDENCE,
  queued: BOT.QUEUED, analyzing: BOT.ANALYZING, loadingPages: BOT.LOADING_PAGES,
  generating: BOT.GENERATING, thinking: BOT.THINKING, saving: BOT.SAVING,
} as const;
const citationPlugins = [remarkPdfPageCitations];

type ConversationProps = PageNavigation & {
  bookKey: string; model: BookBotSessionModel; documentUrl: string; currentPage: number;
};

const Conversation = memo(function Conversation({ bookKey, model, documentUrl, pageCount, currentPage, onPage }: ConversationProps) {
  const { t } = usePdfitI18n();
  const error = useSyncExternalStore(model.subscribe, () => model.error, () => model.error);
  return <>
    {error && <DismissibleAlert onDismiss={model.dismissError} severity="error" sx={{ mx: 1, mt: 1 }}>{t(errorKeys[error])}</DismissibleAlert>}
    <ConversationLog bookKey={bookKey} model={model} pageCount={pageCount} onPage={onPage} />
    <QuestionForm model={model} documentUrl={documentUrl} pageCount={pageCount} currentPage={currentPage} />
  </>;
});

const ConversationLog = memo(function ConversationLog({ bookKey, model, pageCount, onPage }:
  Pick<ConversationProps, 'bookKey' | 'model' | 'pageCount' | 'onPage'>) {
  useSyncExternalStore(model.subscribe, model.getLogVersion, model.getLogVersion);
  const { t } = usePdfitI18n();
  const logRef = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const turns = model.session?.turns;
  const sending = model.phase === 'sending';
  const progress = model.progress;
  const progressText = progress
    ? t(progressLabels[progress.phase === 'thinking' && model.pendingParts.at(-1)?.kind === 'text' ? 'generating' : progress.phase],
      'completed' in progress ? { completed: progress.completed, total: progress.total } : undefined)
    : t(BOT.WAITING);
  useEffect(() => {
    followEnd.current = true;
  }, [model.pending, model.session?.id]);
  useEffect(() => {
    if (followEnd.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [model.pending, model.partVersion, model.session, progress]);
  return <ViewerPopupText kind="bot" bookKey={bookKey} sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, px: 1.5, pt: .5 }}>
    <Stack ref={logRef} role="log" aria-label={t(BOT.CHAT)} gap={1.5}
      onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
        followEnd.current = scrollHeight - scrollTop - clientHeight < 48;
      }}
      sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1.5 }}>
      {!turns?.length && model.phase === 'ready' &&
        <Typography color="text.secondary" sx={{ px: 0.5 }}>{t(BOT.EMPTY)}</Typography>}
      {turns && <SavedTurns turns={turns} model={model} pageCount={pageCount} onPage={onPage} />}
      {model.pendingTurnId && (sending || model.pendingParts.length > 0) && <Stack key={model.pendingTurnId} gap={1.25}>
        <ChatMessage author={t(BOT.YOU)} text={model.pending} imageNames={model.pendingImageNames} reader />
        <BotTranscript parts={model.pendingParts} pageCount={pageCount} onPage={onPage} live={sending} />
        {sending && <Stack role="status" direction="row" alignItems="center" gap={1} sx={{ color: 'text.secondary' }}>
          <CircularProgress size={14} aria-hidden="true" />
          <Typography variant="body2">{progressText}</Typography>
        </Stack>}
      </Stack>}
    </Stack>
  </ViewerPopupText>;
});

const SavedTurns = memo(function SavedTurns({ turns, model, pageCount, onPage }: PageNavigation & {
  turns: readonly BookBotTurn[]; model: BookBotSessionModel;
}) {
  return <>{turns.map(turn => <SavedTurn key={turn.id} turn={turn} model={model} pageCount={pageCount} onPage={onPage} />)}</>;
});

const SavedTurn = memo(function SavedTurn({ turn, model, pageCount, onPage }: PageNavigation & {
  turn: BookBotTurn; model: BookBotSessionModel;
}) {
  const { t } = usePdfitI18n();
  return <Stack gap={1.25}>
    {turn.scanNotice ? <Typography variant="body2" role="status">
      {t(turn.scanNotice.ok ? BOT.SCAN_COMPLETED : BOT.SCAN_FAILED, { page: turn.scanNotice.page })}
    </Typography> : <ChatMessage author={t(BOT.YOU)} text={turn.question} imageNames={turn.imageNames} reader />}
    <BotTranscript parts={savedParts(turn)} pageCount={pageCount} onPage={onPage} pageMap={turn.pageMap} />
    {!turn.answer && !turn.scanNotice && <DismissibleAlert severity="error">{t(turn.edit?.savePending ? BOT.EDIT_FAILED : BOT.SEND_ERROR)}</DismissibleAlert>}
    {turn.edit && <BookBotEditCard turn={turn} model={model} onPage={onPage} />}
  </Stack>;
});

const QuestionForm = memo(function QuestionForm({ model, documentUrl, currentPage, pageCount }:
  Pick<ConversationProps, 'model' | 'documentUrl' | 'currentPage' | 'pageCount'>) {
  useSyncExternalStore(model.subscribe, model.getControlsVersion, model.getControlsVersion);
  const draft = useSyncExternalStore(model.subscribe, model.getDraft, model.getDraft);
  const { t, language } = usePdfitI18n();
  const busy = model.phase !== 'ready';
  const send = () => void model.send(documentUrl, pageCount ? currentPage : undefined, language);
  return <Stack component="form" gap={0.75}
    onSubmit={(event) => { event.preventDefault(); send(); }}
    sx={{ borderTop: 1, borderColor: 'divider', p: 1, pr: 3, bgcolor: 'background.paper' }}>
    {model.imageError && <DismissibleAlert onDismiss={model.dismissImageError} severity="error">{t(BOT.IMAGE_ERROR)}</DismissibleAlert>}
    <Stack direction="row" alignItems="end" gap={0.5}>
      <Stack gap={0.25}>
        <Tooltip title={t(BOT.IDEAS)}>
          <span><IconButton type="button" size="small" aria-label={t(BOT.IDEAS)}
            disabled={busy || model.readingImages || !pageCount || !currentPage}
            onClick={() => void model.send(documentUrl, currentPage, language, t(BOT.IDEA_REQUEST, { page: currentPage }))}>
            <LightbulbOutlinedIcon fontSize="small" />
          </IconButton></span>
        </Tooltip>
        <BookBotAttachments model={model} disabled={busy} />
      </Stack>
      <TextField size="small" multiline minRows={2} maxRows={4} fullWidth
        disabled={busy} label={t(BOT.QUESTION)} value={draft}
        inputProps={{ maxLength: BOOK_BOT_QUESTION_LIMIT, dir: 'auto' }}
        onChange={(event) => model.edit(event.target.value)}
        onPaste={(event) => {
          const files = imagesFromPaste(event.clipboardData);
          if (!files.length) return;
          if (!event.clipboardData.getData('text/plain')) event.preventDefault();
          void model.addImages(files);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            send();
          }
        }} />
      <Stack alignItems="center">
        <BookBotContextMeter model={model} />
        <Tooltip title={t(BOT.SEND)}>
          <span><IconButton type="submit" color="primary" aria-label={t(BOT.SEND)}
            disabled={!model.canSend}><SendOutlinedIcon /></IconButton></span>
        </Tooltip>
      </Stack>
    </Stack>
  </Stack>;
});

function savedParts(turn: BookBotTurn): BookBotTranscriptPart[] {
  if (turn.parts?.length) return turn.parts;
  const parts: BookBotTranscriptPart[] = (turn.tools ?? []).map((tool, index) => ({ ...tool, index, kind: 'tool' }));
  if (turn.answer) parts.push({ kind: 'text', index: parts.length, text: turn.answer });
  return parts;
}

function BotTranscript({ parts, live = false, pageCount, onPage, pageMap }: PageNavigation & {
  parts: BookBotTranscriptPart[]; live?: boolean; pageMap?: BookIndexPageMap;
}) {
  const { t } = usePdfitI18n();
  const webCitationUrls = bookBotWebCitationUrls(parts);
  return <>{parts.map((part) => {
    if (part.kind === 'tool') return <BookBotToolActivity key={part.index} call={part} live={live} />;
    if (part.kind === 'thinking') return <BookBotThinking key={part.index} text={part.text} />;
    return part.text.trim() && <ChatMessage key={part.index} author={t(BOT.BUTTON)} text={part.text}
      pageCount={pageCount} onPage={onPage} pageMap={pageMap} streaming={live} webCitationUrls={webCitationUrls} />;
  })}</>;
}

const ChatMessage = memo(function ChatMessage({ author, text, imageNames, reader = false, streaming = false, pageCount = 0, onPage, pageMap, webCitationUrls }: {
  author: string; text: string; imageNames?: string[]; reader?: boolean; streaming?: boolean; pageMap?: BookIndexPageMap;
  webCitationUrls?: ReadonlySet<string>;
} & Partial<PageNavigation>) {
  const { t } = usePdfitI18n();
  return <Box aria-live={streaming ? 'off' : undefined} sx={{ alignSelf: reader ? 'end' : 'start', maxWidth: '94%', px: 1.25, py: 0.85, borderRadius: 2,
    bgcolor: reader ? 'action.selected' : 'action.hover', overflowWrap: 'anywhere' }}>
    <Typography variant="caption" fontWeight={700} color="text.secondary">{author}</Typography>
    <Box dir="auto" sx={{ fontSize: popupTextFontSize, whiteSpace: reader ? 'pre-wrap' : undefined, '& p': { my: 0.55 },
      '& pre': { whiteSpace: 'pre-wrap' }, '& ul, & ol': { paddingInlineStart: '1.5em' }, '& > :last-child': { mb: 0 } }}>
      {reader ? text : <Markdown skipHtml disallowedElements={['img']} unwrapDisallowed remarkPlugins={citationPlugins}
        components={{
          a: ({ href, children }) => {
            const original = pdfPageFromCitation(href);
            const page = original === null ? null : bookIndexDestination(original, 1, pageMap);
            if (href && (webCitationUrls?.has(href) || /^https:\/\/www\.yes24\.com\/product\/goods\/\d+$/.test(href))) {
              return <Link href={href} target="_blank" rel="noopener noreferrer">{children}</Link>;
            }
            if (href?.startsWith('/viewer/')) {
              const route = new URL(href, 'http://localhost');
              if (/^\/viewer\/[^/?#]+\/[^/?#]+(?:\?page=[1-9]\d*)?$/.test(route.pathname + route.search)) {
                return <Link href={href}>{children}</Link>;
              }
            }
            if (!onPage || page === null || page > pageCount) return <>{children}</>;
            return <Link href={href} title={t(BOT.GO_TO_PAGE, { page })} onClick={(event) => {
              event.preventDefault();
              onPage(page);
            }}>{children}</Link>;
          },
        }}>{text}</Markdown>}
    </Box>
    {!!imageNames?.length && <Typography variant="caption" dir="auto" color="text.secondary">{imageNames.join(', ')}</Typography>}
  </Box>;
});
