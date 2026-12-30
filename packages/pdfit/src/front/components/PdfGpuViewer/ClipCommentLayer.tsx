import { PdfitMarkdown } from '../markdown/PdfitMarkdown.js';
import { Box, Popper } from '@mui/material';
import { useEffect, useState, type RefObject } from 'react';

/** Observe the surface without putting a pointer target above PDF text or other tools. */
export function ClipCommentLayer({ surface }: { surface: RefObject<HTMLDivElement | null> }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const root = surface.current;
    if (!root) return;
    let frame = 0;
    let timer = 0;
    let hovered: HTMLElement | null = null;
    let dragged = false;
    const hide = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      hovered = null;
      setAnchor(null);
    };
    const show = (event: MouseEvent, immediate: boolean) => {
      if (event.target instanceof Element && event.target.closest('button, textarea, input, [role="dialog"]')) {
        hide();
        return;
      }
      const candidates = root.querySelectorAll<HTMLElement>('[data-clip-comment]');
      for (let i = candidates.length - 1; i >= 0; i--) {
        const region = candidates[i];
        const rect = region.getBoundingClientRect();
        if (!rect.width || event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) continue;
        if (hovered === region && !immediate) return;
        hide();
        hovered = region;
        if (immediate) setAnchor(region);
        else timer = window.setTimeout(() => setAnchor(region), 200);
        return;
      }
      if (hovered) hide();
    };
    const move = (event: PointerEvent) => {
      if (event.buttons) { dragged = true; hide(); return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => show(event, false));
    };
    const down = () => { dragged = false; hide(); };
    const click = (event: MouseEvent) => { if (!dragged) show(event, true); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true, passive: true };
    root.addEventListener('pointermove', move, options);
    root.addEventListener('pointerdown', down, options);
    root.addEventListener('click', click, options);
    root.addEventListener('pointerleave', hide, { signal: controller.signal });
    root.addEventListener('scroll', hide, options);
    window.addEventListener('keydown', key, options);
    window.addEventListener('resize', hide, options);
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [surface]);
  const comment = anchor?.isConnected && anchor.dataset.clipComment;
  if (!comment) return null;
  return <Popper open anchorEl={anchor} placement="top" sx={{ zIndex: 'tooltip', pointerEvents: 'none' }}>
    <Box role="tooltip" sx={{ m: 1, px: 1.25, py: 0.75, maxWidth: 'min(360px, 85vw)',
      overflowWrap: 'anywhere', bgcolor: 'grey.900', color: 'white', borderRadius: 1, boxShadow: 3, fontSize: 13 }}>
      <PdfitMarkdown body={comment} />
    </Box>
  </Popper>;
}
