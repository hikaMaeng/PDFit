import { PdfitMarkdown } from '../../markdown/PdfitMarkdown.js';
import { Box, Button, IconButton } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Refresh from '@mui/icons-material/Refresh';
import Remove from '@mui/icons-material/Remove';
import AddCommentOutlined from '@mui/icons-material/AddCommentOutlined';
import MarkChatReadOutlined from '@mui/icons-material/MarkChatReadOutlined';
import ThumbUpAlt from '@mui/icons-material/ThumbUpAlt';
import ThumbUpOffAlt from '@mui/icons-material/ThumbUpOffAlt';
import ThumbDownAlt from '@mui/icons-material/ThumbDownAlt';
import ThumbDownOffAlt from '@mui/icons-material/ThumbDownOffAlt';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import TipsAndUpdatesOutlined from '@mui/icons-material/TipsAndUpdatesOutlined';
import { QuizChoices } from '../../quiz/QuizChoices.js';
import { THUMB_WIDTH, viewerScrollbar } from '../../viewerScrollbar.js';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePdfitI18n } from '../../../i18n/usePdfitI18n.js';
import type { CommentBook } from '../../../../common/protocol/book-comments/index.js';
import type { RoboModel } from './model.js';
import { Neuron } from './Neuron.js';
import { CarryMotion } from './carry.js';
import { RoboFeedbackPanel } from './RoboFeedbackPanel.js';
import { RoboCardPopup } from './RoboCardPopup.js';
import { ROBO } from './resource.js';

type Point = { x: number; y: number };
const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
const hideOffset = 24;
const bubblePadding = '5px';
const tool = { p: 0, width: 24, height: 24, flexShrink: 0, color: 'inherit', '&:hover': { bgcolor: '#67baff33' },
  '&:disabled': { color: 'inherit', opacity: .27 }, '&:focus-visible': { outline: '2px solid #3698fc' } };

