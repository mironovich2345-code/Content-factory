import React from 'react';
import { hash, lt, ln, noise, P, type Timeline, W } from './kit.js';

/** Время слова (по началу), содержащего подстроку, в фразе p. */
export function wordAt(tl: Timeline, p: number, sub: string, edge: 'start' | 'end' = 'start'): number {
  const w = tl.words.find((x) => x.p === p && x.w.toLowerCase().includes(sub.toLowerCase()));
  return w ? w[edge] : (tl.phrases[p]?.start ?? 0);
}

export const Defs = ({ children }: { children: React.ReactNode }) => <defs>{children}</defs>;

export function LinGrad({ id, stops, x2 = 0, y2 = 1 }: { id: string; stops: [number, string][]; x2?: number; y2?: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
      {stops.map(([o, c], i) => (
        <stop key={i} offset={o} stopColor={c} />
      ))}
    </linearGradient>
  );
}
export function RadGrad({ id, stops, cx = 0.5, cy = 0.5, r = 0.5 }: { id: string; stops: [number, string, number?][]; cx?: number; cy?: number; r?: number }) {
  return (
    <radialGradient id={id} cx={cx} cy={cy} r={r}>
      {stops.map(([o, c, op], i) => (
        <stop key={i} offset={o} stopColor={c} stopOpacity={op ?? 1} />
      ))}
    </radialGradient>
  );
}

