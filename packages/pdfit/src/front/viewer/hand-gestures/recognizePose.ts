import { isHandGesture, type HandGesture } from '../../model/media-inputs/handGestures.js';
import { FINGERS, type Finger } from '../../model/media-inputs/gestureRules.js';

export type Point = { x: number; y: number; z: number };
type GestureCategory = { categoryName: string; score: number };
export type Pose = HandGesture | 'neutral' | 'uncertain';
type FingerState = 'open' | 'closed' | 'uncertain';
type FingerStates = Record<Finger, FingerState>;

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function dot(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vector(from: Point, to: Point): Point {
  return { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
}

function fingerPose(points: readonly Point[], base: number, palmLength: number): FingerState {
  const wrist = points[0];
  const knuckle = points[base];
  const middle = points[base + 1];
  const lastJoint = points[base + 2];
  const tip = points[base + 3];
  const length = distance(knuckle, middle) + distance(middle, lastJoint) + distance(lastJoint, tip);
  const span = distance(knuckle, tip);
  const wristToKnuckle = distance(wrist, knuckle);
  if (!(length > palmLength * 0.12) || !(wristToKnuckle > palmLength * 0.25)) return 'uncertain';
  const reach = (distance(wrist, tip) - wristToKnuckle) / palmLength;
  const alignment = dot(vector(wrist, knuckle), vector(knuckle, tip)) / (wristToKnuckle * span);
  // A finger folded at the base may still have a straight chain of joints.
  if (reach <= 0.12 || alignment < -0.1 || span / length < 0.72) return 'closed';
  if (reach > 0.38 && alignment > 0.25 && span / length > 0.78) return 'open';
  return 'uncertain';
}

function thumbPose(points: readonly Point[], palmLength: number): FingerState {
  const [, , base, joint, tip, index] = points;
  const across = vector(points[17], index);
  const widthSquared = dot(across, across);
  const jointLength = distance(base, joint) * distance(joint, tip);
  if (!(widthSquared > palmLength ** 2 * 0.025) || !(jointLength > palmLength ** 2 * 0.008)) return 'uncertain';
  // The thumb may stay straight when it is tucked across the palm.
  const spread = dot(vector(index, tip), across) / widthSquared;
  const straightness = dot(vector(base, joint), vector(joint, tip)) / jointLength;
  if (spread < -0.04 || straightness < 0.25) return 'closed';
  if (spread > 0.12 && straightness > 0.5) return 'open';
  return 'uncertain';
}

export function recognizePose(
  points: readonly Point[] | undefined, category?: GestureCategory, fingers = points && recognizeFingers(points),
): Pose {
  if (points?.length !== 21) return 'uncertain';
  const name = category?.categoryName;
  const builtIn = category && category.score >= 0.65 && isHandGesture(name) ? name : undefined;
  if (builtIn && builtIn !== 'Pointing_Up' && builtIn !== 'Victory') return builtIn;
  if (!fingers) return 'uncertain';
  const { thumb, index, middle, ring, pinky } = fingers;

  if (index === 'closed' || thumb === 'open' || ring === 'open' || pinky === 'open') return 'neutral';
  if (index === 'uncertain' || [thumb, middle, ring, pinky].includes('uncertain')) return builtIn ?? 'uncertain';
  return middle === 'open' ? 'Victory' : 'Pointing_Up';
}

function fingerStates(points: readonly Point[]): FingerStates | undefined {
  if (points.length !== 21) return;
  const palmLength = distance(points[0], points[9]);
  if (!(palmLength > 0)) return;
  return {
    thumb: thumbPose(points, palmLength),
    index: fingerPose(points, 5, palmLength),
    middle: fingerPose(points, 9, palmLength),
    ring: fingerPose(points, 13, palmLength),
    pinky: fingerPose(points, 17, palmLength),
  };
}

export function recognizeFingers(
  points: readonly Point[], imagePoints?: readonly Point[], aspect = 1,
): FingerStates | undefined {
  const camera = imagePoints && fingerStates(imagePoints.map(({ x, y, z }) => ({ x: x * aspect, y, z: z * aspect })));
  if (!camera) return fingerStates(points);
  // Projected landmarks preserve clear finger positions when the world estimate bends them.
  if (FINGERS.some((finger) => camera[finger] === 'uncertain')) {
    const world = fingerStates(points);
    if (world) {
      for (const finger of FINGERS) {
        if (camera[finger] === 'uncertain') camera[finger] = world[finger];
      }
    }
  }
  return camera;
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
