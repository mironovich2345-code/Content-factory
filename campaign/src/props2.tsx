import React from 'react';
import { staticFile } from 'remotion';
import { clamp, ease, hash, kf, ln, lt, noise, P } from './kit.js';
import { BigPaw, Label } from './scenes.js';

/** Равномерный псевдослучайный 0…1 (hash на похожих строках кучкуется). */
export const rnd = (i: number, k = 0) => {
  const v = Math.sin(i * 127.1 + k * 311.7 + 4.3) * 43758.5453;
  return v - Math.floor(v);
};

// ------------------------------------------------------------------ телефон с настоящим интерфейсом «Автомонтаж»

/** Экран 375×760 css → 600×1216 в координатах сцены. frames: [время, файл]; taps: [время, x, y] в координатах css. */
export function ServicePhone({ t, frames, taps = [], x = 540, y = 960, s = 1, rot = 0 }: { t: number; frames: [number, string][]; taps?: [number, number, number][]; x?: number; y?: number; s?: number; rot?: number }) {
  const K = 1.6;
  let i = 0;
  frames.forEach((f, k) => {
    if (f[0] <= t) i = k;
  });
  const k = i === 0 ? 1 : clamp((t - frames[i]![0]) / 0.14);
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <rect x={-328} y={-636} width={656} height={1272} rx={76} fill="#07090d" stroke="#3a4150" strokeWidth={8} />
      <defs>
        <clipPath id="svcclip">
          <rect x={-300} y={-608} width={600} height={1216} rx={52} />
        </clipPath>
      </defs>
      <g clipPath="url(#svcclip)">
        <rect x={-300} y={-608} width={600} height={1216} fill="#0B131D" />
        {i > 0 && k < 1 && <image href={staticFile(frames[i - 1]![1])} x={-300} y={-608} width={600} height={1216} />}
        <image href={staticFile(frames[i]![1])} x={-300} y={-608} width={600} height={1216} opacity={k} />
      </g>
      <rect x={-70} y={-600} width={140} height={26} rx={13} fill="#07090d" />
      {taps.map(([tt, cx, cy], n) => {
        const a = t - tt;
        if (a < -0.4 || a > 0.45) return null;
        const px = -300 + cx * K;
        const py = -608 + cy * K;
        const come = kf(a, [[-0.4, 1], [-0.05, 0], [0.15, 0], [0.45, 1]]);
        return (
          <g key={n}>
            {a > 0 && <circle cx={px} cy={py} r={30 + a * 260} fill="none" stroke="#C8EE6E" strokeWidth={14 * (1 - a / 0.45)} opacity={1 - a / 0.45} />}
            <BigPaw x={px + 30 + come * 260} y={py + 60 + come * 900} rot={-14} s={1.05 - (Math.abs(a) < 0.07 ? 0.08 : 0)} sleeve="#1c1c1c" fur="#8f8f8f" />
          </g>
        );
      })}
    </g>
  );
}

/** Стандартный путь по сервису: выбрать видео → смонтировать → этапы → ролик готов. */
export function uiPath(done: string, d: number): { frames: [number, string][]; taps: [number, number, number][] } {
  const u = d / 3.6;
  const f = (n: string) => `campaign/ui/${n}.png`;
  return {
    frames: [
      [0, f('make')],
      [0.62 * u, f('file')],
      [1.32 * u, f('step2')],
      [1.62 * u, f('step3')],
      [1.92 * u, f('step4')],
      [2.22 * u, f('step5')],
      [2.55 * u, f(done)],
    ],
    taps: [
      [0.55 * u, 120, 235],
      [1.25 * u, 190, 640],
    ],
  };
}

// ------------------------------------------------------------------ Геннадий: борода, шапочка, венок и пр. (координаты головы)

