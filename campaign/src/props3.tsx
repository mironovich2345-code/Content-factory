import React from 'react';
import { clamp, ease, Gena, kf, ln, lt, noise, P } from './kit.js';
import { rnd } from './props2.js';
import { Label, LinGrad } from './scenes.js';

// ------------------------------------------------------------------ сервис

/** Плашка с адресом бота. */
export function BotChip({ x = 540, y = 1352, k = 1, s = 1 }: { x?: number; y?: number; k?: number; s?: number }) {
  if (k <= 0) return null;
  return (
    <g transform={`translate(${x} ${y}) scale(${k * s})`}>
      <rect x={-300} y={-46} width={600} height={92} rx={46} fill="#C8EE6E" stroke="#0B131D" strokeWidth={8} />
      <Label x={0} y={18} text="@JarvisReelsBot" size={54} c="#0B131D" />
    </g>
  );
}
const ui = (n: string) => `campaign/ui/${n}.png`;
/** Сценарии показа сервиса: разные экраны в разных роликах. */
export function uiFont(done: string, d: number) {
  const u = d / 4;
  return {
    frames: [[0, ui('set1')], [0.75 * u, ui('set2')], [1.75 * u, ui('step2')], [2.05 * u, ui('step4')], [2.35 * u, ui('step5')], [2.7 * u, ui(done)]] as [number, string][],
    taps: [[0.7 * u, 265, 504], [1.65 * u, 187, 637]] as [number, number, number][],
  };
}
export function uiFeatures(done: string, d: number) {
  const u = d / 4;
  return {
    frames: [[0, ui('set1')], [0.8 * u, ui('set3')], [1.25 * u, ui('set4')], [1.75 * u, ui('set5')], [2.4 * u, ui('step4')], [2.7 * u, ui('step5')], [2.95 * u, ui(done)]] as [number, string][],
    taps: [[0.45 * u, 83, 151], [1.2 * u, 185, 260], [2.3 * u, 187, 628]] as [number, number, number][],
  };
}

// ------------------------------------------------------------------ съёмочная площадка

export function Megaphone({ blast = 0 }: { blast?: number }) {
  return (
    <g>
      <path d="M -20 -26 L 110 -80 L 110 80 L -20 26 Z" fill="#C8232C" {...ln} />
      <ellipse cx={110} cy={0} rx={24} ry={82} fill="#f4ede2" {...ln} />
      <rect x={-54} y={-28} width={40} height={56} rx={10} fill="#222" {...lt} />
      {blast > 0 && [0, 1, 2].map((i) => <path key={i} d={`M ${160 + i * 46} ${-50 - i * 26} Q ${190 + i * 60} 0 ${160 + i * 46} ${50 + i * 26}`} stroke="#FFD23F" strokeWidth={14} strokeLinecap="round" fill="none" opacity={blast * (1 - i * 0.22)} />)}
    </g>
  );
}

/** Режиссёрское кресло (низ сиденья — y). */
export function DirectorChair({ x, y, s = 1, front = false }: { x: number; y: number; s?: number; front?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      {!front && (
        <g>
          <path d="M -210 0 L -210 -560 M 210 0 L 210 -560" stroke="#a5713f" strokeWidth={34} strokeLinecap="round" />
          <rect x={-226} y={-560} width={452} height={190} rx={14} fill="#1b1e26" {...ln} />
        </g>
      )}
      {front && (
        <g>
          <path d="M -220 40 L 220 420 M 220 40 L -220 420" stroke="#a5713f" strokeWidth={30} strokeLinecap="round" />
          <rect x={-240} y={-20} width={480} height={74} rx={20} fill="#1b1e26" {...ln} />
          <path d="M -236 -150 L -236 20 M 236 -150 L 236 20" stroke="#a5713f" strokeWidth={30} strokeLinecap="round" />
          <rect x={-272} y={-170} width={84} height={30} rx={14} fill="#c98a4f" {...lt} />
          <rect x={188} y={-170} width={84} height={30} rx={14} fill="#c98a4f" {...lt} />
        </g>
      )}
    </g>
  );
}

