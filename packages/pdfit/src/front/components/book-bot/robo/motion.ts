type Pose = [string, ...string[]];
const tricks: Record<string, Pose[]> = {
  wave: [['right', '-108deg', '-72deg', '-118deg', '-72deg', '-115deg'], ['tilt', '-9deg']],
  hop: [['body', 'translateY(3px)', 'translateY(-22px)', 'translateY(2px)', 'translateY(-9px)'],
    ['shadow', 'scale(.68)'], ['left', '-100deg'], ['right', '-100deg'], ['rightFoot', '48deg']],
  bow: [['body', 'translateY(5px)'], ['tilt', 'translateY(8px) scaleY(.84)'], ['eyeL', 'scaleY(.08)'], ['eyeR', 'scaleY(.08)']],
  dance: [['body', '-10deg', '10deg', '-10deg', '10deg'], ['left', '-100deg', '25deg', '-100deg', '25deg'],
    ['right', '25deg', '-100deg', '25deg', '-100deg'], ['leftFoot', '40deg', '0deg', '40deg', '0deg'], ['rightFoot', '0deg', '40deg', '0deg', '40deg']],
  balance: [['body', '-16deg'], ['left', '-56deg'], ['right', '-74deg'], ['rightFoot', '-70deg'], ['tilt', '16deg']],
  stretch: [['body', 'scaleY(1.05)'], ['left', '-142deg'], ['right', '-142deg'], ['tilt', '10deg', '-12deg'], ['mouth', 'scale(.55,2)']],
  wink: [['tilt', '13deg'], ['eyeR', 'scaleY(.08)', 'scaleY(.08)'], ['right', '-100deg'], ['mouth', 'rotate(-10deg)']],
  nap: [['tilt', '18deg', '22deg', '18deg'], ['eyeL', 'scaleY(.08)', 'scaleY(.08)'], ['eyeR', 'scaleY(.08)', 'scaleY(.08)'],
    ['antenna', 'skewX(12deg)'], ['mouth', 'scale(.5,1.8)', 'scale(.38,1.2)', 'scale(.5,1.8)']],
  spin: [['body', 'scaleX(.1) translateY(-6px)', 'scaleX(-1) translateY(-12px)', 'scaleX(-.1) translateY(-6px)'],
    ['left', '-48deg'], ['right', '-48deg'], ['shadow', 'scaleX(.6)']],
  catch: [['right', '-85deg', '-98deg', '-70deg'], ['tilt', '10deg'], ['mouth', 'scale(.55,2)']],
};

export function animateNeuron(svg: SVGSVGElement, speaking: boolean) {
  const joints = new Map<string, SVGElement>();
  const origins: Record<string, string> = {
    body: '65px 140px', left: '80px 102px', right: '80px 102px', leftFoot: '77px 117px', rightFoot: '77px 117px',
    antenna: '65px 35px', tilt: '65px 101px', head: '65px 66px', eyeL: '47px 62px', eyeR: '83px 62px',
    mouth: '65px 76px', shadow: '65px 151px',
  };
  svg.querySelectorAll<SVGElement>('[data-joint]').forEach(el => {
    const name = el.dataset.joint!;
    joints.set(name, el);
    if (origins[name]) el.style.transformOrigin = origins[name];
  });
  const part = (name: string) => joints.get(name)!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const look = (event: PointerEvent) => {
    const box = svg.getBoundingClientRect();
    const dx = event.clientX - box.left - box.width / 2;
    const dy = event.clientY - box.top - box.height * .36;
    const length = Math.hypot(dx, dy, 85);
    const x = dx / length, y = dy / length;
    part('gaze').style.transform = `translate(${x * 6}px, ${y * 4.5}px)`;
    if (!reduced.matches) {
      part('head').style.transform = `translate(${x * 3}px,${y * 3}px) rotate(${x * 6}deg)`;
      part('mask').style.transform = `translate(${x * 3.5}px,${y * 2}px)`;
    }
  };
  for (const name of ['gaze', 'head', 'mask']) part(name).style.transition = 'transform .14s ease-out';
  window.addEventListener('pointermove', look, { passive: true, capture: true });
  let timer: ReturnType<typeof setTimeout>;
  const loop = (name: string, transform: string[], duration: number, iterations = Infinity) => {
    part(name).animate({ transform }, { duration, iterations, easing: 'ease-in-out' });
  };
  const bag: string[] = [];
  const play = () => {
    if (!bag.length) bag.push(...Object.keys(tricks));
    if (!document.hidden && !reduced.matches) {
      const name = bag.splice(Math.floor(Math.random() * bag.length), 1)[0];
      const duration = name === 'nap' ? 3700 : name === 'spin' ? 950 : 1900;
      svg.dataset.action = name;
      for (const [joint, ...keys] of tricks[name]) {
        loop(joint, ['none', ...keys.map(v => v.endsWith('deg') ? 'rotate(' + v + ')' : v), 'none'], duration, 1);
      }
      if (name === 'catch') part('star').animate({
        transform: ['translate(112px,90px) scale(0)', 'translate(116px,40px) rotate(150deg)', 'translate(114px,68px) rotate(288deg)', 'translate(114px,70px) scale(0)'],
        opacity: [0, 1, 1, 0],
      }, { duration, easing: 'ease-out' });
      timer = setTimeout(() => { svg.dataset.action = 'idle'; schedule(); }, duration);
    } else schedule();
  };
  function schedule() { timer = setTimeout(play, 19_000 + Math.random() * 27_000); }
  const reset = () => {
    clearTimeout(timer);
    svg.getAnimations({ subtree: true }).forEach(a => a.cancel());
    svg.dataset.action = 'idle';
    if (reduced.matches) return;
    loop('body', ['none', 'translateY(-3px)', 'none'], 3200);
    loop('antenna', ['rotate(-4deg)', 'rotate(5deg)', 'rotate(-4deg)'], 3200);
    loop('shadow', ['none', 'scaleX(.85)', 'none'], 3200);
    for (const eye of ['eyeL', 'eyeR']) part(eye).animate([
      { transform: 'none', offset: .94 }, { transform: 'scaleY(.07)', offset: .97 }, { transform: 'none' },
    ], { duration: 4400, iterations: Infinity });
    if (speaking) {
      svg.dataset.action = 'talk';
      loop('mouth', ['none', 'scale(.72,2.35)', 'scale(.92,1.4)', 'scale(.55,2.1)', 'none'], 420, 10);
      loop('tilt', ['none', 'rotate(5deg) translateY(2px)', 'none', 'rotate(-4deg)', 'none'], 1400, 3);
      loop('right', ['none', 'rotate(-65deg)', 'rotate(-52deg)', 'rotate(-75deg)', 'none'], 2100, 2);
      timer = setTimeout(() => { svg.dataset.action = 'idle'; schedule(); }, 4200);
    } else schedule();
  };
  reset();
  reduced.addEventListener('change', reset);
  return () => {
    clearTimeout(timer);
    reduced.removeEventListener('change', reset);
    window.removeEventListener('pointermove', look, true);
    svg.getAnimations({ subtree: true }).forEach(a => a.cancel());
  };
}