/** Седая борода, g: 0 — нет, 1 — по пояс. */
export function Beard({ g, t = 0, talk = 0 }: { g: number; t?: number; talk?: number }) {
  if (g <= 0.02) return null;
  const sway = noise(t * 0.9, 5) * 10 * g;
  const L = -735 + g * 300 + talk * 6;
  const w = 96 + g * 34;
  return (
    <g opacity={clamp(g * 8)}>
      <path
        d={`M ${-112} ${-812} C ${-100} ${-776} ${-60} ${-768} 0 ${-760 + talk * 8} C 60 ${-768} 100 ${-776} 112 ${-812} C ${w + 20} ${-760} ${w} ${L - 120} ${46 + sway} ${L - 30} Q ${24 + sway} ${L - 50} ${sway} ${L + 20} Q ${-24 + sway} ${L - 50} ${-46 + sway} ${L - 30} C ${-w} ${L - 120} ${-w - 20} ${-760} ${-112} ${-812} Z`}
        fill="#dcdcd8" {...ln}
      />
      {[-58, -22, 18, 54].map((x, i) => (
        <path key={i} d={`M ${x} ${-744} Q ${x * 1.1 + 8} ${(L - 744) / 2} ${x * 0.6 + sway} ${L - 60}`} stroke="#b4b4b0" strokeWidth={6} fill="none" strokeLinecap="round" opacity={clamp((g - 0.2) * 3)} />
      ))}
      {[-1, 1].map((sd) => (
        <path key={sd} d={`M ${sd * 8} -808 Q ${sd * 50} ${-826} ${sd * (70 + g * 20)} ${-792 + g * 10} Q ${sd * 44} ${-794} ${sd * 8} -808 Z`} fill="#ecece8" {...lt} />
      ))}
    </g>
  );
}

export function Mortarboard({ t = 0 }: { t?: number }) {
  const sw = noise(t * 2, 3) * 12;
  return (
    <g>
      <path d="M -104 -960 L -96 -906 Q 0 -930 96 -906 L 104 -960 Z" fill="#20242e" {...ln} />
      <path d="M 0 -1040 L 190 -978 L 0 -930 L -190 -978 Z" fill="#2c3240" {...ln} />
      <path d={`M 0 -986 L 150 -966 L ${152 + sw} -890`} stroke="#E8B93C" strokeWidth={8} fill="none" />
      <circle cx={152 + sw} cy={-884} r={13} fill="#E8B93C" {...lt} />
    </g>
  );
}

export function Beret({ c = '#C8232C' }: { c?: string }) {
  return (
    <g>
      <path d="M -120 -930 C -170 -1010 -40 -1040 40 -1026 C 140 -1016 160 -950 116 -926 C 40 -950 -50 -950 -120 -930 Z" fill={c} {...ln} />
      <path d="M 10 -1030 L 18 -1056" {...ln} />
    </g>
  );
}

export function RoundGlasses() {
  return (
    <g fill="none" {...ln}>
      <circle cx={-52} cy={-864} r={42} />
      <circle cx={52} cy={-864} r={42} />
      <path d="M -10 -868 Q 0 -876 10 -868" />
    </g>
  );
}

// ------------------------------------------------------------------ предметы

export function Bouquet() {
  return (
    <g transform="translate(0 -20)">
      <path d="M -40 -30 L 0 110 L 40 -30 Z" fill="#f4efe6" {...lt} />
      {[[-44, -60], [0, -86], [44, -60], [-22, -36], [24, -34]].map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r={27} fill={i % 2 ? '#C8232C' : '#f7f2ea'} {...lt} />
          <circle cx={x} cy={y} r={9} fill={i % 2 ? '#7a141a' : '#e7c667'} />
        </g>
      ))}
    </g>
  );
}

export function StudioCamera({ x, y, s = 1, rec = 0, flip = false }: { x: number; y: number; s?: number; rec?: number; flip?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <path d="M 0 60 L -110 560 M 0 60 L 110 560 M 0 60 L 0 580" stroke="#23262e" strokeWidth={18} strokeLinecap="round" />
      <rect x={-110} y={-80} width={220} height={150} rx={22} fill="#2b2f38" {...ln} />
      <rect x={-60} y={-116} width={90} height={42} rx={10} fill="#1c1f26" {...ln} />
      <circle cx={-30} cy={-4} r={62} fill="#14161b" {...ln} />
      <circle cx={-30} cy={-4} r={38} fill="#31507a" />
      <circle cx={-44} cy={-20} r={12} fill="#cfe6ff" />
      <circle cx={80} cy={-48} r={12} fill={rec > 0.5 ? '#ff3b3b' : '#5a1515'} />
    </g>
  );
}

export function Softbox({ x, y, s = 1, on = 0, flip = false }: { x: number; y: number; s?: number; on?: number; flip?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <path d="M 0 60 L 0 900 M 0 860 L -90 960 M 0 860 L 90 960" stroke="#23262e" strokeWidth={16} strokeLinecap="round" />
      <g transform="rotate(14)">
        {on > 0 && <circle r={420} fill="#fff3cf" opacity={0.22 * on} />}
        <path d="M -130 -170 L 130 -170 L 130 170 L -130 170 Z" fill={on > 0.5 ? '#fffbe9' : '#777a80'} {...ln} strokeWidth={14} />
        <path d="M 0 -170 L 0 170 M -130 0 L 130 0" stroke="#000" strokeOpacity={0.12} strokeWidth={6} />
      </g>
    </g>
  );
}

