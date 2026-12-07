import { useRef, type PointerEvent } from 'react';
import { Box, Button, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import type { ComicBalloon } from '../../../common/protocol/study-comic/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { StudyComicModel } from './model.js';
import { comicKeys as k } from './resource.js';

type Point = { x: number; y: number };
const fraction = (value: number) => Math.max(0, Math.min(1, value));

function imagePoint(event: PointerEvent<HTMLElement>): Point {
  const box = event.currentTarget.getBoundingClientRect();
  return { x: fraction((event.clientX - box.left) / box.width), y: fraction((event.clientY - box.top) / box.height) };
}

const rectangle = (from: Point, to: Point): ComicBalloon => ({
  x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y),
});
const position = ({ x, y, width, height }: ComicBalloon) => ({
  left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%`,
});

export function BalloonPlacementEditor({ model }: { model: StudyComicModel }) {
  const { t } = usePdfitI18n();
  const drag = useRef<{ pointer: number; from: Point; line: number } | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const placement = model.placement;
  if (!placement) return null;
  const { panel, line, balloons, src, clearInk } = placement;

  function reset() {
    drag.current = null;
    if (preview.current) preview.current.style.display = 'none';
  }

  return <Stack spacing={1.25} sx={{ p: 1.5 }}>
    <Typography variant="body2">{t(k.drawBalloon)}</Typography>
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5 }}>
      {panel.dialogue.map(({ text }, index) => <Button key={index} size="small" variant={line === index ? 'contained' : 'outlined'}
        aria-pressed={line === index} onClick={() => model.selectBalloonLine(index)}>{index + 1}. {text}</Button>)}
    </Stack>
    <Box aria-label={t(k.drawBalloon)} role="group" data-testid="comic-balloon-canvas"
      sx={{ position: 'relative', touchAction: 'none', userSelect: 'none', cursor: 'crosshair' }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current || !panel.dialogue.length || model.editorSaving) return;
        drag.current = { pointer: event.pointerId, from: imagePoint(event), line };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId || !preview.current) return;
        Object.assign(preview.current.style, position(rectangle(active.from, imagePoint(event))), { display: 'block' });
      }}
      onPointerUp={(event) => {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        const rect = rectangle(active.from, imagePoint(event));
        reset();
        if (rect.width >= 0.01 && rect.height >= 0.01) model.updateBalloon(rect, active.line);
      }}
      onPointerCancel={reset} onLostPointerCapture={reset}>
      <Box component="img" src={src} alt="" draggable={false} sx={{ display: 'block', width: '100%', pointerEvents: 'none' }} />
      {balloons.map((rect, index) => rect && <Box key={index} data-balloon-index={index + 1}
        sx={{ ...position(rect), position: 'absolute', border: '2px solid', color: 'primary.contrastText', pointerEvents: 'none',
          borderColor: index === line ? 'primary.main' : 'warning.main', boxShadow: '0 0 0 1px rgba(0,0,0,.65)' }}>
        <Box component="span" sx={{ bgcolor: index === line ? 'primary.main' : 'warning.dark', px: 0.5 }}>{index + 1}</Box>
      </Box>)}
      <Box ref={preview} sx={{ position: 'absolute', display: 'none', border: '2px dashed', borderColor: 'primary.light',
        boxShadow: '0 0 0 1px rgba(0,0,0,.65)', pointerEvents: 'none' }} />
    </Box>
    <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
      <Button size="small" disabled={!balloons[line]} onClick={() => model.updateBalloon(null)}>{t(k.clearBalloon)}</Button>
      <FormControlLabel label={t(k.clearBalloonInk)} control={<Checkbox checked={clearInk}
        onChange={(_, checked) => model.setClearInk(checked)} />} />
    </Stack>
  </Stack>;
}
