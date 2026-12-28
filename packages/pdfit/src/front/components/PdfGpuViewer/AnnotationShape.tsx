import { canEditAnnotation } from '../../viewer/toolModel.js';
import { stickerRotation } from '../../annotation/sticker.js';
import { stickerUrl } from '../../api/stickers.js';
import { alpha } from '@mui/material/styles';
import type { Annotation, AnnotationTool } from '../../../common/protocol/annotations/index.js';
import type { AnnotationPageProjection } from '../../annotation/coordinates.js';
import { pagePointToLayerPoint, pageRectToLayerRect } from '../../annotation/coordinates.js';

type Props = {
  annotation: Annotation;
  projection: AnnotationPageProjection;
  tool: AnnotationTool;
};

/** Renders one persisted annotation in projected viewer coordinates. */
export function AnnotationShape({ annotation, projection, tool }: Props) {
  const editable = canEditAnnotation(tool, annotation.type);
  const common = {
    'data-annotation-id': annotation.id,
    stroke: annotation.style.color,
    strokeWidth: annotation.style.strokeWidth,
    opacity: annotation.style.opacity,
    vectorEffect: 'non-scaling-stroke' as const,
    style: { pointerEvents: editable ? 'all' as const : 'none' as const, cursor: editable ? 'move' : undefined },
  };
  const hitStroke = {
    'data-annotation-id': annotation.id, fill: 'none', stroke: 'transparent', strokeWidth: Math.max(10, annotation.style.strokeWidth),
    vectorEffect: 'non-scaling-stroke', style: { pointerEvents: 'stroke' as const, cursor: 'move' },
  };
  if (annotation.type === 'rectangle' || annotation.type === 'highlight' || annotation.type === 'circle') {
    const rect = pageRectToLayerRect(projection, annotation.geometry);
    const paint = annotation.type === 'highlight' || annotation.style.fillOpacity === undefined ? common :
      { ...common, opacity: 1, strokeOpacity: annotation.style.opacity, fillOpacity: annotation.style.fillOpacity };
    if (annotation.type === 'circle') return <ellipse data-testid="annotation-circle" cx={rect.x + rect.width / 2} cy={rect.y + rect.height / 2} rx={rect.width / 2} ry={rect.height / 2} fill={annotation.style.fillColor ?? 'none'} {...paint} />;
    return <rect data-testid={`annotation-${annotation.type}`} x={rect.x} y={rect.y} width={rect.width} height={rect.height} fill={annotation.type === 'highlight' ? annotation.style.color : annotation.style.fillColor ?? 'none'} {...paint} />;
  }
  if (annotation.type === 'line' || annotation.type === 'arrow') {
    const start = pagePointToLayerPoint(projection, annotation.geometry.start);
    const end = pagePointToLayerPoint(projection, annotation.geometry.end);
    const path = { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
    return <>
      <line data-testid={`annotation-${annotation.type}`} {...path} fill="none" markerEnd={annotation.type === 'arrow' ? 'url(#annotation-arrow)' : undefined} {...common} />
      {editable && <line {...path} {...hitStroke} />}
    </>;
  }
  if (annotation.type === 'sticker') {
    const rect = pageRectToLayerRect(projection, annotation.geometry);
    return <image {...common} {...rect} data-testid="annotation-sticker" href={stickerUrl(annotation.geometry.stickerId)}
      transform={stickerRotation(annotation.geometry.angle, rect)} />;
  }
  if (annotation.type === 'text') {
    const rect = pageRectToLayerRect(projection, annotation.geometry);
    const { color, opacity, fillColor, fillOpacity } = annotation.style;
    // Older text records may have a shape fill color that was never rendered. See docs/annotation-persistence.md#storage.
    return <foreignObject data-testid="annotation-text" data-annotation-id={annotation.id} x={rect.x} y={rect.y} width={Math.max(rect.width, 1)} height={Math.max(rect.height, 1)} style={{ pointerEvents: editable ? 'all' : 'none', cursor: editable ? 'move' : undefined }}>
      <div style={{ width: '100%', height: '100%', color: alpha(color, opacity), backgroundColor: fillColor && fillOpacity !== undefined ? alpha(fillColor, fillOpacity) : undefined, fontSize: `${annotation.geometry.fontSize * projection.scaleY}px`, lineHeight: 1.25, whiteSpace: 'pre-wrap', overflow: 'hidden', overflowWrap: 'anywhere' }}>{annotation.geometry.text}</div>
    </foreignObject>;
  }
  if (annotation.type === 'ink') {
    const points = annotation.geometry.points.map((point) => pagePointToLayerPoint(projection, point));
    const path = points.map((point) => `${point.x},${point.y}`).join(' ');
    return <>
      <polyline data-testid="annotation-ink" points={path} fill="none" strokeLinecap="round" strokeLinejoin="round"
        {...common} style={{ pointerEvents: 'none' }} />
      {editable && <polyline points={path} {...hitStroke} />}
    </>;
  }
  return null;
}