/** Монитор спиной к зрителю (светит на героя). */
export function MonitorBack({ x, y, s = 1, glow = 1 }: { x: number; y: number; s?: number; glow?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse cx={0} cy={-150} rx={330} ry={220} fill="#7db4ff" opacity={0.16 * glow} />
      <rect x={-30} y={-40} width={60} height={60} fill="#2a2e38" {...lt} />
      <rect x={-90} y={8} width={180} height={18} rx={8} fill="#2a2e38" {...lt} />
      <rect x={-210} y={-270} width={420} height={236} rx={18} fill="#1a1d25" {...ln} />
      <circle cx={0} cy={-152} r={20} fill="#2f3542" />
    </g>
  );
}

/** Окно, за которым меняются день/ночь и времена года. k: 0…1 — четыре сезона. */
export function SeasonWindow({ x, y, w, h, k, t }: { x: number; y: number; w: number; h: number; k: number; t: number }) {
  const q = Math.min(3.999, k * 4);
  const si = Math.floor(q);
  const u = q - si;
  const night = clamp(Math.abs(u - 0.5) * 3.2 - 0.7);
  const S = [
    { sky: '#8fd0ff', hill: '#69b85a', tree: '#4f9c46', part: '' },
    { sky: '#ffd29b', hill: '#c98f43', tree: '#df7f2b', part: '#e8892f' },
    { sky: '#cfe0f2', hill: '#f3f7fb', tree: '#b9c6d2', part: '#ffffff' },
    { sky: '#bfe6ff', hill: '#8ecf74', tree: '#f3a9c4', part: '#f8c4d8' },
  ][si]!;
  const id = `sw${x}`;
  const sunA = Math.PI * (1 - u);
  return (
    <g>
      <defs>
        <clipPath id={id}>
          <rect x={x} y={y} width={w} height={h} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id})`}>
        <rect x={x} y={y} width={w} height={h} fill={S.sky} />
        <circle cx={x + w / 2 + Math.cos(sunA) * w * 0.55} cy={y + h * 0.75 - Math.sin(sunA) * h * 0.6} r={44} fill="#ffe27a" />
        <path d={`M ${x} ${y + h * 0.78} Q ${x + w * 0.5} ${y + h * 0.6} ${x + w} ${y + h * 0.76} L ${x + w} ${y + h} L ${x} ${y + h} Z`} fill={S.hill} />
        <rect x={x + w * 0.68} y={y + h * 0.5} width={16} height={h * 0.24} fill="#6b4a2f" />
        <circle cx={x + w * 0.68 + 8} cy={y + h * 0.44} r={64} fill={S.tree} />
        {S.part &&
          Array.from({ length: 26 }, (_, i) => (
            <circle key={i} cx={x + ((rnd(i, 1) * w + t * 120 + noise(t * 2, i) * 20) % w)} cy={y + ((rnd(i, 2) * h + t * (260 + rnd(i, 3) * 200)) % h)} r={5 + rnd(i, 4) * 5} fill={S.part} />
          ))}
        <rect x={x} y={y} width={w} height={h} fill="#0a1238" opacity={night * 0.85} />
        {night > 0.4 && [0.15, 0.3, 0.5, 0.75, 0.88].map((a, i) => <circle key={i} cx={x + w * a} cy={y + h * (0.1 + hash(`s${i}`) * 0.3)} r={5} fill="#fff" opacity={night} />)}
      </g>
      <rect x={x} y={y} width={w} height={h} fill="none" stroke="#efe6d6" strokeWidth={24} />
      <path d={`M ${x + w / 2} ${y} L ${x + w / 2} ${y + h}`} stroke="#efe6d6" strokeWidth={14} />
      <rect x={x - 30} y={y + h} width={w + 60} height={26} rx={8} fill="#e0d4bf" />
    </g>
  );
}

export function Cobweb({ x, y, s = 1, o = 1, flip = false }: { x: number; y: number; s?: number; o?: number; flip?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`} opacity={o} stroke="#fff" strokeOpacity={0.65} strokeWidth={4} fill="none">
      <path d="M 0 0 L 240 20 M 0 0 L 200 120 M 0 0 L 110 210 M 0 0 L 10 240" />
      <path d="M 80 7 Q 66 28 68 41 Q 48 52 38 72 Q 20 70 4 80 M 160 14 Q 134 48 136 82 Q 96 98 74 142 Q 40 138 7 162" />
    </g>
  );
}

