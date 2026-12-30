import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { PdfGpuViewerController } from '@pdfgpu/core';
import type { Annotation, AnnotationPoint, AnnotationStyle, AnnotationTool } from '../../../common/protocol/annotations/index.js';
import { annotationFromGesture, createTextAnnotation, DEFAULT_TEXT_SIZE, resizeAnnotation, translateAnnotation } from '../../annotation/model.js';
import { annotationPageTransform, layerPointToPagePoint, projectAnnotationPages, type AnnotationPageProjection } from '../../annotation/coordinates.js';
import { limitStickerMove, placeSticker, transformSticker } from '../../annotation/sticker.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { StickerPicker } from '../stickers/StickerPicker.js';
import { canEditAnnotation, type ViewerToolModel } from '../../viewer/toolModel.js';
import { AnnotationShape } from './AnnotationShape.js';
import { AnnotationSelection } from './AnnotationSelection.js';
import { AnnotationToolbar } from './AnnotationToolbar.js';
import { AnnotationTextEditor, type AnnotationTextDraft } from './AnnotationTextEditor.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

type Props = {
  controller: PdfGpuViewerController | null;
  annotations: readonly Annotation[];
  visiblePages: readonly number[];
  viewportElement: HTMLElement | null;
  documentId: string;
  tool: AnnotationTool;
  toolModel: ViewerToolModel;
  style: AnnotationStyle;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onCommit: (annotations: Annotation[], previous?: Annotation[]) => void;
  pageProjections?: ReadonlyMap<number, AnnotationPageProjection>;
  pageShellSelector?: string;
};
type Hit = { pageIndex: number; point: AnnotationPoint; shell: HTMLElement };
type Gesture = {
  hit: Hit;
  pointerId: number;
  points: AnnotationPoint[];
  mode: { type: 'draw' } | { type: 'edit'; annotation: Annotation; handle: 'move' | 'rotate' | 'nw' | 'ne' | 'sw' | 'se' | 'start' | 'end' };
};
const NO_ANNOTATIONS: readonly Annotation[] = [];
const TOOL_HINTS: Partial<Record<AnnotationTool, string>> = {
  highlight: '형광펜 활성화 · PDF 위에서 영역을 드래그하세요',
  text: '텍스트 추가 활성화 · PDF 위에서 입력할 위치를 클릭하세요',
  pen: '자유 그리기 활성화 · PDF 위에서 드래그해 그리세요',
  rectangle: '사각형 활성화 · PDF 위에서 영역을 드래그하세요',
  circle: '원 활성화 · PDF 위에서 영역을 드래그하세요',
  line: '선 활성화 · PDF 위에서 시작점부터 끝점까지 드래그하세요',
  arrow: '화살표 활성화 · PDF 위에서 시작점부터 끝점까지 드래그하세요',
};

const PageAnnotations = memo(function PageAnnotations({ pageIndex, scaleX, scaleY, annotations, editingId, tool }: {
  pageIndex: number;
  scaleX: number;
  scaleY: number;
  annotations: readonly Annotation[];
  editingId: string | null;
  tool: AnnotationTool;
}) {
  const projection = { pageIndex, scaleX, scaleY, left: 0, top: 0 };
  return annotations.map((annotation) => annotation.id === editingId ? null : <AnnotationShape key={annotation.id} annotation={annotation} projection={projection} tool={tool} />);
});

function localProjection(projection: AnnotationPageProjection): AnnotationPageProjection {
  return { ...projection, left: 0, top: 0, rotation: undefined };
}

