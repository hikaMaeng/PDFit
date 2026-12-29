import { memo, useState } from 'react';
import Slider from '@mui/material/Slider';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { pageSliderScale } from './pageSliderScale.js';

export const PageSlider = memo(function PageSlider({ currentPage, pageCount, coverAlone, disabled, navigate, marks }: {
  marks?: { value: number }[];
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
    marks={marks} min={1} max={Math.max(2, last)} disabled={disabled || last < 2}
    value={last < 2 ? 1 : preview ?? scale.position(currentPage)}
    scale={last < 2 ? () => 1 : scale.page} valueLabelDisplay="auto"
    onChange={(_, position) => { if (typeof position === 'number') setPreview(position); }}
    onTouchCancel={() => setPreview(null)}
    onChangeCommitted={(_, position) => {
      setPreview(null);
      if (typeof position === 'number') navigate(scale.page(position));
    }}
    sx={{
      flex: 1, minWidth: 0, mx: 1, height: 3, py: '10.5px',
      '@media (pointer: coarse)': { py: '10.5px' },
      '& .MuiSlider-track': { border: 0 },
      '& .MuiSlider-mark': { width: 2, height: 20, bgcolor: 'warning.main', opacity: 1, pointerEvents: 'none' },
      '& .MuiSlider-thumb': { width: 16, height: 16, '&::after': { height: 24, width: 24 } },
    }}
  />;
});