// ------------------------------------------------------------------ Тренд: живой огонёк. stage: 0 — младенец, 1 — звезда, 2 — старик

export function Trend({ x, y, s = 1, t, stage = 1, gray = 0, mouth = 0.5, uid = 'tr' }: { x: number; y: number; s?: number; t: number; stage?: 0 | 1 | 2; gray?: number; mouth?: number; uid?: string }) {
  const fl = noise(t * 5, 2) * 10;
  const bounce = stage === 1 ? Math.abs(Math.sin(t * 7)) * 34 : stage === 0 ? Math.abs(Math.sin(t * 5)) * 10 : 0;
  const tilt = stage === 1 ? Math.sin(t * 7) * 9 : stage === 2 ? 7 + Math.sin(t * 14) * 1.5 : 0;
  const col = gray > 0 ? '#9a9a9a' : stage === 2 ? '#b98a72' : '#FF7A1A';
  const col2 = gray > 0 ? '#cfcfcf' : stage === 2 ? '#d9bfae' : '#FFD23F';
  const arm = stage === 1 ? Math.sin(t * 7) * 50 : 0;
  return (
    <g transform={`translate(${x} ${y - bounce * s}) scale(${s}) rotate(${tilt})`}>
      {stage === 1 && gray === 0 && <circle cx={0} cy={-150} r={260} fill="#ff9a2e" opacity={0.18} />}
      <path d="M -40 -20 L -46 30 M 40 -20 L 46 30" {...ln} strokeWidth={14} />
      <path d={`M -92 -120 L ${-160} ${-120 - arm} M 92 -120 L ${160} ${-120 + arm}`} {...ln} strokeWidth={14} fill="none" />
      <path d={`M 0 ${-370 + fl} C 30 -290 120 -250 118 -130 C 116 -40 60 0 0 0 C -60 0 -116 -40 -118 -130 C -118 -200 -80 -220 -70 -290 C -40 -270 -20 -300 0 ${-370 + fl} Z`} fill={col} {...ln} />
      <path d={`M 4 ${-240 + fl * 0.6} C 30 -190 78 -170 76 -100 C 74 -44 40 -16 0 -16 C -40 -16 -76 -44 -76 -100 C -76 -150 -30 -170 4 ${-240 + fl * 0.6} Z`} fill={col2} />
      {stage === 1 && gray === 0 ? (
        <g>
          <rect x={-74} y={-158} width={62} height={42} rx={14} fill="#111" />
          <rect x={12} y={-158} width={62} height={42} rx={14} fill="#111" />
          <path d="M -14 -146 L 14 -146" stroke="#111" strokeWidth={8} />
          <path d="M -60 -146 L -44 -146 M 26 -146 L 42 -146" stroke="#fff" strokeWidth={6} strokeLinecap="round" />
        </g>
      ) : (
        [-1, 1].map((sd) => (
          <g key={sd}>
            <circle cx={sd * 36} cy={-134} r={stage === 0 ? 26 : 20} fill="#fff" {...lt} />
            <circle cx={sd * 36 + 3} cy={-130} r={stage === 0 ? 15 : 8} fill="#111" />
            {stage === 0 && <circle cx={sd * 36 + 8} cy={-136} r={5} fill="#fff" />}
            {stage === 2 && <path d={`M ${sd * 36 - 24} -142 L ${sd * 36 + 24} -138`} {...lt} strokeWidth={9} />}
          </g>
        ))
      )}
      {stage === 0 ? (
        <g transform="translate(0 -84)">
          <ellipse rx={30} ry={18} fill="#7fd0ff" {...lt} />
          <circle r={12} fill="#fff" {...lt} />
        </g>
      ) : stage === 1 ? (
        <path d={`M -34 -92 Q 0 ${-60 + mouth * 26} 34 -92 Z`} fill="#7a1d10" {...lt} />
      ) : (
        <path d="M -24 -74 Q 0 -94 24 -74" fill="none" {...lt} strokeWidth={7} />
      )}
      {stage === 2 && gray === 0 && (
        <g>
          <path d="M -50 -90 Q 0 -20 50 -90 Q 40 40 0 60 Q -40 40 -50 -90 Z" fill="#eee" {...lt} />
          <path d="M 160 -130 L 176 40 M 160 -130 q 26 -30 44 -4" {...ln} stroke="#6b4a2f" strokeWidth={14} fill="none" />
        </g>
      )}
      {uid === 'never' && <circle r={1} />}
    </g>
  );
}

