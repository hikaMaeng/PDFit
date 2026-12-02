import { useId, useState, type MouseEvent } from 'react';
import { Box, Button, IconButton, Popover, Slider } from '@mui/material';
import { alpha } from '@mui/material/styles';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import FormatColorTextIcon from '@mui/icons-material/FormatColorText';
import type { AnnotationStyle, TextAnnotation } from '../../../common/protocol/annotations/index.js';
import type { AnnotationPageProjection } from '../../annotation/coordinates.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';

const COLORS = ['#171717', '#737373', '#ffffff', '#dc2626', '#ea580c', '#facc15',
  '#16a34a', '#0d9488', '#2563eb', '#7c3aed', '#db2777', '#fce7f3'];
const CHECKERBOARD = 'repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 0 0 / 8px 8px';
const TOOLBAR_WIDTH = 188;
const TOOLBAR_HEIGHT = 36;
const GAP = 7;
const iconSx = { width: { xs: 30, sm: 28 }, height: 28, p: 0.25, '& svg': { fontSize: 19 } };

type Props = {
  annotation: TextAnnotation;
  projection: AnnotationPageProjection;
  viewportHeight: number;
  onFormat: (fontSize: number, patch: Partial<AnnotationStyle>) => void;
  onDelete: () => void;
};

export function AnnotationTextToolbar({ annotation, projection, viewportHeight, onFormat, onDelete }: Props) {
  const { t } = usePdfitI18n();
  const paletteId = useId();
  const [palette, setPalette] = useState<{ kind: 'font' | 'background'; anchor: HTMLButtonElement } | null>(null);
  const [opacityDraft, setOpacityDraft] = useState<number | null>(null);
  const { geometry, style } = annotation;
  const { fontSize } = geometry;
  const background = palette?.kind === 'background';
  const fill = style.fillOpacity === undefined ? null : style.fillColor;
  const fillOpacity = style.fillOpacity ?? 1;
  const selectedColor = background ? fill : style.color;
  const selectedOpacity = background ? fillOpacity : style.opacity;
  const paletteLabel = t(background ? RSC.textBackground : RSC.textColor);
  const close = () => {
    setPalette(null);
    setOpacityDraft(null);
  };
  const open = (kind: 'font' | 'background', event: MouseEvent<HTMLButtonElement>) => {
    setOpacityDraft(null);
    setPalette({ kind, anchor: event.currentTarget });
  };

  const x = (geometry.x + geometry.width) * projection.scaleX;
  const y = (geometry.y + geometry.height) * projection.scaleY;
  const { a, b, c, d } = projection.rotation ?? { a: 1, b: 0, c: 0, d: 1 };
  const right = projection.left + a * x + c * y;
  const bottom = projection.top + b * x + d * y;
  const topEdge = projection.top + b * x + d * geometry.y * projection.scaleY;
  if (bottom < 0 || topEdge > viewportHeight) return null;
  const anchorY = Math.min(bottom, viewportHeight);
  const top = anchorY + GAP + TOOLBAR_HEIGHT < viewportHeight ? anchorY + GAP : anchorY - GAP - TOOLBAR_HEIGHT;

  const smallerLabel = t(RSC.textSmaller);
  const largerLabel = t(RSC.textLarger);
  const fontLabel = t(RSC.textColor);
  const backgroundLabel = t(RSC.textBackground);
  const deleteLabel = t(RSC.textDelete);

  return <Box role="group" aria-label={t(RSC.textFormatting)} dir="ltr" sx={{
    position: 'absolute',
    left: `clamp(4px, ${right - TOOLBAR_WIDTH}px, 100% - ${TOOLBAR_WIDTH + 4}px)`,
    top: Math.max(4, top),
    width: TOOLBAR_WIDTH, height: TOOLBAR_HEIGHT, boxSizing: 'border-box', zIndex: 5,
    display: 'flex', alignItems: 'center', justifyContent: 'space-evenly',
    bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1,
    boxShadow: 3, userSelect: 'none',
  }}>
    <IconButton sx={iconSx} aria-label={smallerLabel} title={smallerLabel} disabled={fontSize <= 1}
      onClick={() => onFormat(Math.max(1, fontSize - 1), {})}><ChevronLeftIcon /></IconButton>
    <Box component="span" aria-live="polite" sx={{ minWidth: 23, textAlign: 'center', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>{fontSize}</Box>
    <IconButton sx={iconSx} aria-label={largerLabel} title={largerLabel}
      onClick={() => onFormat(fontSize + 1, {})}><ChevronRightIcon /></IconButton>
    <IconButton sx={iconSx} aria-label={fontLabel} title={fontLabel} aria-haspopup="dialog"
      aria-expanded={palette?.kind === 'font'} aria-controls={palette?.kind === 'font' ? paletteId : undefined}
      onClick={(event) => open('font', event)}>
      <FormatColorTextIcon sx={{ color: style.color, borderRadius: 0.5, background: CHECKERBOARD }} />
    </IconButton>
    <IconButton sx={iconSx} aria-label={backgroundLabel} title={backgroundLabel} aria-haspopup="dialog"
      aria-expanded={background} aria-controls={background ? paletteId : undefined} onClick={(event) => open('background', event)}>
      <Box component="span" sx={{ width: 17, height: 17, borderRadius: 0.5, border: '1px solid', borderColor: 'text.secondary', background: CHECKERBOARD }}>
        {fill && <Box component="span" sx={{ display: 'block', width: '100%', height: '100%', backgroundColor: alpha(fill, fillOpacity) }} />}
      </Box>
    </IconButton>
    <IconButton sx={iconSx} color="error" aria-label={deleteLabel} title={deleteLabel} onClick={onDelete}><DeleteOutlineIcon /></IconButton>

    <Popover open={Boolean(palette)} anchorEl={palette?.anchor} onClose={close}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      slotProps={{ paper: { id: paletteId, role: 'dialog', 'aria-label': paletteLabel, sx: { p: 1.5, width: 218 } } }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.5 }}>
        {COLORS.map((color) => <IconButton key={color} size="small" aria-label={color} title={color}
          aria-pressed={selectedColor?.toLowerCase() === color}
          sx={{ p: 0.5, '&[aria-pressed=true]': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -1 } }}
          onClick={() => onFormat(fontSize, background ? { fillColor: color, fillOpacity } : { color })}>
          <Box component="span" sx={{ width: 22, height: 22, bgcolor: color, border: '1px solid #888', borderRadius: 1 }} />
        </IconButton>)}
      </Box>
      {background && <Button size="small" fullWidth aria-pressed={!fill} onClick={() => onFormat(fontSize, { fillColor: null })} sx={{ mt: 0.75 }}>{t(RSC.textTransparent)}</Button>}
      <Box sx={{ mt: 0.75, px: 0.5, fontSize: 12, color: 'text.secondary' }}>
        {t(RSC.textOpacity)}
        <Slider size="small" aria-label={t(RSC.textOpacity)} min={0} max={100} disabled={!selectedColor}
          value={selectedColor ? opacityDraft ?? Math.round(selectedOpacity * 100) : 0} valueLabelDisplay="auto"
          onChange={(_, value) => setOpacityDraft(value as number)}
          onChangeCommitted={(_, value) => {
            setOpacityDraft(null);
            const next = (value as number) / 100;
            onFormat(fontSize, background ? { fillOpacity: next } : { opacity: next });
          }} />
      </Box>
    </Popover>
  </Box>;
}
