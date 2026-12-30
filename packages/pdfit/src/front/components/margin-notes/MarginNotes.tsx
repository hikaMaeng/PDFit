import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { Box } from '@mui/material';
import NoteAddOutlined from '@mui/icons-material/NoteAddOutlined';
import type { PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import type { Annotation } from '../../../common/protocol/annotations/index.js';
import { createMarginNote, isMarginNote, type Side } from '../../annotation/marginNote.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { spreadRowPages } from '../../viewer/spreadPairing.js';
import { useViewerSnapshot } from '../PdfGpuViewer/viewportUpdates.js';
import { NoteCard, type EditNotes } from './NoteCard.js';
import { RSC } from './resource.js';

type Props = {
  controller: PdfGpuViewerController;
  viewport: HTMLElement;
  documentId: string;
  annotations: readonly Annotation[];
  edit: EditNotes;
};

const select = ({ visiblePages, viewMode, spreadPairing, pageCount }: PdfGpuViewerState) =>
  ({ visiblePages, viewMode, spreadPairing, pageCount });
const empty: ReturnType<typeof select> = { visiblePages: [], viewMode: 'single', spreadPairing: 'paired', pageCount: 0 };

// This layer shares the canvas translation but sits outside the scrolling, clipped PDF surface.
export const MarginNotes = memo(function MarginNotes({ controller, viewport, documentId, annotations, edit }: Props) {
  const { t } = usePdfitI18n();
  const { visiblePages, viewMode, spreadPairing, pageCount } = useViewerSnapshot<ReturnType<typeof select>>(controller, empty, select);
  const groups = useRef(new Map<number, HTMLDivElement>());
  const notes = useMemo(() => annotations.filter(isMarginNote), [annotations]);
  const pages = useMemo(() => visiblePages.map(index => {
    const row = viewMode === 'spread' ? spreadRowPages(index + 1, pageCount, spreadPairing) : [index + 1];
    return { index, first: row[0] - 1, last: row[row.length - 1] - 1 };
  }), [visiblePages, viewMode, spreadPairing, pageCount]);

  useLayoutEffect(() => {
    const project = () => {
      const origin = viewport.getBoundingClientRect();
      const bounds = new Map<number, DOMRect>();
      for (const shell of viewport.querySelectorAll<HTMLElement>('[data-pdfgpu-page-shell][data-page-index]')) {
        bounds.set(Number(shell.dataset.pageIndex), shell.getBoundingClientRect());
      }
      for (const { index, first, last } of pages) {
        const group = groups.current.get(index);
        if (!group) continue;
        const page = bounds.get(index);
        group.hidden = !page?.height;
        if (!page?.height) continue;
        const left = (bounds.get(first) ?? page).left;
        const right = (bounds.get(last) ?? page).right;
        group.style.left = (left - origin.left) + 'px';
        group.style.top = (page.top - origin.top) + 'px';
        group.style.width = (right - left) + 'px';
        group.style.height = page.height + 'px';
      }
    };
    project();
    return controller.subscribeViewport(project);
  }, [controller, viewport, pages]);

  function add(index: number, side: Side) {
    const height = groups.current.get(index)?.getBoundingClientRect().height;
    if (height) edit(items => [...items, createMarginNote(documentId, index, side, height, items.filter(isMarginNote))]);
  }

  return <Box dir="ltr" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 6 }}>
    {pages.map(({ index, first, last }) => {
      const button = (side: Side) => {
        const label = t(side === 'left' ? RSC.VIEWER_NOTE_LEFT_BUTTON : RSC.VIEWER_NOTE_RIGHT_BUTTON, { page: index + 1 });
        return <Box component="button" type="button" aria-label={label} title={label} data-testid={'add-note-' + side}
          onClick={() => add(index, side)} sx={{ position: 'absolute', top: '50%', transform: 'translateY(-50%)',
            [side === 'left' ? 'right' : 'left']: 'calc(100% + 3px)', width: 23, height: 30, display: 'grid',
            placeItems: 'center', p: 0, border: 0, borderRadius: 1, bgcolor: 'background.paper', color: 'text.primary',
            pointerEvents: 'auto', cursor: 'pointer', opacity: 0.48, transition: 'opacity 120ms',
            '&:hover, &:focus-visible': { opacity: 1 } }}>
          <NoteAddOutlined sx={{ fontSize: 18 }} />
        </Box>;
      };
      return <div key={index} data-note-page={index} style={{ position: 'absolute' }}
        ref={node => { if (node) groups.current.set(index, node); else groups.current.delete(index); }}>
        {first === index && button('left')}
        {last === index && button('right')}
        {notes.filter(item => item.pageIndex === index).map(note => <NoteCard key={note.id} note={note} edit={edit} />)}
      </div>;
    })}
  </Box>;
});
