export const tricks = ['wave','jump','bow','dance','balance','stretch','wink','nap','hearts','catch'] as const;
export type Action = typeof tricks[number] | 'idle' | 'talk';

// The pose uses SVG coordinates. The head pivots at the top of the neck.
// Mirrored arms and legs share a local coordinate system.
export function pose(time: number, action: Action, progress: number, reduced: boolean) {
  const phase = Math.PI * 2 * progress;
  const mix = Math.min(1, progress * 6, (1 - progress) * 6);
  const sway = Math.sin(time * 2.35);
  const breath = (1 - Math.cos(time * 3.1)) / 2;
  const blink = Math.min(1, Math.abs(time % 3.65 - 3.43) * 10);
  let lift = 6 * breath, lean = sway * 3, tilt = 6 * Math.sin(time * 1.8), nod = Math.sin(time * 3) * 2;
  let left = -12 - sway * 13, right = -12 + sway * 13, footL = 5 * sway, footR = -5 * sway;
  let eyeL = blink, eyeR = blink, open = 0, smile = .28 + .22 * sway, star = 0, hearts = 0, sleep = 0;
  switch (action) {
    case 'talk': {
      const beat = Math.sin(time * 7);
      const syllable = Math.abs(Math.sin(time * 13 + Math.cos(time * 5)));
      open = mix * (time % 2.2 > 1.88 ? 0 : syllable);
      smile = .65;
      nod += mix * beat * 3;
      tilt += mix * 6 * Math.sin(time * 4.2);
      left -= mix * (22 + 23 * Math.cos(time * 3));
      right -= mix * (55 + 19 * beat);
      break;
    }
    case 'wave':
      right -= mix * (85 + 23 * Math.cos(phase * 4));
      tilt -= mix * 14;
      smile = 1;
      break;
    case 'jump': {
      const arc = Math.abs(Math.sin(phase));
      lift += mix * (arc * 22 - 4);
      left -= 82 * mix; right -= 82 * mix;
      footL -= 35 * arc; footR -= 35 * arc; open = arc;
      break;
    }
    case 'bow':
      nod += 8 * mix; lean = 0; tilt *= 1 - mix;
      eyeL = eyeR = 1 - mix; left += 26 * mix; right += 26 * mix;
      break;
    case 'dance': {
      const beat = mix * Math.sin(phase * 3);
      lean += 13 * beat; tilt -= 17 * beat;
      left -= mix * 45 + beat * 43; right -= mix * 45 - beat * 43;
      footL += 40 * Math.max(0, beat); footR -= 40 * Math.min(0, beat);
      smile = 1;
      break;
    }
    case 'balance':
      lean -= 17 * mix; tilt += 15 * mix; footR -= 68 * mix;
      left -= 42 * mix; right -= 42 * mix; open = mix * .55;
      break;
    case 'stretch':
      left -= 85 * mix; right -= 85 * mix; tilt += 14 * Math.sin(phase);
      nod -= mix * 3; eyeL = eyeR = 1 - mix; open = mix;
      break;
    case 'wink':
      eyeR = 1 - mix; tilt += mix * 13; smile = 1;
      left -= 57 * mix; star = mix;
      break;
    case 'nap':
      sleep = mix; eyeL = eyeR = 1 - mix;
      tilt += 19 * mix; nod += mix * 4; open = mix * breath * .72;
      break;
    case 'hearts':
      hearts = mix; tilt -= mix * 10; smile = 1;
      left += 36 * mix; right += 36 * mix;
      break;
    case 'catch':
      star = mix; right -= mix * (64 + 20 * Math.sin(phase * 2));
      tilt += 15 * mix; open = .7 * mix;
      break;
  }
  const scale = reduced ? .4 : 1;
  const reach = reduced ? .7 : 1;
  return { lift: lift * scale, lean: lean * scale, tilt: tilt * scale, nod: nod * scale,
    left: left * reach, right: right * reach, footL: footL * scale, footR: footR * scale,
    eyeL, eyeR, open, smile, star, hearts, sleep };
}
