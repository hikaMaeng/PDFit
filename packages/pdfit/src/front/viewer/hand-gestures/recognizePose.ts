import { isHandGesture, type HandGesture } from '../../model/media-inputs/handGestures.js';

type Point = { x: number; y: number; z: number };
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
  const palmLength = distance(points[0], points[9]);
  if (!(palmLength > 0)) return 'uncertain';

  const [index, middle, ring, pinky] = [5, 9, 13, 17].map((base) => fingerPose(points, base, palmLength));
  const thumbReach = distance(points[4], points[5]) / palmLength;
  const thumbBend = straightness(points[2], points[3], points[4]);
  const thumb = thumbReach > 0.73 && thumbBend > 0.7 ? 'open'
    : thumbReach < 0.66 || thumbBend < 0.35 ? 'closed' : 'uncertain';

  if (index === 'closed' || thumb === 'open' || ring === 'open' || pinky === 'open') return 'neutral';
  if (index === 'uncertain' || [thumb, middle, ring, pinky].includes('uncertain')) return builtIn ?? 'uncertain';
  return middle === 'open' ? 'Victory' : 'Pointing_Up';
}

export class GestureLatch {
  private committed: Exclude<Pose, 'uncertain'> = 'neutral';
  private candidate: Pose = 'uncertain';
  private since = 0;
  private lastFrame = 0;

  accept(pose: Pose, timestampMs: number): HandGesture | undefined {
    const gap = timestampMs - this.lastFrame;
    this.lastFrame = timestampMs;
    if (pose !== this.candidate || gap > 350) {
      this.candidate = pose;
      this.since = timestampMs;
      return;
    }
    // Ambiguous frames and a hand leaving the frame cannot release a held pose.
    if (pose === 'uncertain' || pose === this.committed || timestampMs - this.since < 55) return;
    this.committed = pose;
    if (pose !== 'neutral') return pose;
  }
}