/** The gesture owns a single draft. Persisted annotations change only on commit. */
export function AnnotationLayer({ controller, annotations, visiblePages, viewportElement, documentId, tool, toolModel, style, selectedId, onSelect, onCommit, pageProjections, pageShellSelector = '[data-pdfgpu-page-shell="true"]' }: Props) {
  const { ui } = usePdfitI18n();
  const svgRef = useRef<SVGSVGElement>(null);
  const inkRef = useRef<SVGPolylineElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastPoint = useRef<AnnotationPoint | null>(null);
  const previewFrame = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<Annotation | null>(null);
  const [inkPage, setInkPage] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<AnnotationTextDraft | null>(null);
  const projections = pageProjections ?? (controller ? projectAnnotationPages(controller, visiblePages) : new Map<number, AnnotationPageProjection>());
  const byPage = useMemo(() => {
    const pages = new Map<number, Annotation[]>();
    const ids = new Map<string, Annotation>();
    for (const annotation of annotations) {
      if (annotation.type === 'text' && annotation.geometry.margin) continue;
      ids.set(annotation.id, annotation);
      const entries = pages.get(annotation.pageIndex);
      if (entries) entries.push(annotation);
      else pages.set(annotation.pageIndex, [annotation]);
    }
    return { pages, ids };
  }, [annotations]);

  const stopPreviewFrame = useCallback(() => {
    if (previewFrame.current !== undefined) cancelAnimationFrame(previewFrame.current);
    previewFrame.current = undefined;
  }, []);
  const cancelGesture = useCallback(() => {
    stopPreviewFrame();
    gesture.current = null;
    lastPoint.current = null;
    setPreview(null);
    setInkPage(null);
    setEditingId(null);
  }, [stopPreviewFrame]);

  useEffect(() => stopPreviewFrame, [stopPreviewFrame]);
  useLayoutEffect(() => {
    cancelGesture();
    setTextDraft(null);
  }, [cancelGesture, documentId, tool]);
  useEffect(() => {
    if (gesture.current && !visiblePages.includes(gesture.current.hit.pageIndex)) cancelGesture();
    setTextDraft((current) => current && !visiblePages.includes(current.pageIndex) ? null : current);
  }, [cancelGesture, visiblePages]);

  const pageRect = (shell: HTMLElement) => (controller ? shell : shell.querySelector('canvas') ?? shell).getBoundingClientRect();
  const eventPoint = (event: ReactPointerEvent<SVGSVGElement>, current?: Gesture, stickerPage?: number): Hit | null => {
    const svgRect = svgRef.current?.getBoundingClientRect();
    if (!svgRect || !viewportElement) return null;
    const contains = (shell: HTMLElement) => {
      const rect = shell.getBoundingClientRect();
      return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    };
    // Sticker handles can sit in the gutter or over a neighboring page.
    const shell = current?.hit.shell ?? Array.from(viewportElement.querySelectorAll<HTMLElement>(pageShellSelector))
      .find(node => stickerPage === undefined ? contains(node) : Number(node.dataset.pageIndex) === stickerPage);
    if (!shell?.isConnected || (current && tool !== 'sticker' && !contains(shell))) return null;
    const pageIndex = current?.hit.pageIndex ?? Number(shell.dataset.pageIndex);
    const projection = projections.get(pageIndex);
    if (!projection) return null;
    const toPage = (x: number, y: number) => layerPointToPagePoint(projection, { x: x - svgRect.left, y: y - svgRect.top });
    let point = toPage(event.clientX, event.clientY);
    const mode = current?.mode;
    if (current && mode?.type === 'edit' && mode.annotation.type === 'sticker' && mode.handle === 'move') {
      const { x, y, width, height } = mode.annotation.geometry;
      const rect = pageRect(shell);
      point = limitStickerMove({ x: x + width / 2, y: y + height / 2 }, current.hit.point, point,
        toPage(rect.left, rect.top), toPage(rect.right, rect.bottom));
    }
    return { pageIndex, shell, point };
  };

  const startGesture = (event: ReactPointerEvent<SVGSVGElement>, hit: Hit, mode: Gesture['mode']) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { hit, mode, pointerId: event.pointerId, points: [hit.point] };
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    const target = event.target as Element;
    if (tool === 'bookmark' || tool === 'select' || target.closest('textarea')) return;
    const handle = target.closest<SVGElement>('[data-annotation-id]');
    const annotation = byPage.ids.get(handle?.dataset.annotationId ?? '');
    const hit = eventPoint(event, undefined, tool === 'sticker' && annotation?.type === 'sticker' ? annotation.pageIndex : undefined);
    if (tool === 'text') svgRef.current?.querySelector('textarea')?.blur();
    if (annotation && canEditAnnotation(tool, annotation.type) && hit?.pageIndex === annotation.pageIndex) {
      if (tool === 'sticker') svgRef.current?.focus({ preventScroll: true });
      onSelect(annotation.id);
      startGesture(event, hit, { type: 'edit', annotation, handle: (handle?.dataset.resizeHandle as 'rotate' | 'nw' | 'ne' | 'sw' | 'se' | 'start' | 'end') ?? 'move' });
      return;
    }
    onSelect(null);
    if (tool === 'sticker') return;
    if (!hit) return;
    if (tool === 'text') {
      event.preventDefault();
      event.stopPropagation();
      setTextDraft({ id: null, pageIndex: hit.pageIndex, point: hit.point, width: 180, height: 72, fontSize: DEFAULT_TEXT_SIZE, text: '' });
      return;
    }
    startGesture(event, hit, { type: 'draw' });
    if (tool === 'pen') setInkPage(hit.pageIndex);
  };

  const appendInkPoint = useCallback((point: AnnotationPoint) => {
    const svg = svgRef.current;
    const ink = inkRef.current;
    if (!svg || !ink) return;
    const sample = svg.createSVGPoint();
    sample.x = point.x;
    sample.y = point.y;
    ink.points.appendItem(sample);
  }, []);
  const attachInk = useCallback((element: SVGPolylineElement | null) => {
    inkRef.current = element;
    if (element) {
      for (const point of gesture.current?.points ?? []) appendInkPoint(point);
    }
  }, [appendInkPoint]);

  const editAnnotation = (mode: Extract<Gesture['mode'], { type: 'edit' }>, start: AnnotationPoint, end: AnnotationPoint) => mode.annotation.type === 'sticker'
    ? transformSticker(mode.annotation, mode.handle, start, end)
    : mode.handle === 'move' || mode.handle === 'rotate'
    ? translateAnnotation(mode.annotation, { x: end.x - start.x, y: end.y - start.y })
    : resizeAnnotation(mode.annotation, mode.handle, end);

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const hit = eventPoint(event, current);
    if (!hit) return;
    if (current.mode.type === 'draw' && tool === 'pen') {
      const last = current.points.at(-1);
      if (last && Math.hypot(hit.point.x - last.x, hit.point.y - last.y) < 1.5) return;
      current.points.push(hit.point);
      appendInkPoint(hit.point);
      return;
    }
    lastPoint.current = hit.point;
    if (previewFrame.current === undefined) {
      previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = undefined;
        const endpoint = lastPoint.current;
        if (!endpoint) return;
        if (current.mode.type === 'edit') {
          setPreview(editAnnotation(current.mode, current.hit.point, endpoint));
          setEditingId(current.mode.annotation.id);
        } else {
          setPreview(annotationFromGesture({
            id: 'annotation-draft', documentId, pageIndex: hit.pageIndex, tool, start: current.hit.point, end: endpoint, points: [],
            style: { ...style, opacity: Math.max(style.opacity, 0.65) }, timestamp: '',
          }));
        }
      });
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const hit = eventPoint(event, current);
    if (current.mode.type === 'edit') {
      const updated = lastPoint.current && editAnnotation(current.mode, current.hit.point, hit?.point ?? lastPoint.current);
      if (updated) onCommit(annotations.map((item) => item.id === updated.id ? updated : item));
    } else if (hit) {
      current.points.push(hit.point);
      const completed = annotationFromGesture({
        id: crypto.randomUUID(), documentId, pageIndex: hit.pageIndex, tool, start: current.hit.point, end: hit.point, points: current.points, style,
      });
      if (completed) {
        onCommit([...annotations, completed]);
        if (completed.type !== 'ink') onSelect(completed.id);
      }
    }
    cancelGesture();
  };

  const deleteSelected = useCallback(() => {
    const selected = selectedId && byPage.ids.get(selectedId);
    if (!selected || !canEditAnnotation(tool, selected.type)) return;
    cancelGesture();
    onCommit(annotations.filter((annotation) => annotation.id !== selectedId));
    onSelect(null);
  }, [annotations, byPage.ids, cancelGesture, onCommit, onSelect, selectedId, tool]);

  useEffect(() => {
    const current = selectedId ? byPage.ids.get(selectedId) : null;
    if (tool === 'select' || tool === 'bookmark') return;
    const handleKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') { cancelGesture(); onSelect(null); if (tool === 'sticker') toolModel.activate('select'); }
      if ((event.key === 'Delete' || event.key === 'Backspace') && current && canEditAnnotation(tool, current.type)) {
        event.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [byPage.ids, cancelGesture, deleteSelected, onSelect, selectedId, tool, toolModel]);

  const editText = (target: Element | null) => {
    if (tool !== 'text' || target?.closest('[data-resize-handle]')) return;
    const id = target?.closest('[data-annotation-id]')?.getAttribute('data-annotation-id');
    const item = id && byPage.ids.get(id);
    if (!item || item.type !== 'text') return;
    const { geometry } = item;
    setTextDraft({ id: item.id, pageIndex: item.pageIndex, point: { x: geometry.x, y: geometry.y }, width: geometry.width, height: geometry.height, fontSize: geometry.fontSize, text: geometry.text });
  };

  const updateFormat = (item: Annotation, patch: Partial<AnnotationStyle>, fontSize?: number) => {
    if (!canEditAnnotation(tool, item.type)) return;
    const sizeChanged = item.type === 'text' && fontSize !== undefined && fontSize !== item.geometry.fontSize;
    if (!sizeChanged && (Object.keys(patch) as (keyof AnnotationStyle)[]).every(key => item.style[key] === patch[key])) return;
    const formatted = item.type === 'text' && fontSize !== undefined
      ? { ...item, geometry: { ...item.geometry, fontSize } } : item;
    const next = { ...formatted, style: { ...item.style, ...patch }, updatedAt: new Date().toISOString() };
    onCommit(annotations.map((entry) => entry.id === item.id ? next : entry));
  };
  const commitTextDraft = () => {
    if (!textDraft || tool !== 'text') return;
    const current = textDraft.id ? byPage.ids.get(textDraft.id) : null;
    if (textDraft.id && !current) { setTextDraft(null); return; }
    const completed = createTextAnnotation({
      id: textDraft.id ?? crypto.randomUUID(), documentId, pageIndex: textDraft.pageIndex, point: textDraft.point,
      width: textDraft.width, height: textDraft.height, fontSize: textDraft.fontSize, text: textDraft.text, style: current?.style, timestamp: current?.createdAt,
    });
    if (completed) {
      const next = current ? { ...completed, updatedAt: new Date().toISOString() } : completed;
      onCommit(current ? annotations.map((annotation) => annotation.id === current.id ? next : annotation) : [...annotations, next]);
      onSelect(next.id);
    }
    setTextDraft(null);
  };

  const candidate = selectedId ? (editingId === selectedId ? preview : byPage.ids.get(selectedId)) : null;
  const selected = candidate && canEditAnnotation(tool, candidate.type) && !textDraft ? candidate : null;
  const selectedProjection = selected && projections.get(selected.pageIndex);
  const previewProjection = preview && projections.get(preview.pageIndex);
  const inkProjection = inkPage !== null ? projections.get(inkPage) : null;
  const textProjection = tool === 'text' && textDraft && projections.get(textDraft.pageIndex);
  const cursor = tool === 'text' ? 'text' : tool === 'bookmark' || tool === 'select' ? 'default' : 'crosshair';
  const toolHint = TOOL_HINTS[tool] ? ui(TOOL_HINTS[tool]) : null;
  return <>
    {tool === 'sticker' && <StickerPicker key={documentId} bookKey={documentId}
      onClose={() => { onSelect(null); toolModel.closeStickerPicker(); }} onPick={item => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || !viewportElement) return null;
      const pages = Array.from(viewportElement.querySelectorAll<HTMLElement>(pageShellSelector)).flatMap(shell => {
        const projection = projections.get(Number(shell.dataset.pageIndex));
        return projection ? [{ projection, rect: pageRect(shell) }] : [];
      });
      const placed = placeSticker(documentId, 'sticker-' + createBrowserUuid(), item, rect, pages);
      if (!placed) return null;
      onCommit([...annotations, placed.annotation]);
      onSelect(placed.annotation.id);
      svgRef.current?.focus({ preventScroll: true });
      return placed.bounds;
    }} />}
    <svg ref={svgRef} tabIndex={tool === 'sticker' ? -1 : undefined} data-testid="annotation-layer" data-active-tool={tool} aria-label="PDF annotations"
      onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp}
      onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}
      onDoubleClick={(event) => editText(document.elementFromPoint(event.clientX, event.clientY))}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'hidden', pointerEvents: tool === 'bookmark' || tool === 'select' ? 'none' : 'auto', touchAction: 'none', cursor, zIndex: 4 }}>
      <defs><marker id="annotation-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L8,4 L0,8 z" fill="context-stroke" /></marker></defs>
      {visiblePages.map((pageIndex) => {
        const projection = projections.get(pageIndex);
        const entries = byPage.pages.get(pageIndex) ?? NO_ANNOTATIONS;
        if (!projection || entries === NO_ANNOTATIONS) return null;
        return <g key={pageIndex} transform={annotationPageTransform(projection)}>
          <PageAnnotations pageIndex={pageIndex} scaleX={projection.scaleX} scaleY={projection.scaleY} annotations={entries}
            editingId={textProjection && textDraft?.pageIndex === pageIndex ? textDraft.id : selected?.pageIndex === pageIndex ? editingId : null} tool={tool} />
        </g>;
      })}
      {preview && previewProjection && <g transform={annotationPageTransform(previewProjection)}>
        <AnnotationShape annotation={preview} projection={localProjection(previewProjection)} tool={tool} />
      </g>}
      {inkProjection && <g transform={annotationPageTransform(inkProjection)}>
        <polyline ref={attachInk} transform={'scale(' + inkProjection.scaleX + ' ' + inkProjection.scaleY + ')'} fill="none"
          stroke={style.color} strokeWidth={style.strokeWidth} opacity={Math.max(style.opacity, 0.65)}
          vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
      </g>}
      {selected && selectedProjection && <g transform={annotationPageTransform(selectedProjection)}>
        <AnnotationSelection annotation={selected} projection={localProjection(selectedProjection)} />
      </g>}
      {textDraft && textProjection && <g transform={annotationPageTransform(textProjection)}>
        <AnnotationTextEditor draft={textDraft} projection={localProjection(textProjection)} style={textDraft.id ? byPage.ids.get(textDraft.id)?.style : undefined} onChange={setTextDraft} onCommit={commitTextDraft} onCancel={() => setTextDraft(null)} />
      </g>}
    </svg>
    {selected && selectedProjection && !editingId && <AnnotationToolbar key={selected.id}
      annotation={selected} projection={selectedProjection} viewportHeight={svgRef.current?.clientHeight ?? 0}
      onFormat={(patch, fontSize) => updateFormat(selected, patch, fontSize)} onDelete={deleteSelected} />}
    {toolHint ? <div data-testid="annotation-tool-hint" role="status" style={{ position: 'absolute', top: 12, right: 12, zIndex: 5, pointerEvents: 'none', padding: '7px 10px', borderRadius: 6, color: '#fff', background: 'rgba(24, 24, 24, 0.9)', boxShadow: '0 2px 8px rgba(0, 0, 0, 0.28)', fontSize: 12, fontWeight: 600 }}>{toolHint}</div> : null}
  </>;
}
