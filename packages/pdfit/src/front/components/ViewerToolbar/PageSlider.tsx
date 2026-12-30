import { memo, useState, type CSSProperties } from 'react';
import { favoriteStarPath } from '../page-favorites/index.js';
import type { PageIndicators } from './pageIndicators.js';
import { SliderIndicators } from './SliderIndicators.js';
import Slider from '@mui/material/Slider';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { pageSliderScale, type FavoriteMark } from './pageSliderScale.js';

function ColorMark({ ownerState, style, className, 'data-index': index }: {
  ownerState: { marks: FavoriteMark[] }; style: CSSProperties; className: string; 'data-index': number;
}) {
  const { color, secondColor } = ownerState.marks[index];
  return <svg aria-hidden="true" className={className} data-index={index} viewBox="0 0 24 23" style={{
    ...style, position: 'absolute', top: '50%', transform: 'translate(-50%, -50%)',
    width: 10, height: 10, pointerEvents: 'none', zIndex: 4, overflow: 'visible',
  }}>
    <path d={favoriteStarPath} fill={color} stroke="rgba(0,0,0,0.65)" strokeWidth="3" paintOrder="stroke" />
    {secondColor && <path d={favoriteStarPath} fill={secondColor} style={{ clipPath: 'inset(0 0 0 50%)' }} />}
  </svg>;
}

export const PageSlider = memo(function PageSlider({ currentPage, pageCount, coverAlone, disabled, navigate, marks, indicators }: {
  indicators?: PageIndicators;
  marks?: FavoriteMark[];
  currentPage: number;
  pageCount: number;
  coverAlone?: boolean;
  disabled?: boolean;
  navigate: (page: number) => void;
}) {
  const { t } = usePdfitI18n();
  const [preview, setPreview] = useState<number | null>(null);
  const scale = pageSliderScale(coverAlone);
  const last = scale.position(pageCount);
  return <Slider data-testid="viewer-page-slider" aria-label={t('pageNumber')}
    track={indicators ? 'normal' : false}
    slotProps={{ rail: { children: indicators && pageCount > 0 && <SliderIndicators indicators={indicators}
      pageCount={pageCount} coverAlone={coverAlone} /> } }}
    slots={{ mark: ColorMark }} marks={marks} min={1} max={Math.max(2, last)} disabled={disabled || last < 2}
    value={last < 2 ? 1 : preview ?? scale.position(currentPage)}
    scale={last < 2 ? () => 1 : scale.page} valueLabelDisplay="auto"
    onChange={(_, position) => { if (typeof position === 'number') setPreview(position); }}
    onTouchCancel={() => setPreview(null)}
    onChangeCommitted={(_, position) => {
      setPreview(null);
      if (typeof position === 'number') navigate(scale.page(position));
    }}
    sx={{
      // Keep a 24px hit area around the one-pixel line.
      flex: 1, minWidth: 0, mx: 0.5, height: '1px', py: '11.5px',
      '@media (pointer: coarse)': { py: '11.5px' },
      '& .MuiSlider-rail, & .MuiSlider-track': { top: 'calc(50% - 0.5px)', transform: 'none' },
      // Keep the rail out of a stacking context so only the icons sit above the thumb.
      '& .MuiSlider-rail': { opacity: 1, bgcolor: 'transparent', pointerEvents: 'none',
        '&::before': { content: '""', position: 'absolute', inset: 0, borderRadius: 'inherit',
          bgcolor: indicators ? 'currentColor' : 'grey.400', opacity: indicators ? 0.38 : 1 } },
      '& .MuiSlider-track': { border: 0 },
      '& .MuiSlider-thumb': { zIndex: 2, width: 16, height: 16, '&::after': { height: 24, width: 24 } },
    }}
  />;
});