export function Spot({ x, y, rot = 0, c = '#ffe9b0', o = 0.22, len = 1500, w = 330, s = 1 }: { x: number; y: number; rot?: number; c?: string; o?: number; len?: number; w?: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <path d={`M -40 60 L 40 60 L ${w} ${len} L ${-w} ${len} Z`} fill={c} opacity={o} />
      <path d={`M -26 60 L 26 60 L ${w * 0.55} ${len} L ${-w * 0.55} ${len} Z`} fill={c} opacity={o * 0.7} />
      <path d="M -44 -50 L 44 -50 L 58 60 L -58 60 Z" fill="#20232b" {...ln} />
      <rect x={-50} y={52} width={100} height={18} rx={8} fill="#fff6d6" />
    </g>
  );
}

/** Огромный павильон: фермы, прожекторы, задник. */
export function FilmStage({ t, hue = 0 }: { t: number; hue?: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="fs-wall" stops={[[0, '#1a1633'], [0.6, '#3a2352'], [1, '#6b3354']]} />
        <LinGrad id="fs-cyc" stops={hue ? [[0, '#0e4a6b'], [1, '#37b6a8']] : [[0, '#ff8a4c'], [0.55, '#ffc46b'], [1, '#ffe6a8']]} />
      </defs>
      <rect x={-900} y={-900} width={3000} height={2600} fill="url(#fs-wall)" />
      {/* задник: пустыня с солнцем */}
      <rect x={-80} y={330} width={1240} height={900} rx={14} fill="url(#fs-cyc)" stroke="#241a33" strokeWidth={24} />
      <circle cx={820} cy={600} r={110} fill="#fff3cf" />
      <path d="M -70 1050 Q 220 880 470 1010 T 900 960 T 1148 1010 L 1148 1220 L -70 1220 Z" fill="#d9743f" />
      <path d="M -70 1130 Q 260 1040 560 1110 T 1148 1090 L 1148 1220 L -70 1220 Z" fill="#b9552f" />
      {/* фермы */}
      {[-40, 190].map((y) => (
        <g key={y}>
          <path d={`M -900 ${y} L 2100 ${y} M -900 ${y + 70} L 2100 ${y + 70}`} stroke="#14111f" strokeWidth={16} />
          <path d={Array.from({ length: 30 }, (_, i) => `M ${-900 + i * 100} ${y + 70} L ${-850 + i * 100} ${y} L ${-800 + i * 100} ${y + 70}`).join(' ')} stroke="#14111f" strokeWidth={9} fill="none" />
        </g>
      ))}
      <rect x={-900} y={1230} width={3000} height={1500} fill="#4a2f3f" />
      <rect x={-900} y={1224} width={3000} height={16} fill="#24161f" />
      {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M ${540 + (i - 4) * 150} 1240 L ${540 + (i - 4) * 520} 2500`} stroke="#000" strokeOpacity={0.16} strokeWidth={8} />)}
      {[[-60, 12], [260, 4], [820, -5], [1140, -13]].map(([x, r], i) => <Spot key={i} x={x!} y={280} rot={r! + noise(t * 0.8, i) * 4} o={0.13} len={1250} w={240} />)}
    </g>
  );
}

export function Cactus({ x, y, s = 1, t = 0, wink = 0, hat }: { x: number; y: number; s?: number; t?: number; wink?: number; hat?: React.ReactNode }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s}) rotate(${noise(t * 0.8, 77) * 2})`}>
      <path d="M -70 0 L -54 100 L 54 100 L 70 0 Z" fill="#c9683f" {...ln} />
      <rect x={-82} y={-18} width={164} height={34} rx={12} fill="#dd7d50" {...ln} />
      <path d="M -52 -16 L -52 -190 Q -52 -250 0 -250 Q 52 -250 52 -190 L 52 -16 Z" fill="#4fa05c" {...ln} />
      <path d="M -52 -90 L -96 -90 Q -112 -92 -112 -112 L -112 -156 M 52 -110 L 92 -110 Q 110 -112 110 -132 L 110 -180" stroke={P.ink} strokeWidth={50} strokeLinecap="round" fill="none" />
      <path d="M -46 -90 L -96 -90 Q -112 -92 -112 -112 L -112 -156 M 46 -110 L 92 -110 Q 110 -112 110 -132 L 110 -180" stroke="#4fa05c" strokeWidth={33} strokeLinecap="round" fill="none" />
      {[-24, 4, 30].map((xx) => <path key={xx} d={`M ${xx} -226 L ${xx} -34`} stroke="#367344" strokeWidth={5} strokeDasharray="10 18" />)}
      {[-1, 1].map((sd) => (
        <g key={sd}>
          <circle cx={sd * 20} cy={-160} r={15} fill="#fff" {...lt} strokeWidth={5} />
          {sd > 0 && wink > 0.5 ? <path d="M 6 -160 q 14 12 28 0" stroke={P.ink} strokeWidth={8} fill="#4fa05c" /> : <circle cx={sd * 20 + 2} cy={-158} r={7} fill="#111" />}
        </g>
      ))}
      <path d="M -14 -124 q 14 14 28 0" stroke={P.ink} strokeWidth={6} fill="none" strokeLinecap="round" />
      {hat}
    </g>
  );
}

