import type { Action } from './pose.js';

// A traveling bend follows the length of each stalk. The last segment
// ends at the rim, keeping the three hollow rings attached as they swing.
export class Antennae {
  private phase = 0;
  private trailing = [0, 0, 0];

  advance(dt: number, action: Action, headAngle: number, reduced: boolean) {
    const speed = action === 'talk' ? 7.8 : action === 'nap' ? 1.7 : action === 'idle' ? 3.5 : 5.5;
    this.phase += dt * speed * (reduced ? .72 : 1);
    return this.trailing.map((angle, i) => {
      const side = i - 1;
      const delay = 1 - Math.exp(-dt * (4 + i * 1.3));
      this.trailing[i] += (headAngle - angle) * delay;
      const lag = Math.max(-.48, Math.min(.48, (this.trailing[i] - headAngle) * .028));
      const phase = this.phase * (1 + side * .115) - i * 2.1;
      const amplitude = (reduced ? .26 : .52) * (action === 'talk' ? 1.28 : 1);
      let x = 65 + side * 20, y = 38;
      let path = 'M' + x + ' ' + y;
      let direction = 0;
      for (let joint = 0; joint < 5; joint++) {
        const t = joint / 4;
        const wave = Math.sin(phase - 3.5 * t) + .33 * Math.sin(phase * 1.7 - 5 * t);
        const bend = side * (.1 + t) + amplitude * wave + lag * t;
        direction = Math.max(-1.38, Math.min(1.38, bend));
        const length = (side ? 5.3 : 5.7) + .38 * Math.sin(phase - t * 2);
        const dx = length * Math.sin(direction), dy = -length * Math.cos(direction);
        x += dx;
        y += dy;
        path += joint === 0 ? ` L${x - dx / 2} ${y - dy / 2}` : ` Q${x - dx} ${y - dy} ${x - dx / 2} ${y - dy / 2}`;
      }
      path += ` L${x} ${y}`;
      return { path, x: x + 8 * Math.sin(direction), y: y - 8 * Math.cos(direction) };
    });
  }
}