export const NeuronRobo = memo(function NeuronRobo({ book, page, model }: { book: CommentBook; page: number; model: RoboModel }) {
  const { t, language } = usePdfitI18n();
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const message = model.current;
  const quiz = message?.quiz;
  const selected = model.selection;
  const feedback = model.feedback;
  const undo = model.canUndo;
  const showStatus = !message && !undo && (model.waitingForFirstMessage || model.waitingToRetry);
  const cardButtonId = useId();
  const small = model.minimized;
  const [trick, play] = useState(0);
  const [carry] = useState(() => new CarryMotion());
  const root = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const position = useRef<Point>();
  const grip = useRef<Point & { id: number }>();
  const start = useRef<Point>();
  const dragged = useRef(false);
  function release(e: { pointerId: number }) {
    if (grip.current?.id !== e.pointerId) return;
    grip.current = undefined;
    carry.drop();
  }
  useLayoutEffect(() => { model.follow(page, language); }, [model, page, language]);
  useEffect(() => {
    const sync = () => model.setVisible(!document.hidden && document.hasFocus());
    const leave = () => model.setVisible(false);
    sync();
    document.addEventListener('visibilitychange', sync);
    // Reactions are handed over before the page is gone; pageshow covers a return from the back/forward cache.
    window.addEventListener('focus', sync);
    window.addEventListener('blur', leave);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', leave);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', sync);
      model.setVisible(false);
    };
  }, [model]);

  function place(at?: Point) {
    const el = root.current;
    if (!el) return;
    const { innerWidth: w, innerHeight: h } = window;
    const { offsetWidth: width, offsetHeight: height } = el;
    const x = clamp(at?.x ?? w - width - 32, w - width - hideOffset);
    const y = clamp(at?.y ?? h - height - 19, h - height);
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    const card = bubble.current;
    if (!card) return;
    const above = y >= h - y - height;
    const center = x + width / 2;
    const left = clamp(center - card.offsetWidth / 2, w - card.offsetWidth);
    card.style.left = left - x + 'px';
    card.style.setProperty('--room', Math.max(55, (above ? y : h - y - height) - 112) + 'px');
    card.style.bottom = above ? 'calc(100% + 13px)' : 'auto';
    card.style.top = above ? 'auto' : 'calc(100% + 13px)';
    card.style.setProperty('--tip', (center - left - 6) + 'px');
    card.dataset.side = above ? 'above' : 'below';
  }
  useLayoutEffect(() => {
    if (small || !root.current) return;
    const layout = () => place(position.current);
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(root.current);
    if (bubble.current) observer.observe(bubble.current);
    window.addEventListener('resize', layout);
    return () => { observer.disconnect(); window.removeEventListener('resize', layout); };
  }, [small, message, undo]);

  const card = <RoboCardPopup book={book} model={model} openerId={cardButtonId} />;
  if (small) return <><IconButton aria-label={t(ROBO.restore)} title={t(ROBO.restore)} onClick={() => model.setMinimized(false)}
    sx={{ position: 'fixed', zIndex: 20, right: 26, bottom: 12, width: 34, height: 34, p: '2px',
      filter: 'drop-shadow(0 2px 3px #0c233d55)', '&:hover': { transform: 'scale(1.12)' } }}>
    <Neuron small />
  </IconButton>{card}</>;

  return <><Box ref={root} data-testid="neuron-robo" sx={{ position: 'fixed', zIndex: 20,
    width: 'clamp(72px, 11vmin, 108px)', aspectRatio: '130 / 189', userSelect: 'none' }}>
    <Box component="button" type="button" aria-label={t(ROBO.move)} title={t(ROBO.move)} aria-busy={model.generating}
      sx={{ display: 'block', width: '100%', height: '100%', border: 0, p: 0, background: 'none',
        '@keyframes roboSignal': { '0%, 65%, 100%': { opacity: .22 }, '28%': { opacity: 1 } },
        '&[aria-busy="true"] [data-robo-light]': {
          display: 'inline', pointerEvents: 'none', animation: 'roboSignal 1.2s ease-in-out infinite',
          '@media (prefers-reduced-motion: reduce)': { animationDuration: '2.4s' },
        },
        cursor: 'grab', '&:active': { cursor: 'grabbing' }, touchAction: 'none', filter: 'drop-shadow(0 3px 3px #061b3329)' }}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        start.current = { x: e.clientX, y: e.clientY };
        dragged.current = false;
        grip.current = { id: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (grip.current?.id !== e.pointerId || !start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - start.current.x;
        if (!dragged.current && Math.hypot(dx, e.clientY - start.current.y) < 5) return;
        dragged.current = true;
        carry.move(dx);
        position.current = { x: e.clientX - grip.current.x, y: e.clientY - grip.current.y };
        place(position.current);
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onClick={e => { if (!dragged.current || !e.detail) play(value => value + 1); }}
      onKeyDown={e => {
        const delta: Record<string, number[]> = { ArrowRight: [16,0], ArrowLeft: [-16,0], ArrowDown: [0,16], ArrowUp: [0,-16] };
        if (!delta[e.key]) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        position.current = { x: rect.x + delta[e.key][0], y: rect.y + delta[e.key][1] };
        place(position.current);
      }}>
      <Neuron carry={carry} speaking={selected === undefined ? message?.id : message?.id + '-answer'} trick={trick} />
    </Box>
    <IconButton aria-label={t(ROBO.hide)} title={t(ROBO.hide)} onClick={() => { play(0); model.setMinimized(true); }}
      sx={{ ...tool, position: 'absolute', top: 0, right: -hideOffset, bgcolor: 'background.paper', color: 'text.secondary',
        boxShadow: '0 1px 5px #08295240', '&:hover': { bgcolor: 'background.default' }, width: 22, height: 22 }}>
      <Remove sx={{ fontSize: 16 }}/>
    </IconButton>
    <Box ref={bubble} data-testid="robo-bubble" hidden={!message && !undo && !showStatus} sx={theme => ({
      // Keep the current message and its measured position while the page is being edited.
      'body:has(svg[data-active-tool="sticker"]) &': { visibility: 'hidden' },
      position: 'absolute', width: quiz ? 'min(308px, calc(100vw - 16px))' : 'min(288px, calc(100vw - 16px))', boxSizing: 'border-box',
      borderRadius: '18px', bgcolor: 'background.paper', color: 'text.primary', px: bubblePadding, pt: '12px', pb: '6px',
      '--pdfit-popup-font-size': '12px', fontSize: 'var(--pdfit-popup-font-size)',
      filter: 'drop-shadow(0 4px 14px #061d3933)', border: '1px solid', borderColor: 'divider',
      '&:after': { content: '""', position: 'absolute', left: 'var(--tip)', width: 12, height: 12,
        background: theme.palette.background.paper, transform: 'rotate(45deg)', borderColor: 'inherit' },
      '&[data-side=above]:after': { bottom: -7, borderRight: 'inherit', borderBottom: 'inherit' },
      '&[data-side=below]:after': { top: -7, borderLeft: 'inherit', borderTop: 'inherit' },
    })}>
      {showStatus && <Box sx={{ display: 'flex', alignItems: 'center', gap: .5, pb: '6px' }}>
        <Box role="status" sx={{ flex: 1, lineHeight: 1.55, wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>
          {t(model.waitingToRetry ? ROBO.unavailable : ROBO.reading)}
        </Box>
        {model.waitingToRetry && <IconButton sx={tool} aria-label={t(ROBO.retryPage)} title={t(ROBO.retryPage)}
          onClick={() => model.retryPage()}><Refresh sx={{ fontSize: 17 }}/></IconButton>}
        <IconButton sx={tool} id={cardButtonId} aria-label={t(ROBO.card)} title={t(ROBO.card)} aria-haspopup="dialog"
          data-testid="robo-card-open" onClick={() => void model.openCard()}>
          <TipsAndUpdatesOutlined sx={{ fontSize: 16 }}/>
        </IconButton>
      </Box>}
      {message && <Box key={message.id} dir="ltr" aria-live="polite" sx={theme => {
        const scrollbar = viewerScrollbar(theme);
        return {
          mx: `-${bubblePadding}`, px: bubblePadding, overflowY: 'auto',
          maxHeight: quiz ? 'min(440px, var(--room, 50dvh))' : 'max(24px, min(200px, 50dvh - 145px))',
          '&::-webkit-scrollbar': { width: THUMB_WIDTH },
          '&::-webkit-scrollbar-track': scrollbar.track,
          '&::-webkit-scrollbar-thumb': scrollbar.thumb,
        };
      }}>
        <Box dir="auto" sx={{ lineHeight: 1.55, fontWeight: 500, overflowWrap: 'anywhere', wordBreak: 'keep-all', userSelect: 'text',
          '& ol:not([start]):not(:has(> li:nth-child(10)))': { paddingInlineStart: '1.25em' },
          '& button, & [role="status"]': { fontSize: 'inherit' },
        }}>
          <PdfitMarkdown body={message.text} />
          {quiz && <QuizChoices quiz={quiz} selected={selected} onSelect={i => model.answer(i)}
            correctLabel={t(ROBO.correct)} wrongLabel={t(ROBO.wrong)} />}
          {quiz && selected !== undefined && <Box sx={{ textAlign: 'end' }}><Button size="small" onClick={() => model.tryAgain()}
            sx={{ py: .25, textTransform: 'none' }}>{t(ROBO.retry)}</Button></Box>}
        </Box>
      </Box>}
      {model.commentFailed && <Box role="alert" sx={{ fontSize: 12, color: 'error.main', mt: .5 }}>{t(ROBO.commentFailed)}</Box>}
      {model.feedbackFailed && <Box role="alert" sx={{ fontSize: 12, color: 'error.main', mt: .5 }}>{t(ROBO.feedbackFailed)}</Box>}
      {message && feedback && <RoboFeedbackPanel key={message.id + feedback.value} model={model} />}
      {undo && <Box role="status" data-testid="robo-undo" sx={{ display: 'flex', alignItems: 'center', gap: .5, fontSize: 12,
        color: 'text.secondary', mt: message ? .5 : 0, mb: message ? 0 : '6px' }}>
        <Box component="span" sx={{ flex: 1 }}>{t(ROBO.dismissed)}</Box>
        <Button size="small" onClick={() => model.undoDismiss()} sx={{ fontSize: 12, py: 0, minWidth: 0, textTransform: 'none' }}>{t(ROBO.undo)}</Button>
      </Box>}
      {message && <Box dir="ltr" sx={{ display: 'flex', alignItems: 'center', color: 'text.secondary', mt: .5, gap: '2px' }}>
        <Box component="span" sx={{ fontSize: 11, flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: .5, whiteSpace: 'nowrap', overflow: 'hidden' }}>
          {t(ROBO.page, { page: message.page })}
          {message.commented && <Box component="span" role="img" aria-label={t(ROBO.commented)} title={t(ROBO.commented)}
            data-testid="robo-commented" sx={{ display: 'inline-flex', color: 'success.main' }}>
            <MarkChatReadOutlined sx={{ fontSize: 15 }} />
          </Box>}
        </Box>
        <IconButton sx={{ ...tool, ...(message.rating === 1 && { color: 'primary.main' }) }} aria-label={t(ROBO.like)} title={t(ROBO.like)}
          aria-pressed={message.rating === 1} data-testid="robo-like" onClick={() => model.rate(1)}>
          {message.rating === 1 ? <ThumbUpAlt sx={{ fontSize: 16 }}/> : <ThumbUpOffAlt sx={{ fontSize: 16 }}/>}
        </IconButton>
        <IconButton sx={{ ...tool, ...(message.rating === -1 && { color: 'primary.main' }) }} aria-label={t(ROBO.dislike)} title={t(ROBO.dislike)}
          aria-pressed={message.rating === -1} data-testid="robo-dislike" onClick={() => model.rate(-1)}>
          {message.rating === -1 ? <ThumbDownAlt sx={{ fontSize: 16 }}/> : <ThumbDownOffAlt sx={{ fontSize: 16 }}/>}
        </IconButton>
        <IconButton sx={tool} aria-label={t(ROBO.dismiss)} title={t(ROBO.dismiss)} data-testid="robo-dismiss" onClick={() => model.dismiss()}>
          <DeleteOutline sx={{ fontSize: 17 }}/>
        </IconButton>
        <IconButton sx={tool} aria-label={t(ROBO.card)} title={t(ROBO.card)} aria-haspopup="dialog" id={cardButtonId}
          data-testid="robo-card-open" onClick={() => void model.openCard()}>
          <TipsAndUpdatesOutlined sx={{ fontSize: 16 }}/>
        </IconButton>
        {model.canComment && <IconButton sx={tool} aria-label={t(ROBO.comment)} title={t(ROBO.comment)}
          disabled={model.commenting} onClick={() => void model.comment()}>
          <AddCommentOutlined sx={{ fontSize: 17 }}/>
        </IconButton>}
        <IconButton sx={tool} aria-label={t(ROBO.previous)} title={t(ROBO.previous)} disabled={!model.previous} onClick={() => void model.move(-1)}>
          <ChevronLeft fontSize="small"/>
        </IconButton>
        <IconButton sx={tool} aria-label={t(ROBO.next)} title={t(ROBO.next)} disabled={!model.next} onClick={() => void model.move(1)}>
          <ChevronRight fontSize="small"/>
        </IconButton>
      </Box>}
    </Box>
  </Box>{card}</>;
});
