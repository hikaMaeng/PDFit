import { HAND_GESTURES } from './handGestures.js';

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type Finger = typeof FINGERS[number];
export const TARGET_ACTIONS = {
  leftFingers: ['extend', 'fold'],
  rightFingers: ['extend', 'fold'],
  leftHand: ['showPalm', 'showBack'],
  rightHand: ['showPalm', 'showBack'],
  head: ['nod', 'shake', 'tiltLeft', 'tiltRight'],
  mouth: ['mouthOpen', 'mouthClosed', 'smile', 'pucker'],
  leftEye: ['blink', 'lookLeft', 'lookRight', 'lookUp', 'lookDown'],
  rightEye: ['blink', 'lookLeft', 'lookRight', 'lookUp', 'lookDown'],
  handPose: HAND_GESTURES,
} as const;
export type GestureTarget = keyof typeof TARGET_ACTIONS;
export type GestureAction = typeof TARGET_ACTIONS[GestureTarget][number];
export const GESTURE_TARGETS = Object.keys(TARGET_ACTIONS) as GestureTarget[];
export type GestureCondition = { target: GestureTarget; action: GestureAction; finger?: Finger };

export function isFingerTarget(target: GestureTarget): boolean {
  return target === 'leftFingers' || target === 'rightFingers';
}

export function newCondition(target: GestureTarget): GestureCondition {
  return {
    target,
    action: TARGET_ACTIONS[target][0],
    ...(isFingerTarget(target) && { finger: 'index' }),
  };
}

export function parseCondition(value: unknown): GestureCondition | undefined {
  if (!value || typeof value !== 'object') return;
  const { target, action, finger } = value as GestureCondition;
  if (!GESTURE_TARGETS.includes(target) || !TARGET_ACTIONS[target].some((item) => item === action)) return;
  if (isFingerTarget(target)) {
    if (!finger || !FINGERS.includes(finger)) return;
    return { target, action, finger };
  }
  return { target, action };
}

export function conditionKey(condition: GestureCondition): string {
  return [condition.target, condition.finger, condition.action].join('.');
}