/** Мягкие лучи света из окна. */
export function Rays({ x, y, angle = 25, n = 5, c = '#fff3c4', o = 0.22, len = 2200, spread = 120 }: { x: number; y: number; angle?: number; n?: number; c?: string; o?: number; len?: number; spread?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`} style={{ mixBlendMode: 'screen' }}>
      {Array.from({ length: n }, (_, i) => {
        const w0 = 40 + hash(`ray${i}`) * 80;
        const xo = (i - n / 2) * spread;
        return <path key={i} d={`M ${xo} 0 L ${xo + w0} 0 L ${xo + w0 * 3} ${len} L ${xo - w0} ${len} Z`} fill={c} opacity={o * (0.5 + hash(`ro${i}`) * 0.5)} />;
      })}
    </g>
  );
}

/** Вода бассейна с бликами. */
export function Water({ t, y, h, x = -400, w = 1900, deep = '#0f7fa8', light = '#5fd3ee' }: { t: number; y: number; h: number; x?: number; w?: number; deep?: string; light?: string }) {
  return (
    <g>
      <defs>
        <LinGrad id="water" stops={[[0, light], [1, deep]]} />
        <clipPath id="waterclip">
          <rect x={x} y={y} width={w} height={h} />
        </clipPath>
      </defs>
      <rect x={x} y={y} width={w} height={h} fill="url(#water)" />
      <g clipPath="url(#waterclip)">
        {Array.from({ length: 26 }, (_, i) => {
          const yy = y + 20 + (i / 26) * h;
          const xx = x + ((hash(`wx${i}`) * w + t * (30 + hash(`ws${i}`) * 40)) % w);
          const ww = 60 + hash(`ww${i}`) * 160 * (0.5 + (yy - y) / h);
          return <path key={i} d={`M ${xx} ${yy} q ${ww / 2} ${-10 - noise(t * 2, i) * 6} ${ww} 0`} stroke="#e8fbff" strokeWidth={4 + (yy - y) / h * 6} fill="none" opacity={0.55} strokeLinecap="round" />;
        })}
      </g>
    </g>
  );
}

/** Силуэт города (окна светятся). */
export function City({ y, c = '#2b2140', win = '#ffd27a', seed = 1, night = 0.6, x0 = -300, x1 = 1400 }: { y: number; c?: string; win?: string; seed?: number; night?: number; x0?: number; x1?: number }) {
  const bs: React.ReactNode[] = [];
  let x = x0;
  let i = 0;
  while (x < x1) {
    const w = 70 + hash(`b${seed}${i}`) * 110;
    const h = 160 + hash(`h${seed}${i}`) * 420;
    bs.push(<rect key={`b${i}`} x={x} y={y - h} width={w} height={h + 400} fill={c} />);
    for (let r = 0; r < h / 40 - 1; r++)
      for (let k = 0; k < w / 30 - 1; k++)
        if (hash(`w${seed}${i}-${r}-${k}`) < night * 0.6) bs.push(<rect key={`w${i}-${r}-${k}`} x={x + 12 + k * 30} y={y - h + 16 + r * 40} width={12} height={18} fill={win} opacity={0.75} />);
    x += w + 8;
    i++;
  }
  return <g>{bs}</g>;
}

export function Palm({ x, y, s = 1, flip = false, c = '#1f5a3a', t = 0 }: { x: number; y: number; s?: number; flip?: boolean; c?: string; t?: number }) {
  const sway = noise(t * 0.5, x) * 3;
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <path d="M 0 0 C 20 -200 60 -420 40 -620" stroke="#6b4a2f" strokeWidth={34} fill="none" strokeLinecap="round" />
      <g transform={`translate(40 -620) rotate(${sway})`}>
        {[-150, -110, -60, -10, 40, 90, 140].map((a, i) => (
          <path key={i} transform={`rotate(${a})`} d="M 0 0 C 60 -40 160 -40 260 20 C 160 -10 80 0 0 0 Z" fill={c} stroke="#123a25" strokeWidth={4} />
        ))}
      </g>
    </g>
  );
}

/** Брызги: частицы от точки, возраст a (с). */
export function Splash({ x, y, a, n = 40, s = 1, c = '#dff6ff' }: { x: number; y: number; a: number; n?: number; s?: number; c?: string }) {
  if (a < 0 || a > 1.6) return null;
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const ang = -Math.PI / 2 + (hash(`sa${i}`) - 0.5) * 2.4;
        const v = (500 + hash(`sv${i}`) * 900) * s;
        const px = x + Math.cos(ang) * v * a;
        const py = y + Math.sin(ang) * v * a + 1400 * a * a;
        const r = (10 + hash(`sr${i}`) * 22) * s * (1 - a / 1.8);
        return <ellipse key={i} cx={px} cy={py} rx={r} ry={r * 1.25} fill={c} opacity={0.9 * (1 - a / 1.6)} />;
      })}
      <ellipse cx={x} cy={y} rx={(200 + a * 500) * s} ry={(40 + a * 60) * s} fill="none" stroke="#fff" strokeWidth={12 * (1 - a / 1.6)} opacity={1 - a / 1.6} />
    </g>
  );
}

/** Окно с небом. */
export function Window({ x, y, w, h, sky = ['#ffe3a3', '#ffb46b'], frame = '#f4ede2' }: { x: number; y: number; w: number; h: number; sky?: [string, string]; frame?: string }) {
  const id = `win${x}${y}`;
  return (
    <g>
      <defs>
        <LinGrad id={id} stops={[[0, sky[0]], [1, sky[1]]]} />
      </defs>
      <rect x={x} y={y} width={w} height={h} fill={`url(#${id})`} stroke={frame} strokeWidth={22} />
      <path d={`M ${x + w / 2} ${y} L ${x + w / 2} ${y + h} M ${x} ${y + h * 0.45} L ${x + w} ${y + h * 0.45}`} stroke={frame} strokeWidth={14} />
    </g>
  );
}

/** Монитор с таймлайном монтажки (обобщённый интерфейс, без бренда). */
export function TimelineUI({ x, y, w, h, t, cursorX = 0.5, nudge = 0, night = 1 }: { x: number; y: number; w: number; h: number; t: number; cursorX?: number; nudge?: number; night?: number }) {
  const tracks = [
    { c: '#4C7DF0', y: 0.56 },
    { c: '#9B5DE5', y: 0.66 },
    { c: '#F15BB5', y: 0.76 },
    { c: '#00BBF9', y: 0.86 },
  ];
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx={18} fill="#14161c" stroke="#2c303a" strokeWidth={8} />
      <rect x={24} y={24} width={w * 0.56} height={h * 0.42} rx={8} fill="#0b0c10" />
      <rect x={w * 0.62} y={24} width={w * 0.34} height={h * 0.42} rx={8} fill="#1b1e26" />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect key={i} x={w * 0.64} y={40 + i * 34} width={w * (0.18 + hash(`l${i}`) * 0.1)} height={14} rx={7} fill="#2d323d" />
      ))}
      <rect x={24 + w * 0.2} y={24 + h * 0.3} width={w * 0.16} height={h * 0.07} rx={6} fill="#fff" opacity={0.9} transform={`translate(${nudge} 0)`} />
      {tracks.map((tr, i) => (
        <g key={i}>
          {Array.from({ length: 7 }, (_, k) => (
            <rect key={k} x={24 + k * (w / 7.4) + hash(`c${i}${k}`) * 20} y={h * tr.y} width={w / 7.4 - 14} height={h * 0.07} rx={6} fill={tr.c} opacity={0.85} />
          ))}
        </g>
      ))}
      <rect x={24 + cursorX * (w - 48)} y={h * 0.5} width={5} height={h * 0.46} fill="#ff4d4d" />
      <rect x={24} y={h * 0.5} width={w - 48} height={4} fill="#3a3f4b" />
      {night > 0 && <rect width={w} height={h} rx={18} fill="#6fa8ff" opacity={0.05 * night} />}
    </g>
  );
}