export function Tombstone({ x, y, s = 1, t }: { x: number; y: number; s?: number; t: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -210 0 L -210 -430 Q -210 -600 0 -600 Q 210 -600 210 -430 L 210 0 Z" fill="#8d929c" {...ln} />
      <path d="M -180 0 L -180 -424 Q -180 -570 0 -570 Q 180 -570 180 -424 L 180 0" fill="none" stroke="#a9aeb8" strokeWidth={8} />
      <circle cx={0} cy={-430} r={96} fill="#e9e5da" {...lt} />
      <g transform="translate(0 -362)">
        <Trend x={0} y={0} s={0.36} t={t * 0.2} stage={1} gray={1} />
      </g>
      <Label x={0} y={-236} text="ТРЕНД" size={84} c="#2b2f38" />
      <Label x={0} y={-160} text="вт — чт" size={56} c="#2b2f38" weight={600} />
      <Label x={0} y={-80} text="не дождался монтажа" size={31} c="#2b2f38" weight={600} />
      <ellipse cx={0} cy={6} rx={270} ry={34} fill="#3c4a35" />
    </g>
  );
}

export function Rain({ t, o = 0.5 }: { t: number; o?: number }) {
  return (
    <g opacity={o} stroke="#cfe0f2" strokeWidth={4} strokeLinecap="round">
      {Array.from({ length: 70 }, (_, i) => {
        const x = rnd(i, 5) * 1500 - 200;
        const y = ((rnd(i, 6) * 2300 + t * (1700 + rnd(i, 7) * 700)) % 2300) - 200;
        return <path key={i} d={`M ${x} ${y} l -14 70`} />;
      })}
    </g>
  );
}

export function Umbrella({ c = '#15171d' }: { c?: string }) {
  return (
    <g transform="translate(0 -10)">
      <path d="M 0 40 L 0 -360" stroke="#5a4433" strokeWidth={14} strokeLinecap="round" />
      <path d="M -250 -330 Q -230 -560 0 -570 Q 230 -560 250 -330 Q 200 -370 166 -330 Q 120 -370 84 -330 Q 40 -370 0 -330 Q -40 -370 -84 -330 Q -120 -370 -166 -330 Q -200 -370 -250 -330 Z" fill={c} {...ln} />
    </g>
  );
}

/** Счёт за работу. */
export function Invoice({ who, x = 0, y = 0, s = 1, rot = 0 }: { who: string; x?: number; y?: number; s?: number; rot?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      <rect x={-130} y={-180} width={260} height={360} rx={8} fill="#fffdf6" {...ln} />
      <Label x={0} y={-112} text="СЧЁТ" size={56} c="#C8232C" />
      <Label x={0} y={-62} text={who} size={30} c="#333" weight={700} />
      {[-24, 8, 40, 72].map((yy, i) => (
        <rect key={yy} x={-100} y={yy} width={[200, 170, 190, 120][i]} height={12} rx={6} fill="#cfcabd" />
      ))}
      <rect x={-100} y={108} width={200} height={44} rx={10} fill="#C8232C" />
      <Label x={0} y={141} text="К ОПЛАТЕ" size={30} c="#fff" />
    </g>
  );
}

export function Moth({ x, y, s = 1, t, rot = 0 }: { x: number; y: number; s?: number; t: number; rot?: number }) {
  const f = 0.35 + 0.65 * Math.abs(Math.sin(t * 22));
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
      {[-1, 1].map((sd) => (
        <g key={sd} transform={`scale(${sd * f} 1)`}>
          <path d="M 6 -10 C 60 -110 150 -90 130 -20 C 120 14 60 20 6 6 Z" fill="#cdb894" {...lt} />
          <path d="M 6 6 C 60 16 110 40 84 84 C 60 104 20 60 6 26 Z" fill="#b59f79" {...lt} />
          <circle cx={90} cy={-42} r={17} fill="#7e6a4b" />
        </g>
      ))}
      <ellipse rx={18} ry={52} fill="#8d7858" {...lt} />
      <circle cy={-56} r={27} fill="#a68f6b" {...lt} />
      {[-1, 1].map((sd) => (
        <g key={sd}>
          <circle cx={sd * 11} cy={-60} r={10} fill="#fff" {...lt} strokeWidth={4} />
          <circle cx={sd * 11} cy={-58} r={5} fill="#111" />
          <path d={`M ${sd * 8} -80 q ${sd * 14} -30 ${sd * 34} -30`} {...lt} fill="none" />
        </g>
      ))}
      <path d="M -8 -44 q 8 -8 16 0" {...lt} strokeWidth={4} fill="none" />
      <g transform="translate(34 44)">
        <rect x={-6} y={0} width={60} height={42} rx={7} fill="#8E4B26" {...lt} />
        <path d="M 14 0 q 10 -16 22 0" {...lt} fill="none" />
      </g>
    </g>
  );
}

