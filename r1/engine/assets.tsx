// Библиотека векторных ассетов (бесплатная замена сгенерированным, пока нет ключа генерации).
// Один рендерер на все предметы: ассет — это функция «состояние → SVG» в локальных координатах,
// начало координат у предмета — середина основания. У слоёв окружения — левый верхний угол мира.
import React from 'react';

const OL = '#3b2417'; const OW = 5;
type AssetFn = (p: { state: string; t: number; w: number; h: number }) => React.ReactNode;

const stroke = { stroke: OL, strokeWidth: OW, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

// ---------- предметы ----------
const cup: AssetFn = ({ state, t }) => (
  <g>
    <path d="M-30 -70 L30 -70 L25 0 L-25 0 Z" fill="#f3efe6" {...stroke} />
    <path d="M28 -55 Q55 -52 52 -32 Q49 -16 24 -18" fill="none" {...stroke} />
    <path d="M-26 -60 L26 -60 L24 -44 L-24 -44 Z" fill="#a4643a" />
    <rect x={-27} y={-36} width={54} height={12} fill="#e26d3d" />
    {state !== 'cold' ? [0, 1, 2].map((i) => { const ph = (t * 0.9 + i * 0.33) % 1; return <path key={i} d={`M${-12 + i * 12} ${-82 - ph * 40} q10 -12 0 -24 q-10 -12 0 -24`} fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" opacity={0.75 * Math.sin(ph * Math.PI)} />; }) : null}
  </g>
);

const laptop: AssetFn = ({ state, t }) => {
  const open = state !== 'closed';
  return (
    <g>
      {open ? <g>
        <path d="M-150 -12 L-130 -200 L130 -200 L150 -12 Z" fill="#c9ced6" {...stroke} />
        <path d="M-132 -26 L-116 -186 L116 -186 L132 -26 Z" fill={state === 'glow' ? '#2b3a55' : '#1e2633'} />
        {state === 'glow' ? <g opacity={0.9}>
          <rect x={-90} y={-160} width={120} height={14} rx={7} fill="#f6c453" />
          <rect x={-90} y={-132} width={170} height={10} rx={5} fill="#7fd1c7" opacity={0.8} />
          <rect x={-90} y={-112} width={Math.min(170, 40 + ((t * 120) % 170))} height={10} rx={5} fill="#7fd1c7" opacity={0.8} />
          <rect x={-90} y={-92} width={110} height={10} rx={5} fill="#e98a5d" opacity={0.8} />
        </g> : null}
        <circle cx={0} cy={-102} r={20} fill="#f3e9d8" opacity={0.95} />
        <path d="M-8 -102 l6 6 l12 -14" stroke="#e26d3d" strokeWidth={5} fill="none" strokeLinecap="round" />
      </g> : null}
      <path d="M-175 0 L175 0 L160 -14 L-160 -14 Z" fill="#b5bcc6" {...stroke} />
    </g>
  );
};

const lamp: AssetFn = ({ state }) => (
  <g>
    {state === 'on' ? <path d="M-40 -290 L-200 40 L200 40 L40 -290 Z" fill="#ffd98a" opacity={0.16} /> : null}
    <ellipse cx={0} cy={-4} rx={60} ry={14} fill="#2f5d62" {...stroke} />
    <path d="M0 -10 L-30 -200 L20 -270" fill="none" stroke={OL} strokeWidth={14} strokeLinecap="round" />
    <path d="M0 -10 L-30 -200 L20 -270" fill="none" stroke="#2f5d62" strokeWidth={6} strokeLinecap="round" />
    <path d="M-10 -300 L70 -250 L40 -210 L-40 -260 Z" fill="#e26d3d" {...stroke} />
    {state === 'on' ? <ellipse cx={20} cy={-232} rx={22} ry={10} fill="#fff4cf" /> : null}
  </g>
);

const plant: AssetFn = ({ t }) => {
  const sway = Math.sin(t * 1.3) * 3;
  return (
    <g>
      <g transform={`rotate(${sway} 0 -120)`}>
        {[-60, -25, 10, 45, 75].map((a, i) => <path key={i} d={`M0 -120 Q${a * 1.6} ${-260 - i * 25} ${a * 2.6} ${-330 + (i % 2) * 60} Q${a * 0.8} ${-230} 0 -120`} fill={i % 2 ? '#3f8f6a' : '#2e7356'} {...stroke} strokeWidth={4} />)}
      </g>
      <path d="M-70 -130 L70 -130 L55 0 L-55 0 Z" fill="#d9774a" {...stroke} />
      <rect x={-78} y={-142} width={156} height={24} rx={8} fill="#c4643b" {...stroke} />
    </g>
  );
};

const desk: AssetFn = () => (
  <g>
    <rect x={-330} y={-330} width={660} height={36} rx={10} fill="#a5683f" {...stroke} />
    <rect x={-300} y={-294} width={40} height={294} fill="#7f4d2d" {...stroke} />
    <rect x={260} y={-294} width={40} height={294} fill="#7f4d2d" {...stroke} />
    <rect x={120} y={-294} width={150} height={120} rx={6} fill="#93603a" {...stroke} />
    <circle cx={195} cy={-234} r={7} fill={OL} />
  </g>
);

const chair: AssetFn = () => (
  <g>
    <rect x={-95} y={-430} width={190} height={190} rx={40} fill="#2f6f6a" {...stroke} />
    <rect x={-110} y={-260} width={220} height={50} rx={20} fill="#3b8580" {...stroke} />
    <path d="M0 -210 L0 -60 M-90 -10 L0 -60 L90 -10" stroke={OL} strokeWidth={12} fill="none" strokeLinecap="round" />
  </g>
);

const notebook: AssetFn = () => (
  <g>
    <path d="M-60 0 L60 0 L70 -18 L-50 -18 Z" fill="#f6c453" {...stroke} strokeWidth={4} />
    <path d="M-40 -9 L50 -9" stroke={OL} strokeWidth={3} />
  </g>
);

const phone: AssetFn = () => <g>
 <rect x={-84} y={-308} width={168} height={308} rx={21} fill="#07152c" stroke="#b6c4e4" strokeWidth={4}/>
 <rect x={-76} y={-288} width={152} height={270} rx={5} fill="#15213b"/>
 <rect x={-16} y={-300} width={32} height={5} rx={2} fill="#536682"/>
 <rect x={-22} y={-12} width={44} height={4} rx={2} fill="#ffffff"/>
</g>;
export const PROP_ASSETS: Record<string, AssetFn> = { phone, cup, laptop, lamp, plant, desk, chair, notebook };
/** Точка хвата предмета (локальные координаты ассета): её совмещают с центром кисти. */
export const PROP_GRIP: Record<string, { x: number; y: number }> = { cup: { x: 6, y: -38 }, notebook: { x: 0, y: -9 } };

// ---------- слои окружения «уютная комната ночью» (мир 1440×2560, пол y=2080) ----------
const city = (t: number) => {
  const bld: React.ReactNode[] = []; let x = 0; let i = 0;
  while (x < 1100) { const w = 70 + ((i * 37) % 60); const h = 260 + ((i * 91) % 300); bld.push(<rect key={`b${i}`} x={x} y={900 - h} width={w} height={h} fill={i % 2 ? '#2c2f5a' : '#25284d'} />);
    for (let wy = 900 - h + 20; wy < 880; wy += 34) for (let wx = x + 12; wx < x + w - 14; wx += 24) if (((wx * 7 + wy * 3 + i) % 5) < 2) bld.push(<rect key={`w${i}-${wx}-${wy}`} x={wx} y={wy} width={10} height={14} fill="#f6c453" opacity={0.55 + 0.4 * Math.sin(t * 0.7 + wx * 0.13 + wy)} />);
    x += w + 8; i++; }
  return bld;
};

export const LAYER_ASSETS: Record<string, AssetFn> = {
  'room-sky': ({ t }) => (
    <g>
      <rect x={0} y={0} width={1440} height={2560} fill="#1d1f3f" />
      {Array.from({ length: 40 }, (_, i) => <circle key={i} cx={(i * 211) % 1440} cy={80 + ((i * 137) % 700)} r={i % 3 ? 2.5 : 4} fill="#fff" opacity={0.4 + 0.5 * Math.abs(Math.sin(t * 0.8 + i))} />)}
      <circle cx={1040} cy={360} r={80} fill="#f7e7b4" /><circle cx={1010} cy={340} r={14} fill="#e8d59c" /><circle cx={1065} cy={385} r={10} fill="#e8d59c" />
      <g transform="translate(200 260)">{city(t)}</g>
    </g>
  ),
  'room-wall': () => (
    <g>
      {/* стена с окном (проём прозрачный — в нём виден слой неба/города) */}
      <path d="M0 0 H1440 V2080 H0 Z M180 140 V1180 H1300 V140 Z" fill="#c4633a" fillRule="evenodd" />
      <path d="M0 0 H1440 V2080 H0 Z M180 140 V1180 H1300 V140 Z" fill="url(#wallShade)" fillRule="evenodd" opacity={0.35} />
      <rect x={160} y={120} width={1160} height={1080} rx={10} fill="none" stroke="#f1e3c8" strokeWidth={28} />
      <rect x={160} y={120} width={1160} height={1080} rx={10} fill="none" stroke={OL} strokeWidth={6} />
      <path d="M740 130 V1190 M170 660 H1310" stroke="#f1e3c8" strokeWidth={22} /><path d="M740 130 V1190 M170 660 H1310" stroke={OL} strokeWidth={4} opacity={0.6} />
      <rect x={120} y={1200} width={1240} height={44} rx={10} fill="#f1e3c8" {...stroke} />
      <path d="M60 60 Q120 700 70 1350 L200 1350 Q160 700 150 60 Z" fill="#9b2f2f" {...stroke} />
      <path d="M1380 60 Q1320 700 1370 1350 L1240 1350 Q1280 700 1290 60 Z" fill="#9b2f2f" {...stroke} />
      <rect x={30} y={40} width={1380} height={30} rx={12} fill="#6a3b22" {...stroke} />
      <rect x={0} y={2010} width={1440} height={70} fill="#8f4e2c" />
    </g>
  ),
  'room-floor': () => (
    <g>
      <rect x={0} y={2080} width={1440} height={480} fill="#6b3d25" />
      {[0, 1, 2, 3, 4, 5].map((i) => <path key={i} d={`M0 ${2120 + i * 75} H1440`} stroke="#5a321e" strokeWidth={4} />)}
      <ellipse cx={720} cy={2260} rx={620} ry={120} fill="#d9a441" {...stroke} />
      <ellipse cx={720} cy={2260} rx={540} ry={92} fill="none" stroke="#a8432f" strokeWidth={10} />
    </g>
  ),
  'room-sofa': () => (
    <g transform="translate(250 2080)">
      <rect x={0} y={-330} width={760} height={230} rx={60} fill="#2f6f6a" {...stroke} />
      <rect x={-40} y={-220} width={140} height={200} rx={40} fill="#3b8580" {...stroke} />
      <rect x={660} y={-220} width={140} height={200} rx={40} fill="#3b8580" {...stroke} />
      <rect x={60} y={-170} width={640} height={130} rx={30} fill="#3b8580" {...stroke} />
      <rect x={150} y={-280} width={160} height={120} rx={30} fill="#f6c453" transform="rotate(-8 230 -220)" {...stroke} />
      <rect x={0} y={-40} width={30} height={40} fill={OL} /><rect x={730} y={-40} width={30} height={40} fill={OL} />
    </g>
  ),
  'room-shelf': () => (
    <g transform="translate(1180 1500)">
      <rect x={-120} y={0} width={240} height={26} rx={6} fill="#7f4d2d" {...stroke} />
      {[['#e26d3d', 30, 110], ['#f6c453', 26, 130], ['#2f6f6a', 34, 100], ['#f1e3c8', 24, 120]].map(([c, w, h], i) => <rect key={i} x={-100 + i * 42} y={-Number(h)} width={Number(w)} height={Number(h)} fill={String(c)} {...stroke} strokeWidth={4} />)}
    </g>
  ),
  'room-fg-plant': ({ t }) => <g transform="translate(1330 2560) scale(1.6)">{plant({ state: '', t, w: 0, h: 0 })}</g>,
};

export const SharedDefs: React.FC = () => (
  <defs>
    <linearGradient id="wallShade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity="0.6" /></linearGradient>
    <radialGradient id="vignette" cx="0.5" cy="0.5" r="0.75"><stop offset="0.55" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity="1" /></radialGradient>
  </defs>
);
