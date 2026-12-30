export type AnnotationType = 'highlight' | 'sticker' | 'text' | 'ink' | 'rectangle' | 'circle' | 'line' | 'arrow';
export type AnnotationTool = 'bookmark' | 'select' | 'highlight' | 'sticker' | 'text' | 'pen' | 'rectangle' | 'circle' | 'line' | 'arrow';

export type AnnotationPoint = {
  x: number;
  y: number;
};

export type AnnotationRect = AnnotationPoint & {
  width: number;
  height: number;
};

export type AnnotationStyle = {
  color: string;
  opacity: number;
  strokeWidth: number;
  fillColor: string | null;
  fillOpacity?: number;
};

type AnnotationBase<TType extends AnnotationType, TGeometry> = {
  id: string;
  documentId: string;
  pageIndex: number;
  type: TType;
  geometry: TGeometry;
  style: AnnotationStyle;
  createdAt: string;
  updatedAt: string;
};

export type RectangleAnnotation = AnnotationBase<'rectangle', AnnotationRect>;
export type CircleAnnotation = AnnotationBase<'circle', AnnotationRect>;
export type HighlightAnnotation = AnnotationBase<'highlight', AnnotationRect>;
export type LineAnnotation = AnnotationBase<'line', { start: AnnotationPoint; end: AnnotationPoint }>;
export type ArrowAnnotation = AnnotationBase<'arrow', { start: AnnotationPoint; end: AnnotationPoint }>;
export type InkAnnotation = AnnotationBase<'ink', { points: AnnotationPoint[] }>;
export type StickerAnnotation = AnnotationBase<'sticker', AnnotationRect & { stickerId: string; angle: number }>;
/** Margin notes use an outward offset in CSS pixels and a fraction of page height for x/y. */
export type NotePlacement = {
  side: 'left' | 'right';
  title: string;
  order: number;
  slot: number;
  column: number;
  initialY: number;
};
export type TextAnnotation = AnnotationBase<'text', AnnotationRect & { text: string; fontSize: number; margin?: NotePlacement }>;
export type MarginNote = TextAnnotation & { geometry: { margin: NotePlacement } };

/** Persisted, page-coordinate annotation record shared by the browser and server. */
export type Annotation =
  | RectangleAnnotation
  | CircleAnnotation
  | HighlightAnnotation
  | LineAnnotation
  | ArrowAnnotation
  | InkAnnotation
  | StickerAnnotation
  | TextAnnotation;

export type CreateAnnotationRequest = Omit<Annotation, 'createdAt' | 'updatedAt'> & {
  operationId?: string;
};

export type UpdateAnnotationRequest = Pick<Annotation, 'geometry' | 'style'> & {
  text?: string;
  fontSize?: number;
};
