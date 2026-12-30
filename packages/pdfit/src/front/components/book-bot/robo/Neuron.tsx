import { memo, useEffect, useId, useRef } from 'react';
import { animateNeuron } from './motion.js';
import type { CarryMotion } from './carry.js';

export const Neuron = memo(function Neuron({ small = false, speaking, trick, carry }: {
  small?: boolean; speaking?: string; trick?: number; carry?: CarryMotion;
}) {
  const id = useId().replace(/:/g, '');
  const svg = useRef<SVGSVGElement>(null);
  const motion = useRef<ReturnType<typeof animateNeuron>>();
  const paint = (name: string) => 'url(#' + id + name + ')';
  useEffect(() => {
    if (small || !svg.current) return;
    const rig = animateNeuron(svg.current, carry);
    motion.current = rig;
    return () => { rig.dispose(); motion.current = undefined; };
  }, [small, carry]);
  useEffect(() => { if (speaking) motion.current?.speak(); }, [speaking, small]);
  useEffect(() => { if (trick) motion.current?.play(); }, [trick]);

  return <svg ref={svg} viewBox={small ? '5 0 120 102' : '0 -29 130 189'} width="100%" height="100%"
    style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }} aria-hidden="true">
    <defs>
      {[
        ['sky', '#efffff', '#96e2ff', '#57b9f4', '#2d72ba'],
        ['ink', '#656898', '#30365b', '#111933', '#080f20'],
        ['onyx', '#697382', '#27292e', '#050810', '#04040a'],
        ['blue', '#9dfaff', '#279cff', '#1054df', '#092357'],
        ['gold', '#ffffdb', '#ffdd46', '#ffb900', '#ef7904'],
      ].map(([name, a, b, c, d]) => <radialGradient key={name} id={id + name} cx=".33" cy=".13" r=".92">
        <stop stopColor={a}/><stop offset=".36" stopColor={b}/><stop offset=".8" stopColor={c}/><stop offset="1" stopColor={d}/>
      </radialGradient>)}
      <radialGradient id={id + 'shadow'}>
        <stop stopColor="#142348" stopOpacity=".52"/><stop offset="1" stopColor="#15234a" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id={id + 'rim'} x2="0.35" y2="1">
        <stop stopColor="#8589ba"/><stop offset=".35" stopColor="#292f59"/><stop offset=".82" stopColor="#0c132d"/><stop offset="1" stopColor="#455386"/>
      </linearGradient>
      <linearGradient id={id + 'neck'}>
        <stop stopColor="#182240"/><stop offset=".19" stopColor="#7895c8"/><stop offset=".34" stopColor="#465b89"/>
        <stop offset=".78" stopColor="#0f1733"/><stop offset="1" stopColor="#415883"/>
      </linearGradient>
      <path id={id + 'star'} d="M0 -14 Q3 -14 5 -6 L12 -5 Q16 -4 10 2 L8 4 Q12 18 0 10 Q-12 18 -8 4 L-13 -2 Q-16 -6 -5 -6 Q-2 -14 0 -14Z" fill={paint('gold')}/>
    </defs>
    {!small && <ellipse data-joint="shadow" cx="65" cy="151" rx="50" ry="8" fill={paint('shadow')}/>}
    <g data-joint="body">
      {!small && <>
        {[-1, 1].map(side => <g key={side} transform={side < 0 ? 'translate(130 0) scale(-1 1)' : undefined}>
          <g data-joint={side < 0 ? 'leftFoot' : 'rightFoot'}>
            <path d="M77 117 L83 143" stroke="#465581" strokeWidth="12" strokeLinecap="round"/>
            <path d="M76 146 Q76 135 85 135 Q98 135 98 147 Q98 153 79 151 Q75 151 76 146Z" fill={paint('ink')}/>
          </g>
          <g data-joint={side < 0 ? 'left' : 'right'}>
            <path d="M80 102 Q97 101 104 117" fill="none" stroke={paint('sky')} strokeWidth="14" strokeLinecap="round"/>
            <ellipse cx="105" cy="118" rx="10" ry="8.5" transform="rotate(-24 105 118)" fill={paint('rim')}/>
            <ellipse cx="108" cy="121" rx="10" ry="10.5" fill={paint('ink')}/>
            <circle cx="101" cy="120" r="5" fill={paint('ink')}/>
          </g>
        </g>)}
        <path d="M39 119 Q40 95 60 93 H70 Q90 95 91 119 Q93 129 65 129 Q37 129 39 119Z" fill={paint('sky')} stroke="#286caa"/>
        <path d="M45 121 Q65 128 85 121" fill="none" stroke="#cff6ff" opacity=".6" strokeWidth="1.4"/>
        <ellipse cx="65" cy="96" rx="22" ry="6" fill={paint('shadow')}/>
        <ellipse cx="65" cy="94" rx="14" ry="4" fill={paint('rim')} stroke="#90c6ed"/>
        <path d="M55 68 H75 V93 Q65 98 55 93Z" fill={paint('neck')} stroke="#0b1936"/>
        <path d="M55 89 Q65 93 75 89" fill="none" stroke="#88dfff" strokeWidth="2"/>
        <path d="M55 83 Q65 86 75 83" fill="none" stroke="#0d1630" strokeWidth="2"/>
      </>}
      <g transform={small ? undefined : 'translate(0 -16)'}>
        <g data-joint="tilt">
          <g data-joint="head">
            {['M48 38 Q48 27 39 22','M65 38 V17','M82 38 Q82 27 91 22'].map((d, i) => <g key={i}>
              <path data-joint={'edge' + i} d={d} fill="none" stroke="#8198bc" strokeWidth="6.5"/>
              <path data-joint={'stem' + i} d={d} fill="none" stroke="#131726" strokeWidth="4.5"/>
              <g data-joint={'ring' + i} transform={`translate(${33 + i * 32} ${i === 1 ? 10 : 18})`}>
                <circle r="7.9" stroke="#869dbb" strokeWidth="6.5" fill="none"/>
                <circle r="7.9" stroke={paint('onyx')} strokeWidth="5" fill="none"/>
                {!small && <g data-robo-light="" display="none" style={{ animationDelay: i * 180 + 'ms' }}>
                  <circle r="5.5" fill={paint('gold')}/>
                  <circle r="12" stroke="#ffcf54" strokeWidth="1.5" fill="none" opacity=".65"/>
                </g>}
                <path d="M-7 -4 q2 -4 7 -4" fill="none" stroke="white" opacity=".7" strokeLinecap="round"/>
              </g>
            </g>)}
            <g transform="rotate(-4 65 65)">
              <rect x="17" y="32" width="96" height="67" rx="25" fill={paint('rim')} stroke="#151c38"/>
              {[-1, 1].map(side => <g key={side}>
                <ellipse cx={65 + side * 46} cy="68" rx="11" ry="16" fill={paint('ink')} stroke="#141534"/>
                <ellipse cx={65 + side * 51} cy="68" rx="6" ry="11" fill={paint('blue')} stroke="#080d32" strokeWidth="2"/>
                <ellipse cx={65 + side * 52} cy="65" rx="2" ry="5" fill="#8beaff"/>
              </g>)}
              <g data-joint="mask">
                <rect x="21" y="33" width="88" height="62" rx="21" fill="#0d1534"/>
                <rect x="24" y="35" width="82" height="57" rx="19" fill={paint('sky')} stroke="#689cd6" strokeWidth="1.4"/>
                <path d="M29 54 Q30 38 46 38 L70 38 Q37 42 34 53Z" fill="#fff" opacity=".83"/>
                <path d="M43 88 Q92 96 101 79" fill="none" stroke="#abedff" strokeWidth="2" opacity=".62"/>
                <g data-joint="gaze">
                  {[47,83].map(x => <g data-joint={x === 47 ? 'eyeL' : 'eyeR'} key={x}>
                    <ellipse cx={x} cy="62" rx="8.1" ry="8.5" fill={paint('onyx')} />
                    <ellipse cx={x - 2.3} cy="58.3" rx="2" ry="1.35" fill="white" opacity=".69"/>
                  </g>)}
                </g>
                <path data-joint="mouth" d="M57 76 Q65 79 73 76" stroke="#0b1523" strokeLinecap="round" strokeWidth="3.6" fill="#10152e"/>
                <ellipse data-joint="tongue" cx="65" cy="80" rx="5" ry="2" fill="#ff7996" opacity="0"/>
              </g>
            </g>
          </g>
        </g>
      </g>
      {!small && <>
        <g data-joint="star" opacity="0"><use href={'#' + id + 'star'} /></g>
        <g data-joint="hearts" opacity="0" fill="#ff487d" stroke="#ffd4e6" strokeWidth="1.6">
          <path d="M0 10 Q-20 -4 -11 -11 Q-5 -15 0 -8 Q5 -15 11 -11 Q20 -4 0 10"/>
          <path transform="translate(-17 -16) scale(.55)" d="M0 10 Q-20 -4 -11 -11 Q-5 -15 0 -8 Q5 -15 11 -11 Q20 -4 0 10"/>
        </g>
        <path data-joint="sleep" opacity="0" d="M0 0 h10 l-10 12 h10 M10 -16 h12 l-12 12 h12"
          fill="none" stroke="#76dcff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path data-joint="voice" opacity="0" d="M116 51 q8 6 0 12 M121 46 q14 11 0 22"
          fill="none" stroke="#79e3ff" strokeWidth="3.4" strokeLinecap="round"/>
      </>}
    </g>
  </svg>;
});
