import { Box, Button, IconButton } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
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
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePdfitI18n } from '../../../i18n/usePdfitI18n.js';
import type { CommentBook } from '../../../../common/protocol/book-comments/index.js';
import type { RoboModel } from './model.js';
import { Neuron } from './Neuron.js';
import { RoboFeedbackPanel } from './RoboFeedbackPanel.js';
import { RoboCardPopup } from './RoboCardPopup.js';
import { ROBO_KINDS, type RoboKind } from '../../../../common/protocol/book-bot/robo.js';
import { ROBO_TARGET, ROBO } from './resource.js';

type Point = { x: number; y: number };
const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
const hideOffset = 24;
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
  const cardButtonId = useId();
  const small = model.minimized;
  const [trick, play] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const position = useRef<Point>();
  const grip = useRef<Point>();
  const start = useRef<Point>();
  const dragged = useRef(false);
  useLayoutEffect(() => { model.follow(page, language); }, [model, page, language]);
  useEffect(() => {
    const sync = () => model.setVisible(!document.hidden);
    const leave = () => model.setVisible(false);
    sync();
    document.addEventListener('visibilitychange', sync);
    // Reactions are handed over before the page is gone; pageshow covers a return from the back/forward cache.
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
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

  const picker = <Box component="select" aria-label={t(ROBO.ask)} title={t(ROBO.ask)} data-testid="robo-ask"
    disabled={!!model.requested || !!feedback} value="" onChange={e => model.ask((e.target as HTMLSelectElement).value as RoboKind)}
    sx={{ font: 'inherit', fontSize: 12, fontWeight: 700, color: 'primary.main', bgcolor: 'background.paper',
      border: 0, borderRadius: 1, cursor: 'pointer', minWidth: 0, maxWidth: '100%', py: .3 }}>
    <option value="" disabled>{quiz ? t(ROBO.quiz) : message?.lesson ? t(ROBO_TARGET[message.lesson]) : t(ROBO.ask)}</option>
    {ROBO_KINDS.map(kind => <option key={kind} value={kind}>{t(ROBO_TARGET[kind])}</option>)}
  </Box>;
  const card = <RoboCardPopup book={book} model={model} openerId={cardButtonId} />;
  if (small) return <><IconButton aria-label={t(ROBO.restore)} title={t(ROBO.restore)} onClick={() => model.setMinimized(false)}
    sx={{ position: 'fixed', zIndex: 20, right: 26, bottom: 12, width: 34, height: 34, p: '2px',
      filter: 'drop-shadow(0 2px 3px #0c233d55)', '&:hover': { transform: 'scale(1.12)' } }}>
    <Neuron small />
  </IconButton>{card}</>;

  return <><Box ref={root} data-testid="neuron-robo" sx={{ position: 'fixed', zIndex: 20,
    width: 'clamp(72px, 11vmin, 108px)', aspectRatio: '130 / 189', userSelect: 'none' }}>
    <Box component="button" type="button" aria-label={t(ROBO.move)} title={t(ROBO.move)}
      sx={{ display: 'block', width: '100%', height: '100%', border: 0, p: 0, background: 'none',
        cursor: 'grab', '&:active': { cursor: 'grabbing' }, touchAction: 'none', filter: 'drop-shadow(0 3px 3px #061b3329)' }}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        start.current = { x: e.clientX, y: e.clientY };
        dragged.current = false;
        grip.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (!grip.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        if (!dragged.current && start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) < 5) return;
        dragged.current = true;
        position.current = { x: e.clientX - grip.current.x, y: e.clientY - grip.current.y };
        place(position.current);
      }}
      onLostPointerCapture={() => { grip.current = undefined; }}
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
      <Neuron speaking={selected === undefined ? message?.id : message?.id + '-answer'} trick={trick} />
    </Box>
    <IconButton aria-label={t(ROBO.hide)} title={t(ROBO.hide)} onClick={() => { play(0); model.setMinimized(true); }}
      sx={{ ...tool, position: 'absolute', top: 0, right: -hideOffset, bgcolor: 'background.paper', color: 'text.secondary',
        boxShadow: '0 1px 5px #08295240', '&:hover': { bgcolor: 'background.default' }, width: 22, height: 22 }}>
      <Remove sx={{ fontSize: 16 }}/>
    </IconButton>
    {!message && !undo && <Box sx={{ position: 'absolute', bottom: '100%', right: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', maxWidth: 240,
      bgcolor: 'background.paper', boxShadow: 1, borderRadius: 2, p: .5, width: 'max-content' }}>
      {picker}
      {model.previous && <IconButton sx={tool} aria-label={t(ROBO.previous)} onClick={() => void model.move(-1)}>
        <ChevronLeft fontSize="small"/>
      </IconButton>}
      <IconButton sx={tool} id={cardButtonId} aria-label={t(ROBO.card)} onClick={() => void model.openCard()}>
        <TipsAndUpdatesOutlined sx={{ fontSize: 16 }}/>
      </IconButton>
      {model.requested && <Box role="status" sx={{ fontSize: 12, color: 'text.secondary' }}>{t(ROBO_TARGET[model.requested])}…</Box>}
      {model.requestFailed && <Box role="status" sx={{ fontSize: 12 }}>{t(ROBO.unavailable)}</Box>}
    </Box>}
    {(message || undo) && <Box ref={bubble} data-testid="robo-bubble" sx={theme => ({
      position: 'absolute', width: quiz ? 'min(308px, calc(100vw - 16px))' : 'min(288px, calc(100vw - 16px))', boxSizing: 'border-box',
      borderRadius: '18px', bgcolor: 'background.paper', color: 'text.primary', px: '15px', pt: '12px', pb: '6px',
      filter: 'drop-shadow(0 4px 14px #061d3933)', border: '1px solid', borderColor: 'divider',
      '&:after': { content: '""', position: 'absolute', left: 'var(--tip)', width: 12, height: 12,
        background: theme.palette.background.paper, transform: 'rotate(45deg)', borderColor: 'inherit' },
      '&[data-side=above]:after': { bottom: -7, borderRight: 'inherit', borderBottom: 'inherit' },
      '&[data-side=below]:after': { top: -7, borderLeft: 'inherit', borderTop: 'inherit' },
    })}>
      {message && picker}
      {model.requested && <Box role="status" sx={{ fontSize: 12, color: 'text.secondary' }}>{t(ROBO_TARGET[model.requested])}…</Box>}
      {model.requestFailed && <Box role="status" sx={{ fontSize: 12 }}>{t(ROBO.unavailable)}</Box>}
      {message && <Box key={message.id} dir="auto" aria-live="polite" sx={{ fontSize: '14px', lineHeight: 1.55, fontWeight: 500,
        overflowWrap: 'anywhere', wordBreak: 'keep-all', userSelect: 'text', maxHeight: quiz ? 'min(440px, var(--room, 50dvh))' : 'max(24px, min(200px, 50dvh - 145px))', overflowY: 'auto' }}>
        <Box sx={{ whiteSpace: 'pre-line' }}>{message.text}</Box>
        {quiz && <QuizChoices quiz={quiz} selected={selected} onSelect={i => model.answer(i)}
          correctLabel={t(ROBO.correct)} wrongLabel={t(ROBO.wrong)} />}
        {quiz && selected !== undefined && <Box sx={{ textAlign: 'end' }}><Button size="small" onClick={() => model.tryAgain()}
          sx={{ fontSize: 12, py: .25, textTransform: 'none' }}>{t(ROBO.retry)}</Button></Box>}
      </Box>}
      {model.commentFailed && <Box role="alert" sx={{ fontSize: 12, color: 'error.main', mt: .5 }}>{t(ROBO.commentFailed)}</Box>}
      {model.feedbackFailed && <Box role="alert" sx={{ fontSize: 12, color: 'error.main', mt: .5 }}>{t(ROBO.feedbackFailed)}</Box>}
      {message && feedback && <RoboFeedbackPanel key={message.id + feedback.value} model={model} />}
      {undo && <Box role="status" data-testid="robo-undo" sx={{ display: 'flex', alignItems: 'center', gap: .5, fontSize: 12,
        color: 'text.secondary', mt: message ? .5 : 0, mb: message ? 0 : '6px' }}>
        <Box component="span" sx={{ flex: 1 }}>{t(ROBO.dismissed)}</Box>
        <Button size="small" onClick={() => model.undoDismiss()} sx={{ fontSize: 12, py: 0, minWidth: 0, textTransform: 'none' }}>{t(ROBO.undo)}</Button>
      </Box>}
      {message && <Box dir="ltr" sx={{ display: 'flex', alignItems: 'center', color: 'text.secondary', mt: .5, mr: '-5px', gap: '2px' }}>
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
    </Box>}
  </Box>{card}</>;
});