/** Кошелёк анфас; open 0…1. */
export function Wallet({ x, y, s = 1, open = 0 }: { x: number; y: number; s?: number; open?: number }) {
  const o = ease.io(open);
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d={`M -230 -120 L 230 -120 L ${230 - o * 14} ${-120 - o * 150} L ${-230 + o * 14} ${-120 - o * 150} Z`} fill="#6b3218" {...ln} />
      {o > 0.2 && <path d={`M -200 -120 L 200 -120 L ${192} ${-120 - o * 118} L ${-192} ${-120 - o * 118} Z`} fill="#2a130a" />}
      <rect x={-240} y={-130} width={480} height={290} rx={36} fill="#8a4522" {...ln} />
      <path d="M -214 -100 L 214 -100 M -214 132 L 214 132" stroke="#c98a5c" strokeWidth={5} strokeDasharray="18 12" />
      <rect x={-46} y={-20} width={92} height={62} rx={14} fill="#e2c26a" {...lt} />
    </g>
  );
}

export function Counter({ x, y, label, value, s = 1, c = '#3ff2a0', bump = 0 }: { x: number; y: number; label: string; value: string; s?: number; c?: string; bump?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s * (1 + bump * 0.12)})`}>
      <rect x={-230} y={-120} width={460} height={240} rx={28} fill="#10141c" {...ln} stroke="#2c3444" />
      <Label x={0} y={-50} text={label} size={42} c="#9fb0c8" weight={700} />
      <Label x={0} y={82} text={value} size={value.length > 4 ? 100 : 136} c={c} />
    </g>
  );
}

export function Laptop({ s = 1, label }: { s?: number; label: string }) {
  return (
    <g transform={`scale(${s})`}>
      <rect x={-170} y={-200} width={340} height={210} rx={16} fill="#1b1e26" {...ln} />
      <rect x={-150} y={-182} width={300} height={172} rx={8} fill="#2fb36b" />
      <Label x={0} y={-76} text={label} size={58} c="#fff" />
      <rect x={-200} y={8} width={400} height={26} rx={10} fill="#9aa3b2" {...lt} />
    </g>
  );
}

/** Рамка видоискателя поверх кадра. */
export function Viewfinder({ t, sec }: { t: number; sec: string }) {
  const c = (x: number, y: number, a: number, b: number) => <path d={`M ${x + a * 110} ${y} L ${x} ${y} L ${x} ${y + b * 110}`} stroke="#fff" strokeWidth={9} fill="none" />;
  return (
    <g>
      {c(70, 250, 1, 1)}
      {c(1010, 250, -1, 1)}
      {c(70, 1700, 1, -1)}
      {c(1010, 1700, -1, -1)}
      {Math.sin(t * 9) > -0.4 && <circle cx={130} cy={320} r={20} fill="#ff2d2d" />}
      <Label x={168} y={338} text="REC" size={52} c="#fff" anchor="start" stroke="#111" />
      <Label x={950} y={338} text={sec} size={52} c="#fff" anchor="end" stroke="#111" />
    </g>
  );
}

export function Confetti({ t, n = 60 }: { t: number; n?: number }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const x = rnd(i, 8) * 1200 - 60 + noise(t * 2, i) * 40;
        const y = -300 - rnd(i, 9) * 900 + t * (700 + rnd(i, 10) * 500);
        return <rect key={i} x={x} y={y} width={22} height={14} fill={['#C8232C', '#FFD23F', '#3ff2ff', '#C8EE6E', '#fff'][i % 5]} transform={`rotate(${t * 300 + i * 40} ${x} ${y})`} />;
      })}
    </g>
  );
}

export { P };
