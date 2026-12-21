import { pose, tricks, type Action } from './pose.js';

export function animateNeuron(svg: SVGSVGElement) {
  const joints = new Map<string, SVGElement>();
  svg.querySelectorAll<SVGElement>('[data-joint]').forEach(el => joints.set(el.dataset.joint!, el));
  const set = (name: string, transform: string) => joints.get(name)!.setAttribute('transform', transform);
  const alpha = (name: string, value: number) => joints.get(name)!.setAttribute('opacity', String(value));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let x = 0, y = 0, aimX = 0, aimY = 0;
  const look = (e: PointerEvent) => {
    const box = svg.getBoundingClientRect();
    const dx = e.clientX - box.left - box.width / 2;
    const dy = e.clientY - box.top - box.height * .36;
    const distance = Math.hypot(dx, dy, 64);
    aimX = dx / distance;
    aimY = dy / distance;
  };
  const bag: Action[] = [];
  let frame = 0, last = 0, elapsed = 0, time = 0;
  let action: Action = 'idle', duration = 3;
  function play() {
    if (!bag.length) bag.push(...tricks);
    action = bag.splice(Math.floor(Math.random() * bag.length), 1)[0];
    duration = action === 'nap' ? 4.8 : 3.3;
    elapsed = 0;
  }
  function draw(timestamp: number) {
    frame = requestAnimationFrame(draw);
    if (timestamp - last < 30) return;
    const dt = Math.min(.09, (timestamp - last) / 1000);
    last = timestamp;
    time += dt;
    elapsed += dt;
    if (elapsed >= duration) {
      elapsed = 0;
      if (action === 'idle') play();
      else {
        duration = action === 'talk' ? 4 : 10 + Math.random() * 10;
        action = 'idle';
      }
    }
    svg.dataset.action = action;
    const fraction = elapsed / duration;
    const p = pose(time, action, fraction, reduced.matches);
    const tracking = 1 - Math.exp(-dt * 10);
    x += (aimX - x) * tracking;
    y += (aimY - y) * tracking;
    set('shadow', `translate(65 151) scale(${1 - p.lift / 60} 1) translate(-65 -151)`);
    set('body', `translate(0 ${-p.lift}) rotate(${p.lean} 65 135)`);
    set('tilt', `rotate(${p.tilt} 65 101)`);
    set('head', `translate(${x * 5} ${p.nod + y * 3}) rotate(${x * 10} 65 78)`);
    set('antenna', `rotate(${Math.sin(time * 4) * 6 - p.tilt * .35} 65 35)`);
    set('mask', `translate(${x * 5} ${y * 3})`);
    set('gaze', `translate(${x * 6} ${y * 4})`);
    for (const side of ['left', 'right'] as const) {
      const left = side === 'left';
      const eye = Math.max(.08, left ? p.eyeL : p.eyeR);
      set(left ? 'eyeL' : 'eyeR', `translate(0 ${62 * (1 - eye)}) scale(1 ${eye})`);
      set(side, `rotate(${p[side]} 80 102)`);
      set(side + 'Foot', `rotate(${left ? p.footL : p.footR} 77 117)`);
    }
    const top = 75 + p.smile * 5 - p.open * 8;
    const bottom = 75 + p.smile * 5 + p.open * 13;
    joints.get('mouth')!.setAttribute('d', `M55 74 Q65 ${top} 75 74 Q65 ${bottom} 55 74Z`);
    alpha('tongue', p.open > .7 ? p.open : 0);
    alpha('voice', action === 'talk' ? p.open : 0);
    alpha('star', p.star);
    set('star', action === 'wink'
      ? `translate(7 38) rotate(${fraction * 220}) scale(${p.star})`
      : `translate(117 ${70 - Math.abs(Math.sin(fraction * 2 * Math.PI)) * 48}) rotate(${fraction * 360}) scale(${p.star})`);
    alpha('hearts', p.hearts);
    set('hearts', `translate(115 ${56 - 55 * fraction}) scale(${p.hearts})`);
    alpha('sleep', p.sleep);
    set('sleep', `translate(92 ${30 - fraction * 32})`);
  }
  frame = requestAnimationFrame(draw);
  window.addEventListener('pointermove', look, { capture: true, passive: true });
  return {
    play,
    speak() { action = 'talk'; elapsed = 0; duration = 9; },
    dispose() {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', look, true);
    },
  };
}
