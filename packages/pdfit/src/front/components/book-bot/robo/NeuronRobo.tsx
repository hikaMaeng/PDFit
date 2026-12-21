import { Box, Button, IconButton } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Remove from '@mui/icons-material/Remove';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePdfitI18n } from '../../../i18n/usePdfitI18n.js';
import type { BookBotModel } from '../model.js';
import { getRobo } from './model.js';
import { Neuron } from './Neuron.js';
import { ROBO } from './resource.js';

type Point = { x: number; y: number };
const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
const hideOffset = 24;
const tool = { p: 0, width: 26, height: 26, color: 'inherit', '&:hover': { bgcolor: '#67baff33' },
  '&:disabled': { color: 'inherit', opacity: .27 }, '&:focus-visible': { outline: '2px solid #3698fc' } };

export const NeuronRobo = memo(function NeuronRobo({ bot, page }: { bot: BookBotModel; page: number }) {
  const { t, language } = usePdfitI18n();
  const model = getRobo(bot);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const message = model.current;
  const quiz = message?.quiz;
  const selected = model.selection;
  const [small, minimize] = useState(false);
  const [trick, play] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const position = useRef<Point>();
  const grip = useRef<Point>();
  const start = useRef<Point>();
  const dragged = useRef(false);
  useLayoutEffect(() => { model.follow(page, language); }, [model, page, language]);
  useEffect(() => {
    const sync = () => model.setVisible(!small && !document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => { document.removeEventListener('visibilitychange', sync); model.setVisible(false); };
  }, [model, small]);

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
    card.style.setProperty('--room', Math.max(55, (above ? y : h - y - height) - 82) + 'px');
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
  }, [small, message]);

  if (small) return <IconButton aria-label={t(ROBO.restore)} title={t(ROBO.restore)} onClick={() => minimize(false)}
    sx={{ position: 'fixed', zIndex: 20, right: 26, bottom: 12, width: 34, height: 34, p: '2px',
      filter: 'drop-shadow(0 2px 3px #0c233d55)', '&:hover': { transform: 'scale(1.12)' } }}>
    <Neuron small />
  </IconButton>;

  return <Box ref={root} data-testid="neuron-robo" sx={{ position: 'fixed', zIndex: 20,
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
    <IconButton aria-label={t(ROBO.hide)} title={t(ROBO.hide)} onClick={() => { play(0); minimize(true); }}
      sx={{ ...tool, position: 'absolute', top: 0, right: -hideOffset, bgcolor: 'background.paper', color: 'text.secondary',
        boxShadow: '0 1px 5px #08295240', '&:hover': { bgcolor: 'background.default' }, width: 22, height: 22 }}>
      <Remove sx={{ fontSize: 16 }}/>
    </IconButton>
    {message && <Box ref={bubble} data-testid="robo-bubble" sx={theme => ({
      position: 'absolute', width: quiz ? 'min(308px, calc(100vw - 16px))' : 'min(264px, calc(100vw - 16px))', boxSizing: 'border-box',
      borderRadius: '18px', bgcolor: 'background.paper', color: 'text.primary', px: '15px', pt: '12px', pb: '6px',
      filter: 'drop-shadow(0 4px 14px #061d3933)', border: '1px solid', borderColor: 'divider',
      '&:after': { content: '""', position: 'absolute', left: 'var(--tip)', width: 12, height: 12,
        background: theme.palette.background.paper, transform: 'rotate(45deg)', borderColor: 'inherit' },
      '&[data-side=above]:after': { bottom: -7, borderRight: 'inherit', borderBottom: 'inherit' },
      '&[data-side=below]:after': { top: -7, borderLeft: 'inherit', borderTop: 'inherit' },
    })}>
      <Box key={message.id} dir="auto" aria-live="polite" sx={{ fontSize: '14px', lineHeight: 1.55, fontWeight: 500,
        overflowWrap: 'anywhere', wordBreak: 'keep-all', userSelect: 'text', maxHeight: quiz ? 'min(440px, var(--room, 50dvh))' : 'max(24px, min(200px, 50dvh - 145px))', overflowY: 'auto' }}>
        {quiz && <Box sx={{ fontSize: 12, color: 'primary.main', fontWeight: 700, mb: .5 }}>{t(ROBO.quiz)}</Box>}
        {message.text}
        {quiz && <Box sx={{ display: 'grid', gap: .5, mt: 1 }}>
          {quiz.choices.map((label, i) => {
            const right = selected !== undefined && i === quiz.correct;
            const wrong = selected === i && !right;
            return <Button key={i} variant="outlined" onClick={() => model.answer(i)}
              disabled={selected !== undefined} aria-pressed={selected === i}
              aria-label={right ? label + ' · ' + t(ROBO.correct) : label}
              sx={{ justifyContent: 'flex-start', textAlign: 'start', lineHeight: 1.35, textTransform: 'none',
                fontSize: 13, fontWeight: 500, gap: 1, minHeight: 34, px: 1, borderRadius: '10px', color: 'text.primary',
                borderColor: 'divider', '&.Mui-disabled': {
                  color: right ? 'success.main' : wrong ? 'error.main' : 'text.secondary',
                  borderColor: right || wrong ? 'currentColor' : 'divider',
                } }}>
              <Box component="span" aria-hidden sx={{ fontWeight: 700 }}>{right ? '✓' : wrong ? '×' : i + 1}</Box>
              {label}
            </Button>;
          })}
          {selected !== undefined && <Box role="status" sx={{ mt: .5, fontSize: 13 }}>
            <Box sx={{ fontWeight: 700 }}>{t(selected === quiz.correct ? ROBO.correct : ROBO.wrong)}</Box>
            {quiz.feedback?.[selected] ?? quiz.explanation}
          </Box>}
        </Box>}
      </Box>
      <Box dir="ltr" sx={{ display: 'flex', alignItems: 'center', color: 'text.secondary', mt: .5, mr: '-5px', gap: .25 }}>
        <Box component="span" sx={{ fontSize: 11, flex: 1 }}>{t(ROBO.page, { page: message.page })}</Box>
        {quiz && selected !== undefined && <Button size="small" onClick={() => model.tryAgain()}
          sx={{ fontSize: 12, py: .25, textTransform: 'none' }}>{t(ROBO.retry)}</Button>}
        <IconButton sx={tool} aria-label={t(ROBO.previous)} disabled={!model.previous} onClick={() => void model.move(-1)}>
          <ChevronLeft fontSize="small"/>
        </IconButton>
        <IconButton sx={tool} aria-label={t(ROBO.next)} disabled={!model.next} onClick={() => void model.move(1)}>
          <ChevronRight fontSize="small"/>
        </IconButton>
      </Box>
    </Box>}
  </Box>;
});
