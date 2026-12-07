import type { EyeSignals, GestureFrame } from './matchGestureRules.js';
import type { Point } from './recognizePose.js';

type FaceSignals = NonNullable<GestureFrame['face']>;
type Category = { categoryName: string; score: number };

class Motion {
  private center?: number;
  private first = 0;
  private opposite = false;
  private since = 0;
  private until = -1;

  constructor(private readonly threshold: number, private readonly bothDirections: boolean) {}

  reset(): void {
    this.center = undefined;
    this.first = 0;
    this.until = -1;
  }

  update(value: number, now: number): boolean {
    this.center ??= value;
    const delta = value - this.center;
    const direction = Math.sign(delta);
    if (this.first && now - this.since > 1100) {
      this.first = 0;
      this.center = value;
      return false;
    }
    if (!this.first && Math.abs(delta) >= this.threshold) {
      this.first = direction;
      this.opposite = false;
      this.since = now;
    } else if (this.first) {
      if (Math.abs(delta) >= this.threshold && direction !== this.first) this.opposite = true;
      if (Math.abs(delta) < this.threshold * 0.4 && (!this.bothDirections || this.opposite)) {
        if (now - this.since >= 75) this.until = now + 220;
        this.first = 0;
      }
    } else {
      this.center += delta * 0.035;
    }
    return now <= this.until;
  }
}

class Blink {
  private closedAt?: number;
  private until = -1;

  reset(): void {
    this.closedAt = undefined;
    this.until = -1;
  }

  update(score: number, now: number): boolean {
    if (score >= 0.58) this.closedAt ??= now;
    if (score <= 0.28 && this.closedAt !== undefined) {
      if (now - this.closedAt <= 500) this.until = now + 220;
      this.closedAt = undefined;
    }
    return now <= this.until;
  }
}

function faceAngles(points: Point[], aspect: number) {
  const right = points[33];
  const left = points[263];
  const nose = points[1];
  const chin = points[152];
  const dx = (left.x - right.x) * aspect;
  const dy = left.y - right.y;
  const width = Math.hypot(dx, dy);
  if (width < 0.025) return;
  const along = (point: Point) => ((point.x - right.x) * aspect * dx + (point.y - right.y) * dy) / width;
  const below = (point: Point) => ((point.y - right.y) * dx - (point.x - right.x) * aspect * dy) / width;
  const height = below(chin);
  if (height < 0.025) return;
  return { tilt: Math.atan2(dy, dx), yaw: along(nose) / width - 0.5, pitch: below(nose) / height };
}

export class FaceSignalsTracker {
  private readonly nod = new Motion(0.09, false);
  private readonly shake = new Motion(0.14, true);
  private readonly leftBlink = new Blink();
  private readonly rightBlink = new Blink();
  private lastSeen = -Infinity;

  read(points: Point[] | undefined, categories: Category[] | undefined, aspect: number, now: number): FaceSignals | undefined {
    if (now - this.lastSeen > 700) {
      this.nod.reset();
      this.shake.reset();
      this.leftBlink.reset();
      this.rightBlink.reset();
    }
    if (!points || points.length < 468 || !categories?.length) return;
    this.lastSeen = now;
    const scores = new Map(categories.map(({ categoryName, score }) => [categoryName, score]));
    const score = (name: string) => scores.get(name) ?? 0;
    const jaw = score('jawOpen');
    const angles = faceAngles(points, aspect);
    const readEye = (side: 'Left' | 'Right', tracker: Blink): EyeSignals => {
      const closed = score(`eyeBlink${side}`);
      const blink = tracker.update(closed, now);
      if (closed > 0.28) return { blink };
      const inward = score(`eyeLookIn${side}`);
      const outward = score(`eyeLookOut${side}`);
      const up = score(`eyeLookUp${side}`);
      const down = score(`eyeLookDown${side}`);
      const toLeft = side === 'Left' ? outward : inward;
      const toRight = side === 'Left' ? inward : outward;
      return { blink, lookLeft: toLeft > 0.55 && toLeft - toRight > 0.3,
        lookRight: toRight > 0.55 && toRight - toLeft > 0.3,
        lookUp: up > 0.55 && up - down > 0.3, lookDown: down > 0.55 && down - up > 0.3 };
    };
    return {
      head: angles ? {
        nod: this.nod.update(angles.pitch, now),
        shake: this.shake.update(angles.yaw, now),
        tiltLeft: angles.tilt > 0.24 ? true : angles.tilt < 0.16 ? false : undefined,
        tiltRight: angles.tilt < -0.24 ? true : angles.tilt > -0.16 ? false : undefined,
      } : {},
      mouth: {
        mouthOpen: jaw >= 0.35 ? true : jaw <= 0.2 ? false : undefined,
        mouthClosed: jaw <= 0.12 ? true : jaw >= 0.24 ? false : undefined,
        smile: Math.min(score('mouthSmileLeft'), score('mouthSmileRight')) >= 0.48,
        pucker: score('mouthPucker') >= 0.5,
      },
      leftEye: readEye('Left', this.leftBlink),
      rightEye: readEye('Right', this.rightBlink),
    };
  }
}