/** Оператор за камерой. */
export function Operator({ who, x, y, s, t, flip = false, uid, emo = 'neutral' }: { who: string; x: number; y: number; s: number; t: number; flip?: boolean; uid: string; emo?: React.ComponentProps<typeof Gena>['emo'] }) {
  const d = flip ? -1 : 1;
  return (
    <g>
      <Gena who={who} t={t} x={x} y={y} s={s} pose="computer" emo={emo} flip={flip} lookX={0.8} headTurn={0.35} uid={uid} />
      <g transform={`translate(${x + d * 175 * s} ${y - 560 * s}) scale(${d * s * 1.25} ${s * 1.25})`}>
        <path d="M 0 60 L -90 470 M 0 60 L 110 470" stroke="#23262e" strokeWidth={22} strokeLinecap="round" />
        <rect x={-110} y={-80} width={200} height={140} rx={20} fill="#2b2f38" {...ln} />
        <circle cx={-60} cy={-110} r={46} fill="#1c1f26" {...ln} />
        <circle cx={40} cy={-120} r={54} fill="#1c1f26" {...ln} />
        <rect x={86} y={-50} width={76} height={84} rx={10} fill="#14161b" {...ln} />
        <circle cx={-86} cy={-50} r={10} fill={Math.sin(t * 7) > 0 ? '#ff3b3b' : '#5a1515'} />
      </g>
    </g>
  );
}

export function Clapper({ x, y, s = 1, open = 0, text = 'СЕРВИС', sub = 'ДУБЛЬ 1' }: { x: number; y: number; s?: number; open?: number; text?: string; sub?: string }) {
  const stripes = (yy: number) => Array.from({ length: 6 }, (_, i) => <path key={i} d={`M ${-250 + i * 90} ${yy} l 44 0 l -34 60 l -44 0 Z`} fill="#fff" />);
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <rect x={-270} y={-100} width={540} height={330} rx={16} fill="#15171d" {...ln} />
      <Label x={0} y={70} text={text} size={104} />
      <path d="M -240 110 L 240 110" stroke="#fff" strokeWidth={6} />
      <Label x={0} y={184} text={sub} size={54} c="#FFD23F" />
      <g transform="translate(0 -100)"><rect x={-270} y={-4} width={540} height={60} fill="#15171d" {...ln} />{stripes(-2)}</g>
      <g transform={`rotate(${-open * 26} -262 -110)`}>
        <rect x={-270} y={-168} width={540} height={60} rx={6} fill="#15171d" {...ln} />{stripes(-168)}
      </g>
    </g>
  );
}

// ------------------------------------------------------------------ кинотеатр

