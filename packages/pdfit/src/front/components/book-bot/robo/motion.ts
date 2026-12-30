import { pose, tricks, type Action } from './pose.js';
import { Antennae } from './antennae.js';
import type { CarryMotion } from './carry.js';

export function animateNeuron(svg: SVGSVGElement, carry?: CarryMotion) {
  const joints = new Map<string, SVGElement>();
  svg.querySelectorAll<SVGElement>('[data-joint]').forEach(el => joints.set(el.dataset.joint!, el));
  const set = (name: string, transform: string) => joints.get(name)!.setAttribute('transform', transform);
  const alpha = (name: string, value: number) => joints.get(name)!.setAttribute('opacity', String(value));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const antennae = new Antennae();
  let x = 0, y = 0, aimX = 0, aimY = 0;
  let finger: number | undefined;
  let pending: { clientX: number; clientY: number } | undefined;
  function release() {
    finger = pending = undefined;
    aimX = aimY = 0;
  }
  function pointer(e: PointerEvent) {
    if (finger !== undefined) return;
    if (e.pointerType !== 'touch') {
      if (e.type === 'pointermove') pending = e;
    } else if (e.isPrimary) {
      // Pointer-only devices. When Touch Events are available they take over at touchstart.
      if (e.type === 'pointerup' || e.type === 'pointercancel') release();
      else pending = e;
    }
  }
  function touch({ touches }: TouchEvent) {
    // Native scrolling can cancel the pointer stream while the finger is still down.
    if (!touches.length) return release();
    let target = touches[0];
    for (let i = 1; i < touches.length; i++) {
      if (touches[i].identifier === finger) target = touches[i];
    }
    finger = target.identifier;
    pending = target;
  }
  const pointerEvents = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;
  const touchEvents = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
  const passive = { capture: true, passive: true };
  const bag: Action[] = [];
  let frame = 0, last = 0, elapsed = 0, time = 0;
  let action: Action = 'idle', duration = 3;
  function play() {
    if (!bag.length) bag.push(...tricks);
    action = bag.splice(Math.floor(Math.random() * bag.length), 1)[0];
    duration = action === 'nap' ? 4.8 : 3.3;
    elapsed = 0;
  }
  let running = false;
  let disposed = false;
  let visible = typeof IntersectionObserver === 'undefined';
  function draw(timestamp: number) {
    if (!running) return;
    frame = requestAnimationFrame(draw);
    if (timestamp - last < 30) return;
    const dt = last ? Math.min(.5, (timestamp - last) / 1000) : 0;
    last = timestamp;
    paint(dt);
  }
  function paint(dt: number) {
    // Read layout at most once per frame, outside the viewer's gesture handlers.
    if (pending) {
      const box = svg.getBoundingClientRect();
      const dx = pending.clientX - box.left - box.width / 2;
      const dy = pending.clientY - box.top - box.height * .4;
      const distance = Math.hypot(dx, dy, 64);
      aimX = dx / distance;
      aimY = dy / distance;
      pending = undefined;
    }
    const gesture = carry?.advance(dt, reduced.matches);
    if (!gesture) {
      time += dt;
      elapsed += dt;
    }
    if (elapsed >= duration) {
      elapsed = 0;
      if (action === 'idle') play();
      else {
        duration = action === 'talk' ? 4 : 10 + Math.random() * 10;
        action = 'idle';
      }
    }
    svg.dataset.action = gesture?.action ?? action;
    const fraction = elapsed / duration;
    const p = pose(time, action, fraction, reduced.matches);
    if (gesture) {
      for (const key of Object.keys(p) as (keyof typeof p)[]) {
        p[key] += (gesture.pose[key] - p[key]) * gesture.weight;
      }
    }
    const weight = gesture?.weight ?? 0;
    const air = (gesture?.air ?? 0) * weight;
    const squash = gesture?.squash ?? 0;
    const tracking = 1 - Math.exp(-dt * 10);
    x += (aimX - x) * tracking;
    y += (aimY - y) * tracking;
    set('shadow', `translate(65 151) scale(${1 - p.lift / 60} 1) translate(-65 -151)`);
    alpha('shadow', 1 - .7 * air);
    // Hang from the neck, then compress against the soles without moving the contact point.
    set('body', `translate(65 ${151 - p.lift}) scale(${1 + squash * .6} ${1 - squash}) translate(-65 -151) rotate(${p.lean} 65 ${135 - 50 * air})`);
    set('tilt', `rotate(${p.tilt} 65 101)`);
    const turn = x * (1 - .8 * air);
    set('head', `translate(${turn * 5} ${p.nod + y * 3 * (1 - air)}) rotate(${turn * 10} 65 78)`);
    antennae.advance(dt, gesture ? 'idle' : action, p.lean + p.tilt + turn * 10, reduced.matches).forEach((tip, i) => {
      joints.get('edge' + i)!.setAttribute('d', tip.path);
      joints.get('stem' + i)!.setAttribute('d', tip.path);
      set('ring' + i, `translate(${tip.x} ${tip.y})`);
    });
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
    alpha('voice', action === 'talk' ? p.open * (1 - weight) : 0);
    alpha('star', p.star);
    set('star', action === 'wink'
      ? `translate(7 38) rotate(${fraction * 220}) scale(${p.star})`
      : `translate(117 ${70 - Math.abs(Math.sin(fraction * 2 * Math.PI)) * 48}) rotate(${fraction * 360}) scale(${p.star})`);
    alpha('hearts', p.hearts);
    set('hearts', `translate(115 ${56 - 55 * fraction}) scale(${p.hearts})`);
    alpha('sleep', p.sleep);
    set('sleep', `translate(92 ${30 - fraction * 32})`);
  }
  function sync() {
    // Reduced motion changes the pose and antenna travel, never the frame or input lifecycle.
    const active = !disposed && visible && !document.hidden;
    if (running === active) return;
    running = active;
    last = 0;
    if (active) {
      frame = requestAnimationFrame(draw);
      for (const type of pointerEvents) window.addEventListener(type, pointer, passive);
      for (const type of touchEvents) window.addEventListener(type, touch, passive);
    } else {
      cancelAnimationFrame(frame);
      for (const type of pointerEvents) window.removeEventListener(type, pointer, true);
      for (const type of touchEvents) window.removeEventListener(type, touch, true);
      release();
    }
  }
  const observer = visible ? null : new IntersectionObserver(entries => {
    visible = entries[entries.length - 1]?.isIntersecting ?? false;
    sync();
  });
  observer?.observe(svg);
  document.addEventListener('visibilitychange', sync);
  sync();
  return {
    play,
    speak() { action = 'talk'; elapsed = 0; duration = 9; },
    dispose() {
      disposed = true;
      sync();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
    },
  };
}