/** Шкала времени-цифровые часы. */
export function Clock({ x, y, text, s = 1, c = '#ff5b5b' }: { x: number; y: number; text: string; s?: number; c?: string }) {
  return (
    <text x={x} y={y} fontFamily="Montserrat" fontWeight={800} fontSize={64 * s} fill={c} style={{ letterSpacing: 4 }}>
      {text}
    </text>
  );
}

export function Label({ x, y, text, size = 48, c = '#fff', anchor = 'middle', weight = 800, o = 1, stroke }: { x: number; y: number; text: string; size?: number; c?: string; anchor?: 'start' | 'middle' | 'end'; weight?: number; o?: number; stroke?: string }) {
  return (
    <text x={x} y={y} fontFamily="Montserrat" fontWeight={weight} fontSize={size} fill={c} textAnchor={anchor} opacity={o} stroke={stroke} strokeWidth={stroke ? size * 0.12 : 0} paintOrder="stroke" strokeLinejoin="round">
      {text}
    </text>
  );
}

/** Лапы массажиста / официанта — крупные «чужие» руки. */
export function BigPaw({ x, y, rot = 0, s = 1, sleeve = '#f4f1ea', fur = '#c9a27e' }: { x: number; y: number; rot?: number; s?: number; sleeve?: string; fur?: string }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <rect x={-46} y={0} width={92} height={420} rx={40} fill={sleeve} {...ln} />
      <ellipse cx={0} cy={-10} rx={56} ry={52} fill={fur} {...ln} />
      {[-30, -10, 10, 30].map((xx) => (
        <ellipse key={xx} cx={xx} cy={-52} rx={13} ry={20} fill={fur} {...lt} />
      ))}
    </g>
  );
}

/** Пузырь-комментарий в стиле соцсетей с кодовым словом. */
export function CommentBubble({ x, y, k, word = 'Сервис', s = 1 }: { x: number; y: number; k: number; word?: string; s?: number }) {
  if (k <= 0) return null;
  return (
    <g transform={`translate(${x} ${y}) scale(${k * s})`}>
      <rect x={-300} y={-80} width={600} height={160} rx={80} fill="#fff" stroke="#111" strokeWidth={8} />
      <path d="M -200 70 L -240 140 L -150 78 Z" fill="#fff" stroke="#111" strokeWidth={8} strokeLinejoin="round" />
      <rect x={-200} y={-70} width={400} height={20} fill="#fff" />
      <circle cx={-220} cy={0} r={46} fill="#C8232C" />
      <path d="M -240 -8 l 14 14 l 26 -30" stroke="#fff" strokeWidth={12} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <text x={40} y={22} fontFamily="Montserrat" fontWeight={800} fontSize={72} textAnchor="middle" fill="#111">
        {word}
      </text>
    </g>
  );
}

/** Огонь-свечи. */
export function Candle({ x, y, t, s = 1 }: { x: number; y: number; t: number; s?: number }) {
  const fl = 1 + noise(t * 9, x) * 0.12;
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <circle cx={0} cy={-140} r={140} fill="#ffb347" opacity={0.18} />
      <rect x={-18} y={-90} width={36} height={90} rx={6} fill="#fbf3dc" {...lt} />
      <path d={`M 0 ${-150 * fl} C 18 -120 16 -96 0 -92 C -16 -96 -18 -120 0 ${-150 * fl} Z`} fill="#ffcc4d" />
      <path d={`M 0 ${-126 * fl} C 8 -112 7 -100 0 -98 C -7 -100 -8 -112 0 ${-126 * fl} Z`} fill="#fff6d6" />
    </g>
  );
}

export { P, W };
