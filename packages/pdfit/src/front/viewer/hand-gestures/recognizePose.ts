import { isHandGesture, type HandGesture } from '../../model/media-inputs/handGestures.js';

export type Point = { x: number; y: number; z: number };
type GestureCategory = { categoryName: string; score: number };
export type Pose = HandGesture | 'neutral' | 'uncertain';

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function straightness(a: Point, b: Point, c: Point): number {
  const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) + (b.z - a.z) * (c.z - b.z);
  return dot / (distance(a, b) * distance(b, c));
}

function fingerPose(points: readonly Point[], base: number, palmLength: number) {
  const [knuckle, middle, lastJoint, tip] = points.slice(base, base + 4);
  const bend = Math.min(straightness(knuckle, middle, lastJoint), straightness(middle, lastJoint, tip));
  const reach = (distance(points[0], tip) - distance(points[0], middle)) / palmLength;
  if (bend > 0.7 && reach > 0.12) return 'open';
  if (bend < 0.35 || reach < 0.02) return 'closed';
  return 'uncertain';
}

export function recognizePose(points: readonly Point[] | undefined, category?: GestureCategory): Pose {
  if (points?.length !== 21) return 'uncertain';
  const name = category?.categoryName;
  const builtIn = category && category.score >= 0.65 && isHandGesture(name) ? name : undefined;
  if (builtIn && builtIn !== 'Pointing_Up' && builtIn !== 'Victory') return builtIn;
  const fingers = recognizeFingers(points);
  if (!fingers) return 'uncertain';
  const { thumb, index, middle, ring, pinky } = fingers;

  if (index === 'closed' || thumb === 'open' || ring === 'open' || pinky === 'open') return 'neutral';
  if (index === 'uncertain' || [thumb, middle, ring, pinky].includes('uncertain')) return builtIn ?? 'uncertain';
  return middle === 'open' ? 'Victory' : 'Pointing_Up';
}

export function recognizeFingers(points: readonly Point[]) {
  if (points.length !== 21) return;
  const palmLength = distance(points[0], points[9]);
  if (!(palmLength > 0)) return;
  const [index, middle, ring, pinky] = [5, 9, 13, 17].map((base) => fingerPose(points, base, palmLength));
  const thumbReach = distance(points[4], points[5]) / palmLength;
  const thumbBend = straightness(points[2], points[3], points[4]);
  const thumb = thumbReach > 0.73 && thumbBend > 0.7 ? 'open'
    : thumbReach < 0.66 || thumbBend < 0.35 ? 'closed' : 'uncertain';
  return { thumb, index, middle, ring, pinky } as const;
}

export function recognizeHandSurface(points: readonly Point[], side: 'left' | 'right', aspect: number) {
  if (points.length !== 21) return;
  const wrist = points[0];
  const ix = (points[5].x - wrist.x) * aspect;
  const iy = points[5].y - wrist.y;
  const px = (points[17].x - wrist.x) * aspect;
  const py = points[17].y - wrist.y;
  const palmSize = Math.hypot((points[9].x - wrist.x) * aspect, points[9].y - wrist.y);
  // Projected area approaches zero when the camera sees the edge of the hand.
  const area = (ix * py - iy * px) / (palmSize * palmSize);
  if (!Number.isFinite(area) || Math.abs(area) < 0.25) return;
  return (side === 'left' ? area : -area) > 0 ? 'showPalm' : 'showBack';
}
