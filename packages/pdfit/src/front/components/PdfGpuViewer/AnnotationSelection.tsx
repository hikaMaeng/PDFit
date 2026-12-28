import type { Annotation } from '../../../common/protocol/annotations/index.js';
import type { AnnotationPageProjection } from '../../annotation/coordinates.js';
import { pagePointToLayerPoint, pageRectToLayerRect } from '../../annotation/coordinates.js';
import { stickerRotation } from '../../annotation/sticker.js';
import { annotationBounds } from '../../annotation/model.js';

type Props = { annotation: Annotation; projection: AnnotationPageProjection };

/** Lines use their actual endpoints, even when the line is horizontal or vertical. */
export function AnnotationSelection({ annotation, projection }: Props) {
  const rect = pageRectToLayerRect(projection, annotationBounds(annotation));
  if (annotation.type === 'line' || annotation.type === 'arrow') {
    return <g data-testid="annotation-selection">
      {(['start', 'end'] as const).map((key) => {
        const point = pagePointToLayerPoint(projection, annotation.geometry[key]);
        return <circle key={key} data-testid={`annotation-resize-${key}`} data-annotation-id={annotation.id}
          data-resize-handle={key} cx={point.x} cy={point.y} r={6} fill="#fff" stroke="#2563eb"
          style={{ pointerEvents: 'all', cursor: 'crosshair' }} />;
      })}
    </g>;
  }
  const handles = [
    { key: 'nw', x: rect.x, y: rect.y },
    { key: 'ne', x: rect.x + rect.width, y: rect.y },
    { key: 'sw', x: rect.x, y: rect.y + rect.height },
    { key: 'se', x: rect.x + rect.width, y: rect.y + rect.height },
  ] as const;
  const sticker = annotation.type === 'sticker';
  const centerX = rect.x + rect.width / 2;
  return <g data-testid="annotation-selection" transform={sticker ? stickerRotation(annotation.geometry.angle, rect) : undefined}>
    {sticker && <>
      <line x1={centerX} x2={centerX} y1={rect.y} y2={rect.y - 24} stroke="#2563eb" pointerEvents="none" />
      <circle data-testid="annotation-rotate" data-resize-handle="rotate" data-annotation-id={annotation.id}
        cx={centerX} cy={rect.y - 24} r={8} fill="#2563eb" stroke="white" strokeWidth={2}
        style={{ pointerEvents: 'all', cursor: 'grab' }} />
    </>}
    <rect x={rect.x} y={rect.y} width={Math.max(rect.width, 1)} height={Math.max(rect.height, 1)} fill="none" stroke="#3b82f6" strokeDasharray="5 3" pointerEvents="none" vectorEffect="non-scaling-stroke" />
    {handles.map((handle) => <rect key={handle.key} data-testid={`annotation-resize-${handle.key}`} data-annotation-id={annotation.id} data-resize-handle={handle.key} x={handle.x - 5} y={handle.y - 5} width="10" height="10" fill="#fff" stroke="#2563eb" style={{ pointerEvents: 'all', cursor: `${handle.key}-resize` }} />)}
  </g>;
}
