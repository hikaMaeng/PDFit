import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTheme } from '@mui/material/styles';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import StickyNote2Icon from '@mui/icons-material/StickyNote2';
import ChatBubbleIcon from '@mui/icons-material/ChatBubble';
import EditIcon from '@mui/icons-material/Edit';
import { indicatorColor, usePageScan, type PageIndicators } from './pageIndicators.js';
import { sliderGeometry, sliderIcons } from './pageSliderScale.js';

const symbols = { clip: AttachFileIcon, sticker: StickyNote2Icon, comment: ChatBubbleIcon, annotation: EditIcon };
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
    transform: 'translateY(-50%)', overflow: 'visible' }}>
    {width > 0 && icons.map(({ page, kind, x, target, above }) => {
      const Icon = symbols[kind];
      return <g key={page + kind} data-page={page} data-kind={kind} data-side={above ? 'above' : 'below'}
        color={indicatorColor(kind, theme)}>
        <line x1={x} y1={above ? 8 : 16} x2={target} y2={above ? 11 : 13} stroke="currentColor" />
        <Icon x={x - 5} y={above ? -1 : 15} style={{ width: 10, height: 10 }} />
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
      style={{ position: 'absolute', insetBlock: 0, insetInlineStart: start(run.start) * 100 + '%',
        width: (start(run.end + 1) - start(run.start)) * 100 + '%', minWidth: 1,
        backgroundColor: indicatorColor(run.value, theme) }} />)}
    <SliderIcons {...props} />
  </span>;
});
