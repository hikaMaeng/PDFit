import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTheme } from '@mui/material/styles';
import { indicatorColor, usePageScan, type PageIndicators } from './pageIndicators.js';
import { sliderGeometry, sliderIcons } from './pageSliderScale.js';

// Draw in rail pixels so the symbol and its leader share a coordinate system.
const symbols = {
  clip: <path d="M7 2.5v3.3a2.5 2.5 0 1 1-5 0V2.4a1.6 1.6 0 0 1 3.2 0v3.4a.7.7 0 0 1-1.4 0V3"
    stroke="currentColor" strokeWidth="1.1" fill="none" strokeLinecap="round" transform="rotate(32 4.5 4.5)" />,
  sticker: <path d="M.5.5h8v4h-4v4h-4zM5.5 5.5h3l-3 3z" />,
  comment: <path d="M0 1h9v6H4L1 9V7H0z" />,
  annotation: <path d="m.5 8.5.5-3 4-4 2.5 2.5-4 4zM5.8.8 6.6 0 9 2.4l-.8.8z" />,
};
type Props = { indicators: PageIndicators; pageCount: number; coverAlone?: boolean };

const SliderIcons = memo(function SliderIcons({ indicators, pageCount, coverAlone }: Props) {
  const theme = useTheme();
  const { comments, clipPages, stickerPages, drawingPages } = indicators;
  const commentPages = useSyncExternalStore(comments.subscribe, comments.getSnapshot, comments.getSnapshot);
  const rail = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(rail.current!);
    return () => observer.disconnect();
  }, []);
  const icons = useMemo(() => sliderIcons({
    clip: clipPages, sticker: stickerPages, comment: commentPages, annotation: drawingPages,
  }, pageCount, coverAlone, width), [clipPages, stickerPages, commentPages, drawingPages, pageCount, coverAlone, width]);
  return <svg ref={rail} width="100%" height="24" style={{ position: 'absolute', top: '50%', left: 0,
    transform: 'translateY(-50%)', overflow: 'visible', zIndex: 3, filter: 'drop-shadow(0 0 0.5px #0009)' }}>
    {width > 0 && icons.map(({ page, kind, x, target, above }) => {
      return <g key={page + kind} data-page={page} data-kind={kind} data-side={above ? 'above' : 'below'}
        color={indicatorColor(kind, theme)}>
        <line x1={x} y1={above ? 8 : 16} x2={target} y2={above ? 11 : 13} stroke="currentColor" />
        <g fill="currentColor" transform={`translate(${x - 4.5} ${above ? 0 : 15})`}>{symbols[kind]}</g>
      </g>;
    })}
  </svg>;
});

export const SliderIndicators = memo(function SliderIndicators(props: Props) {
  const theme = useTheme();
  const { scanRuns } = usePageScan(props.indicators.scan, props.pageCount);
  const { start } = sliderGeometry(props.pageCount, props.coverAlone);
  return <span aria-hidden="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    {scanRuns.map(run => <span key={run.start} data-status={run.value} data-first-page={run.start} data-last-page={run.end}
      style={{ position: 'absolute', insetBlock: 0, zIndex: 1, insetInlineStart: start(run.start) * 100 + '%',
        width: (start(run.end + 1) - start(run.start)) * 100 + '%', minWidth: 1,
        backgroundColor: indicatorColor(run.value, theme) }} />)}
    <SliderIcons {...props} />
  </span>;
});
