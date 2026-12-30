import { memo, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Box, IconButton, Tooltip } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import RotateLeftIcon from '@mui/icons-material/RotateLeft';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import type { PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { useViewerSnapshot } from '../PdfGpuViewer/viewportUpdates.js';
import type { OnPageEditSaved, PageEditModel } from './model.js';
import { usePhoneViewer } from '../ViewerToolbar/ViewerDocumentHeader.js';
import { FavoriteToggle } from '../page-favorites/index.js';
import { RSC } from './resource.js';

const actions = [
  { operation: 'insert-after', label: RSC.VIEWER_PAGE_EDIT_INSERT_LABEL, icon: AddIcon },
  { operation: 'delete', label: RSC.VIEWER_PAGE_EDIT_DELETE_LABEL, icon: DeleteOutlineIcon },
  { operation: 'right', label: RSC.VIEWER_PAGE_EDIT_RIGHT_LABEL, icon: RotateRightIcon },
  { operation: 'left', label: RSC.VIEWER_PAGE_EDIT_LEFT_LABEL, icon: RotateLeftIcon },
  { operation: 'replace', label: RSC.VIEWER_PAGE_EDIT_REPLACE_LABEL, icon: EditOutlinedIcon },
] as const;
const BUTTON_SIZE = 22;
const GAP = 2;
const EMPTY_PAGES = { visiblePages: [] as readonly number[], pageCount: 0, ready: false };
const selectPages = (state: PdfGpuViewerState) => ({
  visiblePages: state.visiblePages, pageCount: state.pageCount, ready: state.loadPhase === 'ready',
});

export const PageEditLayer = memo(function PageEditLayer({ controller, viewport, model, onSaved, painted }: {
  controller: PdfGpuViewerController;
  viewport: HTMLDivElement;
  model: PageEditModel;
  onSaved: OnPageEditSaved;
  painted: readonly number[];
}) {
  const { t } = usePdfitI18n();
  const phone = usePhoneViewer();
  const saving = useSyncExternalStore(model.subscribe, model.getSaving, model.getSaving);
  const { visiblePages: visible, pageCount, ready } = useViewerSnapshot(controller, EMPTY_PAGES, selectPages);
  const visiblePages = useMemo(() => visible.filter(index => painted.includes(index)), [painted, visible]);
  const groups = useRef(new Map<number, HTMLElement>());

  useLayoutEffect(() => {
    if (!ready) return;
    const project = () => {
      const view = viewport.getBoundingClientRect();
      const pages = visiblePages.map((pageIndex) =>
        viewport.querySelector(`[data-pdfgpu-page-shell="true"][data-page-index="${pageIndex}"]`)?.getBoundingClientRect());
      for (const [i, pageIndex] of visiblePages.entries()) {
        const group = groups.current.get(pageIndex);
        if (!group) continue;
        const page = pages[i];
        // Leave the fixed phone menu clear of the page star and edit buttons.
        const top = Math.max(view.top, page?.top ?? 0, phone ? 56 : 0);
        const bottom = Math.min(page?.bottom ?? 0, view.top + viewport.clientHeight);
        if (!page || page.right <= view.left || page.left >= view.right ||
          bottom - top < BUTTON_SIZE) {
          group.style.visibility = 'hidden';
          continue;
        }
        const next = pages.find((candidate) => candidate && candidate.left >= page.right - 1 &&
          candidate.top < page.bottom && candidate.bottom > page.top);
        const rightEdge = Math.min(view.left + viewport.clientWidth, next?.left ?? Infinity);
        const left = Math.max(0, Math.min(page.right + GAP, rightEdge - BUTTON_SIZE - GAP) - view.left);
        group.style.visibility = 'visible';
        group.style.height = `${bottom - top}px`;
        group.style.transform = `translate(${left}px, ${top - view.top}px)`;
        const editsFit = bottom - top >= actions.length * BUTTON_SIZE;
        const beside = editsFit && bottom - top < (actions.length + 2) * BUTTON_SIZE + GAP;
        group.style.setProperty('--palette-top', bottom - top < 2 * BUTTON_SIZE ? '0px' : `${BUTTON_SIZE}px`);
        group.style.setProperty('--palette-left', bottom - top < 2 * BUTTON_SIZE ? `-${BUTTON_SIZE}px` : '0px');
        group.style.setProperty('--star-offset', beside ? `-${BUTTON_SIZE + GAP}px` : '0px');
        group.style.setProperty('--show-edits', editsFit ? 'grid' : 'none');
      }
    };
    project();
    return controller.subscribeViewport(project);
  }, [controller, ready, viewport, visiblePages, phone]);

  if (!ready) return null;
  return <Box sx={{ position: 'absolute', inset: 0, zIndex: 4, pointerEvents: 'none', overflow: 'hidden' }}>
    {visiblePages.map((pageIndex) => {
      const page = pageIndex + 1;
      return <Box key={pageIndex}
        ref={(element: HTMLElement | null) => {
          if (element) groups.current.set(pageIndex, element);
          else groups.current.delete(pageIndex);
        }}
        onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()}
        onTouchEnd={(event) => event.stopPropagation()}
        sx={{ position: 'absolute', top: 0, left: 0, visibility: 'hidden', touchAction: 'manipulation' }}>
        <Box sx={{ display: 'flex', transform: 'translateX(var(--star-offset))' }}>
          <FavoriteToggle page={page} disabled={saving} size={BUTTON_SIZE} />
        </Box>
        <Box role="group" aria-label={t(RSC.VIEWER_PAGE_EDIT_GROUP_LABEL, { page })}
          sx={{ position: 'absolute', bottom: 0, left: 0, display: 'var(--show-edits)', pointerEvents: 'auto',
          opacity: 0.42, transition: 'opacity 120ms', bgcolor: 'background.paper', borderRadius: 1,
          boxShadow: 1, '&:focus-within': { opacity: 1 }, '@media (hover: hover)': { '&:hover': { opacity: 1 } },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}>
        {actions.map(({ operation, label, icon: Icon }) => <Tooltip key={operation} title={t(label)} placement="right" disableTouchListener>
          <span style={{ display: 'flex' }}>
          <IconButton aria-label={t(label)} size="small" disabled={saving || (operation === 'delete' && pageCount <= 1)}
            aria-haspopup={operation === 'left' || operation === 'right' ? undefined : 'dialog'}
            onClick={() => {
              if (operation === 'left' || operation === 'right') void model.save({ page, pageCount, operation }, onSaved);
              else model.open(page, pageCount, operation);
            }}
            sx={{ width: BUTTON_SIZE, height: BUTTON_SIZE, p: 0, borderRadius: 1, '& .MuiSvgIcon-root': { fontSize: 15 } }}>
            <Icon />
          </IconButton>
          </span>
        </Tooltip>)}
        </Box>
      </Box>;
    })}
  </Box>;
});
