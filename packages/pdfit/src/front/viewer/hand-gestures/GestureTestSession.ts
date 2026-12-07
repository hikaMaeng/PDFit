import { gestureBindings } from '../../model/media-inputs/gestureBindings.js';
import { Emitter } from '../../model/page-translation/Emitter.js';
import { GestureRuleMatcher, recognitionPlan } from './matchGestureRules.js';
import { GestureCameraSession } from './session.js';

export class GestureTestSession extends Emitter {
  readonly camera = new GestureCameraSession();
  readonly enabled = new Set<string>();
  recognized: readonly string[] = [];
  private matcher?: GestureRuleMatcher;
  private plan?: ReturnType<typeof recognitionPlan>;

  constructor() {
    super();
    this.camera.subscribe(() => {
      if (!this.camera.active) {
        this.enabled.clear();
        this.recognized = [];
      }
      this.emit();
    });
  }

  toggle(id: string): void {
    if (this.enabled.has(id)) this.enabled.delete(id);
    else this.enabled.add(id);
    this.updateRules();
  }

  updateRules = (): void => {
    if (!this.enabled.size) return this.stop();
    const rules = gestureBindings.rules.filter(({ id }) => this.enabled.has(id));
    this.enabled.clear();
    for (const { id } of rules) this.enabled.add(id);
    if (!rules.length) return this.stop();
    this.matcher = new GestureRuleMatcher(rules);
    this.recognized = [];
    const plan = recognitionPlan(rules);
    if (this.camera.active && plan.hands === this.plan?.hands && plan.face === this.plan.face) {
      this.emit();
      return;
    }
    // Retain the selected tests while changing the models loaded by the camera.
    this.plan = plan;
    void this.camera.start(plan, (frame, timestamp) => {
      const recognized = this.matcher?.accept(frame, timestamp).recognized ?? [];
      if (recognized.length === this.recognized.length && recognized.every((id, index) => id === this.recognized[index])) return;
      this.recognized = recognized;
      this.emit();
    });
    if (!this.camera.active && this.enabled.size) {
      this.enabled.clear();
      this.emit();
    }
  };

  stop = (): void => {
    this.enabled.clear();
    this.recognized = [];
    this.matcher = undefined;
    this.plan = undefined;
    this.camera.stop();
  };
}
