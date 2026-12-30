import type { pose } from './pose.js';

const smooth = (t: number) => {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
};

// Pointer events only supply displacement. The existing SVG clock drives the whole gesture.
export class CarryMotion {
  private held = false;
  private age = 0;
  private landing = 0;
  private distance = 0;
  private lag = 0;

  move(dx: number) {
    if (!this.held) {
      this.held = true;
      this.landing = 0;
      this.age = this.distance = this.lag = 0;
    }
    this.lag += dx - this.distance;
    this.distance = dx;
  }

  drop() {
    if (!this.held) return;
    this.held = false;
    this.landing = .42;
  }

  advance(dt: number, reduced: boolean) {
    if (!this.held && !this.landing) return;
    this.age += dt;
    if (!this.held) this.landing = Math.max(0, this.landing - dt);
    this.lag *= Math.exp(-dt * 8);
    const drop = this.held ? 0 : .42 - this.landing;
    const fall = Math.min(1, drop / .14);
    // A quick flick may end before the first paint. Finish the lift on the first few frames.
    if (!this.held && drop < .12) this.height = Math.min(1, this.height + dt / .13);
    const air = 1 - fall * fall;
    const impact = smooth((drop - .12) / .07) * (1 - smooth((drop - .19) / .1));
    const rebound = Math.sin(Math.PI * smooth((drop - .21) / .18));
    const weight = Math.min(smooth(this.age / (this.held ? .13 : .07)), this.held ? 1 : smooth(this.landing / .14));
    const scale = reduced ? .32 : 1;
    const swing = (19 * Math.tanh(this.lag / 55) + 5 * Math.sin(this.age * 5)) * scale * air;
    const kick = Math.sin(this.age * 7) * scale * air;
    return {
      action: this.held ? 'carry' : 'land',
      weight, air, squash: scale * weight * (.12 * impact - .035 * rebound),
      pose: {
        lift: scale * (air * (17 + 1.6 * Math.sin(this.age * 5)) + 4 * rebound),
        lean: swing, tilt: -swing * .92 + 4 * air, nod: scale * (-7 * air + 6 * impact),
        left: 33 * air + 10 * kick - 39 * impact * scale,
        right: 33 * air - 10 * kick - 39 * impact * scale,
        footL: 10 * air + 16 * kick - 17 * impact * scale,
        footR: 10 * air - 16 * kick - 17 * impact * scale,
        eyeL: 1 + .16 * air - impact, eyeR: 1 + .16 * air - impact,
        open: .58 * air, smile: .3 * rebound, star: 0, hearts: 0, sleep: 0,
      } satisfies ReturnType<typeof pose>,
    };
  }
}