export function Curtain({ open, c = '#8E161D' }: { open: number; c?: string }) {
  return (
    <g>
      {[-1, 1].map((sd) => (
        <g key={sd} transform={`translate(${540 + sd * (330 + open * 460)} 0)`}>
          <rect x={-340} y={-300} width={680} height={1560} fill={c} />
          {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M ${-320 + i * 80} -300 Q ${-300 + i * 80} 500 ${-330 + i * 80} 1260`} stroke="#4e0a10" strokeWidth={22} strokeOpacity={0.55} fill="none" />)}
        </g>
      ))}
      <path d={`M -400 -300 L 1480 -300 L 1480 120 ${Array.from({ length: 8 }, (_, i) => `Q ${1480 - i * 235 - 117} 250 ${1480 - (i + 1) * 235} 120`).join(' ')} Z`} fill="#A81C26" stroke="#E8B93C" strokeWidth={12} />
    </g>
  );
}

export function SeatRow({ y, s = 1, n = 9, c = '#5E1620', skip = [] as number[] }: { y: number; s?: number; n?: number; c?: string; skip?: number[] }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        if (skip.includes(i)) return null;
        const x = 540 + (i - (n - 1) / 2) * 236 * s;
        return (
          <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
            <path d="M -104 330 L -104 40 Q -104 -20 -50 -24 L 50 -24 Q 104 -20 104 40 L 104 330 Z" fill={c} {...ln} />
            <path d="M -70 300 L -70 50 Q -66 14 -40 12 L 40 12 Q 66 14 70 50 L 70 300" fill="none" stroke="#000" strokeOpacity={0.22} strokeWidth={8} />
          </g>
        );
      })}
    </g>
  );
}

export function Popcorn({ s = 1 }: { s?: number }) {
  return (
    <g transform={`scale(${s})`}>
      {[[-44, -70], [-14, -92], [20, -86], [46, -66], [0, -62], [-28, -54], [30, -50]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={25} fill={i % 2 ? '#fff6d6' : '#ffe9a8'} {...lt} strokeWidth={4} />)}
      <path d="M -64 -50 L 64 -50 L 46 80 L -46 80 Z" fill="#fff" {...ln} />
      {[-36, 0, 36].map((x) => <path key={x} d={`M ${x} -48 L ${x * 0.74} 78`} stroke="#C8232C" strokeWidth={17} />)}
    </g>
  );
}

// ------------------------------------------------------------------ расследование

/** Шапочка из фольги (координаты головы). off — на сколько снята вверх, px. */
export function FoilHat({ off = 0, rot = 0 }: { off?: number; rot?: number }) {
  return (
    <g transform={`translate(0 ${-off}) rotate(${rot} 0 -960) translate(0 -125) scale(0.86)`}>
      <path d="M -176 -906 L -150 -968 L -112 -1010 L -74 -1080 L -30 -1120 L 6 -1190 L 34 -1118 L 80 -1078 L 116 -1012 L 156 -966 L 180 -904 L 120 -924 L 60 -908 L 0 -926 L -62 -908 L -118 -924 Z" fill="#b9c4d2" {...ln} />
      <path d="M -112 -1010 L -60 -960 L -74 -1080 Z M 6 -1190 L -10 -1060 L 34 -1118 Z M 80 -1078 L 40 -990 L 116 -1012 Z" fill="#e9f0f8" />
      <path d="M -60 -960 L -10 -1060 L 40 -990 L 0 -926 Z" fill="#94a1b3" />
      <path d="M -150 -968 L -60 -960 L -118 -924 M 40 -990 L 156 -966 L 60 -908 M -30 -1120 L -10 -1060" stroke="#5d6979" strokeWidth={5} fill="none" />
      <path d="M 6 -1190 Q 30 -1240 62 -1226" stroke="#94a1b3" strokeWidth={12} fill="none" strokeLinecap="round" />
    </g>
  );
}

function Photo({ x, y, rot, title, children }: { x: number; y: number; rot: number; title: string; children: React.ReactNode }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot})`}>
      <rect x={-118} y={-130} width={236} height={274} fill="#f6f0e2" {...ln} />
      <clipPath id={`ph${title}`}><rect x={-100} y={-112} width={200} height={190} /></clipPath>
      <rect x={-100} y={-112} width={200} height={190} fill="#2c3a52" />
      <g clipPath={`url(#ph${title})`}>{children}</g>
      <Label x={0} y={124} text={title} size={34} c="#7a1016" />
      <circle cx={0} cy={-124} r={14} fill="#ff3b3b" {...lt} />
    </g>
  );
}

export const PINS: [number, number][] = [[150, 380], [500, 330], [900, 400], [250, 760], [610, 700], [930, 820], [180, 1080], [560, 1090]];
const STR: [number, number][] = [[0, 1], [1, 2], [0, 3], [3, 4], [1, 4], [4, 5], [2, 5], [3, 6], [4, 7], [6, 7], [5, 7]];
/** Стена расследования; k: 0…1 — сколько нитей натянуто. */
export function EvidenceWall({ t, k = 1 }: { t: number; k?: number }) {
  return (
    <g>
      <defs><LinGrad id="ew" stops={[[0, '#2b2a3d'], [1, '#17151f']]} /></defs>
      <rect x={-700} y={-700} width={2600} height={3400} fill="url(#ew)" />
      <rect x={10} y={210} width={1070} height={1060} rx={10} fill="#a87848" stroke="#5b3a20" strokeWidth={30} />
      {Array.from({ length: 60 }, (_, i) => <circle key={i} cx={40 + rnd(i, 1) * 1010} cy={240 + rnd(i, 2) * 1000} r={4 + rnd(i, 3) * 5} fill="#7d5430" opacity={0.6} />)}
      <Photo x={150} y={500} rot={-7} title="ОХВАТЫ"><path d="M -90 -60 L -40 -20 L 0 -40 L 40 30 L 90 66" stroke="#ff5b5b" strokeWidth={14} fill="none" /></Photo>
      <Photo x={500} y={450} rot={3} title="ОНИ">
        <path d="M -70 90 L -56 -40 L 0 -84 L 56 -40 L 70 90 Z" fill="#0c0f16" />
        {[-1, 1].map((sd) => <ellipse key={sd} cx={sd * 22} cy={-14} rx={13} ry={7 + 4 * Math.abs(Math.sin(t))} fill="#C8EE6E" />)}
      </Photo>
      <Photo x={900} y={520} rot={8} title="ГЛАЗ">
        <path d="M -84 -14 Q 0 -90 84 -14 Q 0 62 -84 -14 Z" fill="#fff" /><circle cx={Math.sin(t * 1.4) * 26} cy={-14} r={32} fill="#31507a" /><circle cx={Math.sin(t * 1.4) * 26} cy={-14} r={15} fill="#111" />
      </Photo>
      <g transform="translate(610 830) rotate(-2)">
        <rect x={-190} y={-120} width={380} height={190} fill="#fff7a8" {...ln} />
        <Label x={0} y={-30} text="АЛГОРИТМ" size={62} c="#C8232C" />
        <Label x={0} y={38} text="кто он?" size={50} c="#222" weight={700} />
      </g>
      <Photo x={250} y={880} rot={5} title="37">
        <path d="M -84 -14 Q 0 -90 84 -14 Q 0 62 -84 -14 Z" fill="none" stroke="#fff" strokeWidth={12} /><circle cy={-14} r={24} fill="#fff" />
      </Photo>
      <g transform="translate(930 930) rotate(6)">
        <rect x={-110} y={-110} width={220} height={220} fill="#e9e3d4" {...ln} />
        {[70, 110, 60, 30, 14].map((h, i) => <rect key={i} x={-90 + i * 38} y={80 - h} width={28} height={h} fill={i > 2 ? '#C8232C' : '#31507a'} />)}
      </g>
      <g transform="translate(180 1160) rotate(-4)"><rect x={-130} y={-60} width={260} height={120} fill="#ffb1c8" {...ln} /><Label x={0} y={16} text="ВТОРНИК?" size={44} c="#222" /></g>
      <g transform="translate(560 1160) rotate(3)"><rect x={-170} y={-60} width={340} height={120} fill="#a9e6c0" {...ln} /><Label x={0} y={16} text="СОВПАДЕНИЕ?" size={42} c="#222" /></g>
      {STR.map(([a, b], i) => {
        const q = clamp(k * STR.length - i);
        if (q <= 0) return null;
        const [x1, y1] = PINS[a]!, [x2, y2] = PINS[b]!;
        const xe = x1 + (x2 - x1) * q, ye = y1 + (y2 - y1) * q;
        return <path key={i} d={`M ${x1} ${y1} Q ${(x1 + xe) / 2} ${(y1 + ye) / 2 + 14 + noise(t * 3, i) * 5} ${xe} ${ye}`} stroke="#ff2f3f" strokeWidth={8} fill="none" />;
      })}
      {PINS.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={13} fill="#ff5b5b" {...lt} strokeWidth={5} />)}
    </g>
  );
}

/** Лист календаря. marks — дни с роликами, k(i) — появление наклейки 0…1. */
export function Calendar({ x, y, s = 1, month, days, marks, k, rot = 0, fill = 0 }: { x: number; y: number; s?: number; month: string; days: number; marks: number[]; k: (i: number) => number; rot?: number; fill?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <rect x={-430} y={-430} width={860} height={900} rx={22} fill="#fffaf0" {...ln} />
      <path d="M -430 -270 L -430 -408 Q -430 -430 -408 -430 L 408 -430 Q 430 -430 430 -408 L 430 -270 Z" fill="#C8232C" {...ln} />
      <Label x={0} y={-312} text={month} size={104} />
      {[-300, -100, 100, 300].map((xx) => <rect key={xx} x={xx - 12} y={-470} width={24} height={80} rx={12} fill="#8d95a3" {...lt} />)}
      {Array.from({ length: days }, (_, i) => {
        const cx = -360 + (i % 7) * 120, cy = -196 + Math.floor(i / 7) * 128;
        const m = marks.indexOf(i + 1);
        const q = m >= 0 ? k(m) : clamp(fill * days * 1.2 - i * 1.0);
        return (
          <g key={i}>
            <rect x={cx - 52} y={cy - 54} width={104} height={108} rx={12} fill="#efe7d6" />
            <Label x={cx} y={cy + 16} text={String(i + 1)} size={44} c="#a99f8b" weight={700} />
            {q > 0 && (
              <g transform={`translate(${cx} ${cy}) scale(${ease.back(q)}) rotate(${-8 + rnd(i) * 16})`}>
                <rect x={-44} y={-56} width={88} height={112} rx={16} fill={['#7b5bff', '#ff7a1a', '#2fb36b', '#4C7DF0', '#F15BB5'][i % 5]} {...lt} />
                <path d="M -16 -24 L 24 0 L -16 24 Z" fill="#fff" />
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** Тень Геннадия на стене. */
export function CatShadow({ x, y, s = 1, c = '#07060d', o = 0.72, arm = 0, armL = 0, hat = false, item, eyes = 0, rot = 0 }: { x: number; y: number; s?: number; c?: string; o?: number; arm?: number; armL?: number; hat?: boolean; item?: React.ReactNode; eyes?: number; rot?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
     <g opacity={o}>
      <path fill={c} d="M -96 0 L -104 -420 Q -120 -600 -70 -650 L -70 -676 Q -196 -700 -190 -840 L -176 -1060 L -84 -990 Q 0 -1008 84 -990 L 176 -1060 L 190 -840 Q 196 -700 70 -676 L 70 -650 Q 120 -600 104 -420 L 96 0 Z" />
      {[[1, arm], [-1, armL]].map(([sd, a]) => (
        <g key={sd} transform={`translate(${sd! * 92} -590) scale(${sd} 1) rotate(${-a!})`}>
          <path d="M -10 0 L 0 270" stroke={c} strokeWidth={62} strokeLinecap="round" />
          {sd === 1 && item && <g transform={`translate(0 300) rotate(${a})`}>{item}</g>}
        </g>
      ))}
     </g>
      {eyes > 0 && [-1, 1].map((sd) => <ellipse key={sd} cx={sd * 58} cy={-850} rx={34} ry={30 * eyes} fill="#fff" />)}
      {eyes > 0 && [-1, 1].map((sd) => <circle key={sd} cx={sd * 58 - 8} cy={-846} r={12} fill="#111" />)}
      {hat && <FoilHat />}
    </g>
  );
}

// ------------------------------------------------------------------ пресс-конференция

export function MicStack({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      {[[-150, -36, '#4C7DF0'], [-78, -16, '#ff7a1a'], [0, 0, '#C8232C'], [78, 16, '#2fb36b'], [150, 34, '#7b5bff']].map(([dx, r, c], i) => (
        <g key={i} transform={`translate(${Number(dx) * 0.5} 60) rotate(${r})`}>
          <rect x={-9} y={-190} width={18} height={200} fill="#22252d" />
          <rect x={-32} y={-176} width={64} height={48} rx={8} fill={c as string} {...lt} />
          <ellipse cx={0} cy={-214} rx={30} ry={40} fill="#1a1c22" {...lt} />
          <path d="M -20 -226 L 20 -202 M -20 -202 L 20 -226" stroke="#555c69" strokeWidth={4} />
        </g>
      ))}
    </g>
  );
}

export function Podium({ x, y, s = 1, text = 'ПРЕСС-ЦЕНТР' }: { x: number; y: number; s?: number; text?: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -330 0 L 330 0 L 280 900 L -280 900 Z" fill="#3b2230" {...ln} />
      <rect x={-370} y={-40} width={740} height={64} rx={16} fill="#5a3447" {...ln} />
      <rect x={-250} y={90} width={500} height={110} rx={14} fill="#15111a" stroke="#c9a24a" strokeWidth={7} />
      <Label x={0} y={164} text={text} size={56} c="#f0d48a" />
    </g>
  );
}

/** Портрет на мольберте; ribbon — траурная лента. */
export function Portrait({ x, y, s = 1, rot = 0, ribbon = true, title, children }: { x: number; y: number; s?: number; rot?: number; ribbon?: boolean; title: string; children: React.ReactNode }) {
  const pid = `por${title.length}`;
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <path d="M -100 240 L -190 760 M 100 240 L 190 760 M 0 240 L 0 720" stroke="#6b4a2c" strokeWidth={26} strokeLinecap="round" />
      <rect x={-220} y={-290} width={440} height={560} rx={10} fill="#c9a24a" {...ln} />
      <clipPath id={pid}><rect x={-184} y={-254} width={368} height={488} /></clipPath>
      <rect x={-184} y={-254} width={368} height={488} fill="#8fb0c8" />
      <g clipPath={`url(#${pid})`}>{children}</g>
      <rect x={-184} y={-254} width={368} height={488} fill="none" stroke="#6b4f17" strokeWidth={8} />
      {ribbon && <path d="M 60 -300 L 232 -128 L 232 -40 L -28 -300 Z" fill="#0d0d11" {...lt} />}
      <rect x={-150} y={248} width={300} height={62} rx={8} fill="#15111a" stroke="#c9a24a" strokeWidth={6} />
      <Label x={0} y={292} text={title} size={38} c="#f0d48a" />
    </g>
  );
}

export function PressHall({ t }: { t: number }) {
  return (
    <g>
      <defs><LinGrad id="pr-w" stops={[[0, '#2d2740'], [1, '#4b3a55']]} /></defs>
      <rect x={-800} y={-800} width={2700} height={2500} fill="url(#pr-w)" />
      {Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => (
        <g key={`${r}${c}`} transform={`translate(${-60 + c * 300 + (r % 2) * 150} ${260 + r * 190})`}>
          <rect x={-120} y={-44} width={240} height={88} rx={12} fill="#fff" opacity={0.07} />
          <Label x={0} y={14} text={r % 2 ? 'ПРЕСС-ЦЕНТР' : 'МИНУТА МОНТАЖА'} size={r % 2 ? 30 : 24} o={0.32} />
        </g>
      )))}
      {[-1, 1].map((sd) => (
        <g key={sd} transform={`translate(${540 + sd * 720} 0)`}>
          <rect x={-190} y={-800} width={380} height={2400} fill="#17131f" />
          {[-120, -40, 40, 120].map((x) => <path key={x} d={`M ${x} -800 Q ${x + 26} 400 ${x} 1600`} stroke="#000" strokeOpacity={0.5} strokeWidth={20} fill="none" />)}
        </g>
      ))}
      <rect x={-800} y={1420} width={2700} height={1300} fill="#2a1d2a" />
      <rect x={-800} y={1410} width={2700} height={18} fill="#15101a" />
      <ellipse cx={540} cy={1420 + noise(t * 0.2, 1)} rx={760} ry={60} fill="#fff" opacity={0.05} />
    </g>
  );
}

/** Вспышки фотоаппаратов: слой поверх сцены. */
export function Flashes({ t, n = 14, dur = 3, y0 = 1000, y1 = 1700, from = 0 }: { t: number; n?: number; dur?: number; y0?: number; y1?: number; from?: number }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const a = t - from - rnd(i, 21) * dur;
        if (a < 0 || a > 0.22) return null;
        const o = 1 - a / 0.22;
        const x = 40 + rnd(i, 22) * 1000, y = y0 + rnd(i, 23) * (y1 - y0);
        return (
          <g key={i}>
            <circle cx={x} cy={y} r={230 * (0.7 + a * 2)} fill="#dff0ff" opacity={o * 0.14} />
            <circle cx={x} cy={y} r={130} fill="#fff" opacity={o * 0.6} />
            <path d={`M ${x - 340} ${y} L ${x} ${y - 16} L ${x + 340} ${y} L ${x} ${y + 16} Z M ${x} ${y - 340} L ${x + 16} ${y} L ${x} ${y + 340} L ${x - 16} ${y} Z`} fill="#fff" opacity={o} />
          </g>
        );
      })}
    </g>
  );
}

/** Журналист спиной к зрителю. */
export function Reporter({ x, y, s = 1, kind, up = 1, t = 0 }: { x: number; y: number; s?: number; kind: 'cam' | 'mic' | 'note'; up?: number; t?: number }) {
  const c = { cam: '#4a5680', mic: '#6b4a78', note: '#47706a' }[kind];
  const bob = noise(t * 2, x) * 8;
  return (
    <g transform={`translate(${x} ${y + bob}) scale(${s})`}>
      <path d="M -190 700 L -180 90 Q -160 0 -60 -10 L 60 -10 Q 160 0 180 90 L 190 700 Z" fill={c} {...ln} />
      <ellipse cx={0} cy={-120} rx={128} ry={132} fill={c} {...ln} />
      <path d="M -112 -190 L -98 -300 L -36 -238 Z M 112 -190 L 98 -300 L 36 -238 Z" fill={c} {...ln} />
      <g transform={`translate(0 ${(1 - up) * 330})`}>
        <path d="M 150 120 L 190 -190" stroke={P.ink} strokeWidth={76} strokeLinecap="round" />
        <path d="M 150 120 L 190 -190" stroke={c} strokeWidth={60} strokeLinecap="round" />
        {kind === 'cam' && <g transform="translate(150 -260)"><rect x={-110} y={-70} width={220} height={140} rx={18} fill="#0f1116" {...ln} /><rect x={-86} y={-50} width={150} height={96} rx={6} fill="#6f8fb0" /><rect x={-40} y={-108} width={80} height={42} rx={8} fill="#0f1116" {...ln} /></g>}
        {kind === 'mic' && <g transform="translate(196 -250) rotate(8)"><rect x={-14} y={-60} width={28} height={170} rx={12} fill="#22252d" {...lt} /><ellipse cy={-96} rx={46} ry={56} fill="#7b7f8a" {...ln} /></g>}
        {kind === 'note' && <g transform="translate(180 -240) rotate(12)"><rect x={-70} y={-90} width={140} height={180} rx={8} fill="#fff7dc" {...ln} /><path d="M -44 -50 L 44 -50 M -44 -16 L 44 -16 M -44 18 L 20 18" stroke="#999" strokeWidth={8} /></g>}
      </g>
    </g>
  );
}

export function RingLight({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <circle r={250} fill="none" stroke="#fff" strokeOpacity={0.25} strokeWidth={90} />
      <circle r={250} fill="none" stroke="#fffdf2" strokeWidth={40} />
    </g>
  );
}

export const bubble = (t: number, a: number, d = 0.28) => ease.back(kf(t, [[a, 0], [a + d, 1]], ease.lin));
