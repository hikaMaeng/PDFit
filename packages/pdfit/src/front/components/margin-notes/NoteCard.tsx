import { memo, useCallback, useLayoutEffect, useRef, type PointerEvent } from 'react';
import { Box } from '@mui/material';
import Close from '@mui/icons-material/Close';
import DragIndicator from '@mui/icons-material/DragIndicator';
import type { Annotation, MarginNote } from '../../../common/protocol/annotations/index.js';
import { dragNote, isMarginNote, nextOrder, noteColors } from '../../annotation/marginNote.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';

export type EditNotes = (edit: (items: Annotation[]) => Annotation[]) => void;
type Geometry = MarginNote['geometry'];
type Gesture = { id: number; x: number; y: number; height: number; start: Geometry; action: 'move' | 'resize' };

function position({ x, y, width, height, margin }: Geometry) {
  return {
    [margin.side === 'left' ? 'right' : 'left']: 'calc(100% + ' + x + 'px)',
    top: 'max(0px, min(' + y * 100 + '%, 100% - ' + height + 'px))',
    width: width + 'px', height: height + 'px',
  };
}

export const NoteCard = memo(function NoteCard({ note, edit }: { note: MarginNote; edit: EditNotes }) {
  const { t, language } = usePdfitI18n();
  const { id, geometry, style, createdAt } = note;
  const { margin } = geometry;
  const card = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const change = useCallback((apply: (item: MarginNote, items: Annotation[]) => MarginNote | null) => {
    edit(items => {
      const current = items.find(item => item.id === id);
      if (!current || !isMarginNote(current)) return items;
      const next = apply(current, items);
      if (current === next) return items;
      if (!next) return items.filter(item => item !== current);
      return items.map(item => item === current ? { ...next, updatedAt: new Date().toISOString() } : item);
    });
  }, [id, edit]);

  const flush = useCallback(() => {
    if (!pending.current || !title.current || !body.current) return;
    clearTimeout(pending.current);
    pending.current = undefined;
    const name = title.current.value;
    const text = body.current.value;
    change(item => ({ ...item, geometry: { ...item.geometry, text, margin: { ...item.geometry.margin, title: name } } }));
  }, [change]);
  const schedule = () => {
    clearTimeout(pending.current);
    pending.current = setTimeout(flush, 350);
  };
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);
  useLayoutEffect(() => {
    if (pending.current) return;
    if (title.current && title.current.value !== margin.title) title.current.value = margin.title;
    if (body.current && body.current.value !== geometry.text) body.current.value = geometry.text;
  }, [margin.title, geometry.text]);

  const raise = () => change((item, items) => {
    const order = nextOrder(items.filter(isMarginNote));
    if (order === item.geometry.margin.order + 1) return item;
    return { ...item, geometry: { ...item.geometry, margin: { ...item.geometry.margin, order } } };
  });
  const colorIndex = noteColors.indexOf(style.fillColor ?? '');
  const nextColor = noteColors[(colorIndex + 1) % noteColors.length];
  function start(event: PointerEvent, action: Gesture['action']) {
    const height = card.current?.parentElement?.getBoundingClientRect().height;
    if (!height || !event.isPrimary || event.button !== 0 || (event.target as Element).closest('button')) return;
    if (event.target !== title.current) event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, height, start: geometry, action };
  }
  function drag(event: PointerEvent, phase: 'preview' | 'save' | 'cancel') {
    const g = gesture.current;
    if (g?.id !== event.pointerId || !card.current) return;
    const dx = event.clientX - g.x, dy = event.clientY - g.y;
    if (phase !== 'preview') gesture.current = null;
    if (phase === 'cancel' || Math.hypot(dx, dy) < 3) {
      Object.assign(card.current.style, position(geometry));
      if (phase === 'save' && g.action === 'move') title.current?.focus({ preventScroll: true });
      return;
    }
    const { x, y, width, height } = dragNote(g.start, g.height, g.action, dx, dy);
    const box = { x, y, width, height };
    Object.assign(card.current.style, position({ ...geometry, ...box }));
    if (phase === 'save') change(item => ({ ...item, geometry: { ...item.geometry, ...box } }));
  }

  return <Box ref={card} data-margin-note={margin.side} data-testid="margin-note" onPointerDownCapture={raise}
    onPointerMove={event => drag(event, 'preview')} onPointerUp={event => drag(event, 'save')}
    onLostPointerCapture={event => drag(event, 'cancel')} onPointerCancel={event => drag(event, 'cancel')}
    style={{ ...position(geometry), backgroundColor: style.fillColor ?? noteColors[0], zIndex: margin.order }}
    sx={{ position: 'absolute', pointerEvents: 'auto', display: 'flex', flexDirection: 'column', maxHeight: '100%',
      overflow: 'hidden', borderRadius: '6px', color: '#302b23', boxShadow: '0 4px 14px #0003, 0 1px 3px #0002',
      '& input, & textarea': { border: 0, outline: 'none', minWidth: 0, background: 'transparent', color: 'inherit',
        fontFamily: 'inherit', fontSize: 14, '&::placeholder': { color: '#302b2399', opacity: 1 } },
      '& button': { display: 'grid', placeItems: 'center', bgcolor: 'transparent', color: 'inherit', border: 0,
        borderRadius: 1, width: 24, height: 24, p: 0, cursor: 'pointer', '&:hover': { bgcolor: '#0001' } } }}>
    <Box onPointerDown={event => start(event, 'move')} sx={{ display: 'flex', alignItems: 'center', flexShrink: 0,
      px: '4px', height: 30, bgcolor: '#0000000c', touchAction: 'none', cursor: 'grab', '&:active': { cursor: 'grabbing' } }}>
      <DragIndicator sx={{ opacity: 0.45, fontSize: 17 }} />
      <input ref={title} dir="auto" aria-label={t(RSC.VIEWER_NOTE_TITLE_LABEL)} placeholder={t(RSC.VIEWER_NOTE_TITLE_LABEL)}
        style={{ flex: 1, fontWeight: 600 }} maxLength={100000} defaultValue={margin.title} onChange={schedule} onBlur={flush}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) body.current?.focus(); }} />
      <button type="button" title={t(RSC.VIEWER_NOTE_COLOR_BUTTON)} aria-label={t(RSC.VIEWER_NOTE_COLOR_BUTTON)}
        onClick={() => change(item => ({ ...item, style: { ...item.style, fillColor: nextColor } }))}>
        <span style={{ width: 14, height: 14, borderRadius: '50%', backgroundColor: nextColor, border: '1px solid #0004' }} />
      </button>
      <button type="button" title={t(RSC.VIEWER_NOTE_DELETE_BUTTON)} aria-label={t(RSC.VIEWER_NOTE_DELETE_BUTTON)}
        onClick={() => change(() => null)}><Close sx={{ fontSize: 17 }} /></button>
    </Box>
    <textarea ref={body} dir="auto" aria-label={t(RSC.VIEWER_NOTE_BODY_LABEL)} placeholder={t(RSC.VIEWER_NOTE_BODY_LABEL)}
      defaultValue={geometry.text} onChange={schedule} onBlur={flush} maxLength={100000}
      style={{ flex: 1, minHeight: 0, padding: '9px 12px', lineHeight: 1.55, resize: 'none', overscrollBehavior: 'contain' }} />
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px', fontSize: 11, color: '#302b23ad' }}>
      <time dateTime={createdAt}>{new Date(createdAt).toLocaleDateString(language)}</time>
      <Box title={t(RSC.VIEWER_NOTE_RESIZE_LABEL)} data-testid="note-resize" onPointerDown={event => start(event, 'resize')}
        sx={{ width: 20, height: 20, touchAction: 'none', cursor: 'nwse-resize',
          '&::after': { content: '""', display: 'block', width: 12, height: 12, m: '4px',
            background: 'repeating-linear-gradient(135deg, transparent 0 2px, #302b2380 2px 3px)',
            clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' } }} />
    </Box>
  </Box>;
});
