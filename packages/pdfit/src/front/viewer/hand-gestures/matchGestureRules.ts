import { DEFAULT_GESTURE_INTERVAL_MS, type GestureCommand, type GestureRule } from '../../model/media-inputs/gestureBindings.js';
import { conditionKey, type GestureCondition } from '../../model/media-inputs/gestureRules.js';
import type { Pose, recognizeFingers } from './recognizePose.js';

export type HandSignals = {
  side?: 'left' | 'right';
  pose: Pose;
  fingers?: ReturnType<typeof recognizeFingers>;
  surface?: 'showPalm' | 'showBack';
};
export type GestureFrame = {
  hands: HandSignals[];
  face?: {
    head: { nod?: boolean; shake?: boolean; tiltLeft?: boolean; tiltRight?: boolean };
    mouth: { mouthOpen?: boolean; mouthClosed?: boolean; smile?: boolean; pucker?: boolean };
    leftEye: EyeSignals;
    rightEye: EyeSignals;
  };
};
export type EyeSignals = { blink?: boolean; lookLeft?: boolean; lookRight?: boolean; lookUp?: boolean; lookDown?: boolean };
type Match = boolean | undefined;
type ViewerCommand = Exclude<GestureCommand, 'none'>;
type FrameMatches = { recognized: string[]; commands: ViewerCommand[] };
const MAX_FRAME_GAP_MS = 700;
type RuleState = {
  rule: GestureRule;
  groups: { left: GestureCondition[]; right: GestureCondition[]; other: GestureCondition[] };
  specificity: number;
  candidate?: Match;
  since: number;
  held: boolean;
  repeating: boolean;
  repeatAt: number;
};

export function recognitionPlan(rules: readonly GestureRule[]) {
  const targets = new Set(rules.flatMap(({ conditions }) => conditions.map(({ target }) => target)));
  const sidedHands = targets.has('leftHand') || targets.has('rightHand') ||
    targets.has('leftFingers') || targets.has('rightFingers');
  const multiplePoses = rules.some(({ conditions }) =>
    new Set(conditions.filter(({ target }) => target === 'handPose').map(({ action }) => action)).size > 1);
  return {
    hands: sidedHands || multiplePoses ? 2 : targets.has('handPose') ? 1 : 0,
    face: targets.has('head') || targets.has('mouth') || targets.has('leftEye') || targets.has('rightEye'),
  };
}

function sideOf(target: GestureCondition['target']): HandSignals['side'] {
  if (target === 'leftHand' || target === 'leftFingers') return 'left';
  if (target === 'rightHand' || target === 'rightFingers') return 'right';
}

function conditionMatches({ target, action, finger }: GestureCondition, frame: GestureFrame, hand?: HandSignals): Match {
  if (target === 'handPose') {
    if (frame.hands.some(({ pose }) => pose === action)) return true;
    if (!frame.hands.length || frame.hands.some(({ pose }) => pose === 'uncertain')) return;
    return false;
  }
  if (target === 'head' || target === 'mouth' || target === 'leftEye' || target === 'rightEye') {
    const signals: Partial<Record<string, boolean>> | undefined = frame.face?.[target];
    return signals?.[action];
  }
  if (finger) {
    const state = hand?.fingers?.[finger];
    if (!state || state === 'uncertain') return;
    return state === (action === 'extend' ? 'open' : 'closed');
  }
  return hand?.surface && hand.surface === action;
}

function allMatch(conditions: Match[]): Match {
  return conditions.includes(false) ? false : conditions.includes(undefined) ? undefined : true;
}

function handMatches(conditions: GestureCondition[], side: HandSignals['side'], frame: GestureFrame): Match {
  if (!conditions.length) return true;
  const matches = frame.hands.filter((hand) => hand.side === side)
    .map((hand) => allMatch(conditions.map((condition) => conditionMatches(condition, frame, hand))));
  if (matches.includes(true)) return true;
  if (matches.length && !matches.includes(undefined)) return false;
}

export class GestureRuleMatcher {
  private readonly rules: RuleState[];
  private lastFrame = 0;

  constructor(rules: readonly GestureRule[]) {
    this.rules = rules.map((rule) => {
      const groups: RuleState['groups'] = { left: [], right: [], other: [] };
      for (const condition of rule.conditions) groups[sideOf(condition.target) ?? 'other'].push(condition);
      return {
        rule, groups, specificity: new Set(rule.conditions.map(conditionKey)).size,
        since: 0, held: false, repeating: false, repeatAt: -Infinity,
      };
    }).sort((a, b) => b.specificity - a.specificity);
  }

  accept(frame: GestureFrame, timestamp: number): FrameMatches {
    const gap = timestamp - this.lastFrame;
    this.lastFrame = timestamp;
    let matchedAhead = false;
    const recognized: string[] = [];
    const commands: ViewerCommand[] = [];
    for (const entry of this.rules) {
      const { rule, groups } = entry;
      const rawMatch = allMatch([
        allMatch(groups.other.map((condition) => conditionMatches(condition, frame))),
        handMatches(groups.left, 'left', frame),
        handMatches(groups.right, 'right', frame),
      ]);
      // Overlap pauses an existing hold and leaves a gesture that has never run eligible later.
      const match = rawMatch === true && matchedAhead && !rule.mix ? undefined : rawMatch;
      matchedAhead ||= rawMatch === true;
      entry.repeating = false;
      if (match !== entry.candidate || gap > MAX_FRAME_GAP_MS) {
        entry.candidate = match;
        entry.since = timestamp;
        continue;
      }
      if (timestamp - entry.since < 55) continue;
      if (match === false) {
        entry.held = false;
        entry.repeatAt = -Infinity;
      }
      // Missing or ambiguous input clears the preview without rearming one-shot commands.
      if (match !== true) continue;
      recognized.push(rule.id);
      if (rule.command !== 'none') {
        if (rule.trigger === 'repeat') {
          entry.repeating = true;
          const command = this.takeRepeat(entry, timestamp);
          if (command) commands.push(command);
        } else if (!entry.held) {
          commands.push(rule.command);
        }
      }
      entry.held = true;
    }
    return { recognized, commands };
  }

  nextRepeatAt(): number {
    let next = Infinity;
    for (const entry of this.rules) {
      if (entry.repeating) next = Math.min(next, entry.repeatAt);
    }
    return next < this.lastFrame + MAX_FRAME_GAP_MS ? next : Infinity;
  }

  repeat(timestamp: number): ViewerCommand[] {
    if (timestamp - this.lastFrame >= MAX_FRAME_GAP_MS) {
      for (const entry of this.rules) entry.repeating = false;
      return [];
    }
    return this.rules.flatMap((entry) => {
      const command = this.takeRepeat(entry, timestamp);
      return command ? [command] : [];
    });
  }

  private takeRepeat(entry: RuleState, timestamp: number): ViewerCommand | undefined {
    const { rule } = entry;
    if (!entry.repeating || timestamp < entry.repeatAt || rule.command === 'none') return;
    entry.repeatAt = timestamp + (rule.intervalMs ?? DEFAULT_GESTURE_INTERVAL_MS);
    return rule.command;
  }
}
