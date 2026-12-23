import React, { createContext, useContext } from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from 'remotion';
import { Character, type MotionState } from '../../src/video/characters/Character.js';
import { specFor, type CharacterSpec } from '../../src/video/characters/specs.js';
import { EMOTION_PARAMS, mixFace, type Emotion, type FaceParams } from '../../src/video/rig/emotions.js';
import { mixPose, POSE_HANDS, POSE_PARAMS, type Hand, type Pose, type PoseParams } from '../../src/video/rig/poses.js';
import { PALETTE as P, STROKE } from '../../src/video/style/tokens.js';

export const FPS = 30;
export const W = 1080;
export const H = 1920;
export { P };

// ------------------------------------------------------------------ время и интерполяция

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const ease = {
  lin: (x: number) => clamp(x),
  io: (x: number) => {
    const c = clamp(x);
    return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
  },
  out: (x: number) => 1 - Math.pow(1 - clamp(x), 3),
  in: (x: number) => Math.pow(clamp(x), 3),
  back: (x: number) => {
    const c = clamp(x);
    const s = 1.70158;
    return 1 + (s + 1) * Math.pow(c - 1, 3) + s * Math.pow(c - 1, 2);
  },
  elastic: (x: number) => {
    const c = clamp(x);
    if (c === 0 || c === 1) return c;
    return Math.pow(2, -10 * c) * Math.sin((c * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
  },
};

/** Ключи [t, v]: значение по времени с плавным переходом между ключами. */
export function kf(t: number, keys: [number, number][], e: (x: number) => number = ease.io): number {
  if (t <= keys[0]![0]) return keys[0]![1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [ta, va] = keys[i]!;
    const [tb, vb] = keys[i + 1]!;
    if (t <= tb) return va + (vb - va) * e(tb === ta ? 1 : (t - ta) / (tb - ta));
  }
  return keys[keys.length - 1]![1];
}

/** Детерминированный шум для «ручной» камеры и дрожания. */
export function noise(t: number, seed = 0): number {
  return (Math.sin(t * 1.7 + seed * 12.9) * 0.5 + Math.sin(t * 2.9 + seed * 3.1) * 0.3 + Math.sin(t * 5.3 + seed * 7.7) * 0.2);
}

// ------------------------------------------------------------------ таймлайн речи

export interface Timeline {
  duration: number;
  phrases: { i: number; text: string; start: number; end: number }[];
  words: { w: string; start: number; end: number; p: number }[];
  env: number[];
}
export const TL = createContext<Timeline>({ duration: 1, phrases: [], words: [], env: [] });
export const useTL = () => useContext(TL);
/** Время ролика (абсолютное), с. */
export const useNow = () => useCurrentFrame() / FPS;

/** Начало фразы по номеру (для привязки событий к речи). */
export function ph(tl: Timeline, i: number, edge: 'start' | 'end' = 'start'): number {
  return tl.phrases[i]?.[edge] ?? 0;
}

export function talkAt(tl: Timeline, t: number): number {
  const i = Math.floor(t * FPS);
  const v = (k: number) => tl.env[Math.max(0, Math.min(tl.env.length - 1, k))] ?? 0;
  const raw = v(i) * 0.6 + v(i - 1) * 0.25 + v(i + 1) * 0.15;
  return clamp(Math.pow(raw, 0.8) * 1.25);
}

// ------------------------------------------------------------------ Геннадий

export type Costume = 'suit' | 'robe' | 'turtleneck' | 'tux' | 'vest' | 'shirt' | 'wet';

export function costumeSpec(c: Costume): CharacterSpec {
  const base = specFor('gennady', 'chibi');
  switch (c) {
    case 'robe':
      return { ...base, jacket: '#7A1E2B', jacketLapel: '#A8343F', shirt: '#D9D2C7', tie: null, trousers: '#7A1E2B', shoes: '#5E1620' };
    case 'turtleneck':
      return { ...base, jacket: null, shirt: '#151515', tie: null, trousers: '#2A2A2A', shoes: P.ink };
    case 'tux':
      return { ...base, jacket: '#121212', jacketLapel: '#2E2E2E', extras: [...base.extras, 'pocketSquare'] };
    case 'vest':
      return { ...base, jacket: null, shirt: '#EFE4CC', tie: null, trousers: '#5B4A36', shoes: '#3A2C1E', extras: [...base.extras, 'rolledSleeves'] };
    case 'shirt':
      return { ...base, jacket: null, shirt: P.creamLight };
    case 'wet':
      return { ...base, jacket: null, shirt: base.fur, tie: null, trousers: base.fur, shoes: base.fur };
    default:
      return base;
  }
}

/** Дополнительные позы кампании (параметры суставов поверх штатных). */
export const XPOSE = {
  ...POSE_PARAMS,
  armsUp: { ...POSE_PARAMS.stand, rRaise: 168, rBend: 6, lRaise: 168, lBend: 6, headTilt: 2 },
  stretch: { ...POSE_PARAMS.stand, rRaise: 150, rBend: 30, lRaise: 150, lBend: 30, headTilt: -4, shoulderLift: 10 },
  sip: { ...POSE_PARAMS.stand, rRaise: 26, rBend: 146, lRaise: 8, lBend: 10, headTilt: -5 },
  holdCup: { ...POSE_PARAMS.stand, rRaise: 14, rBend: 104, lRaise: 8, lBend: 10 },
  present: { ...POSE_PARAMS.stand, rRaise: 70, rBend: 40, lRaise: 8, lBend: 12, lean: -2 },
  welcome: { ...POSE_PARAMS.stand, rRaise: 62, rBend: 24, lRaise: 62, lBend: 24, headTilt: 3 },
  tap: { ...POSE_PARAMS.stand, rRaise: 18, rBend: 124, lRaise: 30, lBend: 110, lookDown: 1, headTilt: 5 },
  lounge: { ...POSE_PARAMS.stand, sit: 1, rRaise: 120, rBend: 120, lRaise: 120, lBend: 120, headTilt: -3 },
  hipsDown: { ...POSE_PARAMS.stand, rRaise: 34, rBend: 120, lRaise: 34, lBend: 120 },
  thumb: { ...POSE_PARAMS.stand, rRaise: 40, rBend: 100, lRaise: 8, lBend: 10 },
  fist: { ...POSE_PARAMS.stand, rRaise: 30, rBend: 140, lRaise: 8, lBend: 10, lean: -3 },
  scrub: { ...POSE_PARAMS.stand, rRaise: 30, rBend: 70, lRaise: 30, lBend: 70, lookDown: 1, lean: 4, gesture: 1 },
  bow: { ...POSE_PARAMS.stand, rRaise: 20, rBend: 120, lRaise: 8, lBend: 10, lean: 10, headTilt: 6 },
  kiss: { ...POSE_PARAMS.stand, rRaise: 40, rBend: 70, lRaise: 30, lBend: 90, lean: 8, headTilt: 6 },
  napkin: { ...POSE_PARAMS.stand, sit: 1, rRaise: 22, rBend: 150, lRaise: 22, lBend: 150 },
  sitDesk: { ...POSE_PARAMS.sit },
  fork: { ...POSE_PARAMS.stand, sit: 1, rRaise: 30, rBend: 96, lRaise: 14, lBend: 60 },
  vr: { ...POSE_PARAMS.stand, rRaise: 40, rBend: 150, lRaise: 40, lBend: 150, headTilt: 0 },
  clicker: { ...POSE_PARAMS.stand, rRaise: 40, rBend: 70, lRaise: 8, lBend: 10, lean: -2 },
  run: { ...POSE_PARAMS.stand, rRaise: 50, rBend: 90, lRaise: 30, lBend: 70, lean: -8 },
  tweezers: { ...POSE_PARAMS.stand, rRaise: 60, rBend: 70, lRaise: 8, lBend: 12, lean: -4, headTilt: 5 },
} satisfies Record<string, PoseParams>;
export type XPose = keyof typeof XPOSE;

const XHANDS: Partial<Record<XPose, { r: Hand; l: Hand }>> = {
  armsUp: { r: 'open', l: 'open' },
  stretch: { r: 'fist', l: 'fist' },
  present: { r: 'open', l: 'paw' },
  welcome: { r: 'open', l: 'open' },
  tap: { r: 'point', l: 'phone' },
  thumb: { r: 'fist', l: 'paw' },
  fist: { r: 'fist', l: 'paw' },
  scrub: { r: 'open', l: 'open' },
  clicker: { r: 'fist', l: 'paw' },
  run: { r: 'fist', l: 'fist' },
  vr: { r: 'paw', l: 'paw' },
};

type Seq<T> = T | [number, T][];
function seqAt<T>(s: Seq<T>, t: number, blend: number): { prev: T; cur: T; k: number; since: number } {
  if (!Array.isArray(s) || (s.length && !Array.isArray(s[0]))) return { prev: s as T, cur: s as T, k: 1, since: 99 };
  const keys = s as [number, T][];
  let prev = keys[0]![1];
  let cur = keys[0]![1];
  let since = 99;
  for (const [tk, v] of keys) {
    if (tk <= t) {
      prev = cur;
      cur = v;
      since = t - tk;
    }
  }
  return { prev, cur, k: ease.io(since / blend), since };
}

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967295;
}
/** Живое моргание: базовый период + двойные моргания. */
export function blinkAt(t: number, seed = 'g'): number {
  const period = 2.7 + hash(seed) * 1.2;
  const phase = (t + hash(seed + 'p') * period) % period;
  const d = 0.15;
  const one = (p: number) => (p < 0 || p > d ? 0 : 1 - Math.abs(p / d - 0.5) * 2);
  const twice = hash(seed + Math.floor((t + hash(seed + 'p') * period) / period)) > 0.7;
  return Math.max(one(phase), twice ? one(phase - 0.24) : 0);
}

export interface GenaProps {
  t: number;
  /** Другой персонаж вселенной (boss, sales, client, employee, ai). */
  who?: string;
  specFix?: Partial<CharacterSpec>;
  x: number;
  y: number;
  s: number;
  costume?: Costume;
  pose?: Seq<XPose>;
  emo?: Seq<Emotion>;
  /** Рот от озвучки (абсолютное время ролика) — когда Геннадий говорит в кадре. */
  talk?: boolean;
  now?: number;
  mouth?: number;
  hands?: { r?: Hand; l?: Hand };
  headTurn?: number;
  lookX?: number;
  lookY?: number;
  rot?: number;
  flip?: boolean;
  squash?: number;
  blink?: number | null;
  brow?: number;
  face?: Partial<FaceParams>;
  poseFix?: Partial<PoseParams>;
  extra?: { head?: React.ReactNode; body?: React.ReactNode; handR?: React.ReactNode; handL?: React.ReactNode; uprightR?: React.ReactNode; uprightL?: React.ReactNode };
  uid?: string;
  rim?: string;
  /** Фаза шага (1 = полный цикл); null — стоит. */
  walk?: number | null;
  opacity?: number;
}

export function Gena(p: GenaProps) {
  const tl = useTL();
  const spec0 = p.who ? specFor(p.who) : costumeSpec(p.costume ?? 'suit');
  const spec = p.specFix ? { ...spec0, ...p.specFix } : spec0;
  const ps = seqAt<XPose>(p.pose ?? 'stand', p.t, 0.3);
  let pose = mixPose(XPOSE[ps.prev], XPOSE[ps.cur], ps.k);
  if (p.poseFix) pose = { ...pose, ...p.poseFix };
  const es = seqAt<Emotion>(p.emo ?? 'confident', p.t, 0.28);
  let face = mixFace(EMOTION_PARAMS[es.prev], EMOTION_PARAMS[es.cur], es.k);
  if (p.face) face = { ...face, ...p.face };
  const hk = (XHANDS[ps.cur] ?? POSE_HANDS[ps.cur as Pose] ?? { r: 'paw', l: 'paw' }) as { r: Hand; l: Hand };
  const hands = { r: p.hands?.r ?? hk.r, l: p.hands?.l ?? hk.l };
  const tk = p.talk ? talkAt(tl, p.now ?? 0) : 0;
  const talk = p.mouth ?? tk;
  // акцент бровей на ударных слогах
  const motion: MotionState = {
    t: p.t,
    blink: p.blink === null ? 0 : (p.blink ?? blinkAt(p.t, p.uid ?? 'g')),
    headTurn: (p.headTurn ?? 0) + noise(p.t * 0.6, 3) * 0.06,
    talk,
    walk: p.walk ?? null,
    lookX: (p.lookX ?? 0) + noise(p.t * 0.4, 9) * 0.08,
    lookY: p.lookY ?? 0,
    browBounce: (p.brow ?? 0) + (p.talk ? tk * 0.6 : 0),
  };
  // предметы в руке, которые должны стоять вертикально
  const lean = pose.lean;
  const up = (item: React.ReactNode, side: 1 | -1, raise: number, bend: number) =>
    item ? <g transform={`rotate(${-side * (bend - raise) - lean})`}>{item}</g> : null;
  const extra = {
    head: p.extra?.head,
    body: p.extra?.body,
    handR: p.extra?.handR ?? up(p.extra?.uprightR, 1, pose.rRaise, pose.rBend),
    handL: p.extra?.handL ?? up(p.extra?.uprightL, -1, pose.lRaise, pose.lBend),
  };
  const sq = p.squash ?? 0;
  const sx = (p.flip ? -1 : 1) * p.s * (1 + sq * 0.6);
  const sy = p.s * (1 - sq);
  const uid = p.uid ?? 'g';
  return (
    <g transform={`translate(${p.x} ${p.y}) rotate(${p.rot ?? 0}) scale(${sx} ${sy})`} opacity={p.opacity ?? 1} filter={p.rim ? `url(#rim-${uid})` : undefined}>
      {p.rim && (
        <defs>
          <filter id={`rim-${uid}`} x="-20%" y="-10%" width="140%" height="120%">
            <feMorphology in="SourceAlpha" operator="dilate" radius="5" result="d" />
            <feFlood floodColor={p.rim} result="c" />
            <feComposite in="c" in2="d" operator="in" result="o" />
            <feGaussianBlur in="o" stdDeviation="3" result="ob" />
            <feMerge>
              <feMergeNode in="ob" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      )}
      <Character spec={spec} face={face} pose={pose} hands={hands} motion={motion} uid={uid} extra={extra} />
    </g>
  );
}

// ------------------------------------------------------------------ аксессуары (координаты головы: глаза ±54, -864; рот -790)

const ln = { stroke: P.ink, strokeWidth: STROKE.main, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
const lt = { stroke: P.ink, strokeWidth: STROKE.thin, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
export { ln, lt };

export function Sunglasses({ lift = 0, shine = 0 }: { lift?: number; shine?: number }) {
  return (
    <g transform={`translate(0 ${-lift})`}>
      <defs>
        <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2b2f3a" />
          <stop offset="1" stopColor="#0c0d10" />
        </linearGradient>
      </defs>
      <path d="M -112 -890 L 112 -890" {...ln} />
      {[-1, 1].map((sd) => (
        <g key={sd}>
          <rect x={sd * 62 - 50} y={-900} width={100} height={66} rx={26} fill="url(#sg)" {...ln} />
          <path d={`M ${sd * 62 - 30} ${-888} L ${sd * 62 - 8} ${-888}`} stroke="#fff" strokeOpacity={0.5 + shine * 0.5} strokeWidth={8} strokeLinecap="round" />
        </g>
      ))}
    </g>
  );
}

export function SleepMask({ up = 0 }: { up?: number }) {
  return (
    <g transform={`translate(0 ${-up * 70})`}>
      <path d="M -150 -880 Q 0 -900 150 -880" stroke="#8E161D" strokeWidth={14} fill="none" />
      <path d="M -122 -900 Q 0 -926 122 -900 Q 128 -840 70 -828 Q 0 -846 -70 -828 Q -128 -840 -122 -900 Z" fill="#C8232C" {...ln} />
      <path d="M -82 -866 Q -56 -852 -30 -866 M 30 -866 Q 56 -852 82 -866" stroke={P.creamLight} strokeWidth={6} fill="none" strokeLinecap="round" />
    </g>
  );
}

export function Cucumbers() {
  return (
    <g>
      {[-1, 1].map((sd) => (
        <g key={sd}>
          <circle cx={sd * 56} cy={-864} r={40} fill="#6FA65A" {...ln} />
          <circle cx={sd * 56} cy={-864} r={30} fill="#D9EBC4" />
          {[0, 1, 2, 3, 4, 5].map((k) => (
            <circle key={k} cx={sd * 56 + Math.cos(k) * 14} cy={-864 + Math.sin(k) * 14} r={3.5} fill="#9CC584" />
          ))}
        </g>
      ))}
    </g>
  );
}

export function TowelTurban() {
  return (
    <g>
      <path d="M -150 -900 C -170 -1010 -40 -1060 20 -1040 C 120 -1060 180 -990 150 -900 C 90 -930 -90 -930 -150 -900 Z" fill={P.creamLight} {...ln} />
      <path d="M -90 -1000 Q 0 -960 100 -1010 M -60 -1040 Q 20 -1000 90 -1036" {...lt} fill="none" />
    </g>
  );
}

export function VRHeadset({ glow = 0 }: { glow?: number }) {
  return (
    <g>
      <path d="M -150 -880 L 150 -880" stroke="#222" strokeWidth={16} />
      <rect x={-128} y={-912} width={256} height={96} rx={34} fill="#1d1f26" {...ln} />
      <rect x={-104} y={-896} width={208} height={30} rx={14} fill="#5BE3FF" opacity={0.35 + glow * 0.6} />
    </g>
  );
}

export function FlatCap() {
  return (
    <g>
      <path d="M -140 -930 C -130 -1010 120 -1020 150 -950 L 190 -930 C 120 -920 -60 -918 -140 -930 Z" fill="#6B5843" {...ln} />
      <path d="M -60 -1000 Q 0 -1012 60 -1000" {...lt} fill="none" />
    </g>
  );
}

export function Visor() {
  return (
    <g>
      <path d="M -150 -930 Q 0 -960 150 -930" stroke="#2D6E4E" strokeWidth={16} fill="none" />
      <path d="M -120 -930 Q 0 -880 120 -930 Q 0 -905 -120 -930 Z" fill="#3FA06E" fillOpacity={0.75} {...lt} />
    </g>
  );
}

export function Napkin() {
  return <path d="M -70 -700 L 70 -700 L 0 -540 Z" fill={P.creamLight} {...lt} />;
}

export function Apron() {
  return (
    <g>
      <path d="M -80 -660 L 80 -660 L 110 -420 L -110 -420 Z" fill="#E07A73" {...lt} />
      {[-60, -20, 20, 60].map((x) => (
        <path key={x} d={`M ${x} -650 L ${x * 1.3} -430`} stroke={P.creamLight} strokeWidth={6} opacity={0.6} />
      ))}
    </g>
  );
}

export function Suspenders() {
  return <path d="M -70 -700 L -50 -430 M 70 -700 L 50 -430" stroke="#5B3A22" strokeWidth={14} strokeLinecap="round" />;
}

export function Boutonniere() {
  return (
    <g transform="translate(-95 -610)">
      <circle r={16} fill={P.creamLight} {...lt} />
      <circle r={6} fill="#F2D37A" />
    </g>
  );
}

export function BowTie() {
  return <path d="M 0 -690 L -40 -712 L -40 -668 Z M 0 -690 L 40 -712 L 40 -668 Z" fill="#111" {...lt} />;
}

// ------------------------------------------------------------------ предметы в руке (в координатах кисти, вертикально)

export function Cup({ steam = 0, t = 0, color = P.creamLight }: { steam?: number; t?: number; color?: string }) {
  return (
    <g transform="translate(0 -10)">
      <path d="M -34 -40 L 34 -40 L 28 26 Q 0 36 -28 26 Z" fill={color} {...ln} />
      <path d="M 34 -22 Q 58 -18 54 2 Q 50 18 30 14" fill="none" {...lt} />
      <ellipse cx={0} cy={-40} rx={34} ry={9} fill="#6B4226" {...lt} />
      {steam > 0 &&
        [-14, 6].map((x, i) => (
          <path key={i} d={`M ${x} -56 q ${10 + noise(t * 2, i) * 6} -24 0 -46 q -10 -22 4 -44`} stroke="#fff" strokeOpacity={0.55 * steam} strokeWidth={6} fill="none" strokeLinecap="round" transform={`translate(${noise(t, i) * 6} ${-((t * 30) % 20)})`} />
        ))}
    </g>
  );
}

export function Phone({ screen = '#1d2330', glow = 0, children }: { screen?: string; glow?: number; children?: React.ReactNode }) {
  return (
    <g transform="translate(0 -30)">
      <rect x={-34} y={-62} width={68} height={124} rx={12} fill="#111" {...lt} />
      <rect x={-28} y={-54} width={56} height={108} rx={6} fill={screen} />
      {glow > 0 && <rect x={-28} y={-54} width={56} height={108} rx={6} fill="#9fd8ff" opacity={glow * 0.5} />}
      {children}
    </g>
  );
}

// ------------------------------------------------------------------ кадр, камера, свет

export interface CamKey {
  z: number;
  x: number;
  y: number;
  r?: number;
}
/** Камера: точка мира (x, y) в центре кадра, увеличение z. Лёгкая «ручная» дрожь. */
export function Cam({ t, z, x, y, r = 0, shake = 0, hand = 1, children }: { t: number; z: number; x: number; y: number; r?: number; shake?: number; hand?: number; children: React.ReactNode }) {
  const hx = noise(t * 0.7, 1) * 6 * hand + noise(t * 30, 4) * shake * 18;
  const hy = noise(t * 0.6, 2) * 5 * hand + noise(t * 31, 5) * shake * 18;
  const hr = noise(t * 0.5, 6) * 0.25 * hand + noise(t * 29, 8) * shake * 1.2;
  return (
    <g transform={`translate(${W / 2 + hx} ${H / 2 + hy}) rotate(${r + hr}) scale(${z}) translate(${-x} ${-y})`}>{children}</g>
  );
}

export function Frame({ children, bg = '#000' }: { children: React.ReactNode; bg?: string }) {
  return (
    <AbsoluteFill style={{ background: bg }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: 'absolute', inset: 0 }}>
        {children}
      </svg>
    </AbsoluteFill>
  );
}

/** Световые эффекты поверх кадра: виньетка, цветной свет, засветка. */
export function Grade({ tint = 'transparent', tintOp = 0, vignette = 0.55, glow, warm = 0 }: { tint?: string; tintOp?: number; vignette?: number; glow?: { x: number; y: number; r: number; c: string; o: number }; warm?: number }) {
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {glow && (
        <div style={{ position: 'absolute', inset: 0, background: `radial-gradient(circle at ${glow.x}px ${glow.y}px, ${glow.c} 0, transparent ${glow.r}px)`, opacity: glow.o, mixBlendMode: 'screen' }} />
      )}
      {tintOp > 0 && <div style={{ position: 'absolute', inset: 0, background: tint, opacity: tintOp, mixBlendMode: 'soft-light' }} />}
      {warm !== 0 && <div style={{ position: 'absolute', inset: 0, background: warm > 0 ? '#ff9a3c' : '#2a6cff', opacity: Math.abs(warm) * 0.18, mixBlendMode: 'soft-light' }} />}
      <div style={{ position: 'absolute', inset: 0, background: `radial-gradient(ellipse at 50% 46%, transparent 52%, rgba(0,0,0,${vignette}) 100%)` }} />
    </AbsoluteFill>
  );
}

/** Плёночное зерно (заранее сгенерированная текстура). */
export function Grain({ o = 0.07 }: { o?: number }) {
  const f = useCurrentFrame();
  const x = (f * 137) % 256;
  const y = (f * 71) % 256;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity: o, mixBlendMode: 'overlay', backgroundImage: `url(${staticFile('campaign/grain.png')})`, backgroundPosition: `${x}px ${y}px` }} />
  );
}

export function Bokeh({ t, n = 14, seed = 1, color = '#ffd9a0', area = [0, 0, W, H] as [number, number, number, number], o = 0.35, size = 60 }: { t: number; n?: number; seed?: number; color?: string; area?: [number, number, number, number]; o?: number; size?: number }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const h1 = hash(`${seed}-${i}`);
        const h2 = hash(`${seed}+${i}`);
        const h3 = hash(`${seed}*${i}`);
        const x = area[0] + h1 * area[2] + noise(t * 0.3, i) * 20;
        const y = area[1] + h2 * area[3] + noise(t * 0.25, i + 9) * 16;
        const r = size * (0.4 + h3);
        return <circle key={i} cx={x} cy={y} r={r} fill={color} opacity={o * (0.4 + 0.6 * h3) * (0.7 + 0.3 * Math.sin(t * 1.3 + i))} />;
      })}
    </g>
  );
}

/** Огибающие для удобства: появление 0→1 за d секунд от t0. */
export const appear = (t: number, t0: number, d = 0.3, e = ease.out) => e((t - t0) / d);

export function Img2({ src, style }: { src: string; style?: React.CSSProperties }) {
  return <Img src={staticFile(src)} style={style} />;
}

export function Speedlines({ t, o = 1, c = '#fff', cx = W / 2, cy = H / 2 }: { t: number; o?: number; c?: string; cx?: number; cy?: number }) {
  return (
    // прозрачность на линиях, а не на группе: групповой слой за краями кадра ломает растеризацию Chromium (кадр «плитками»)
    <g>
      {Array.from({ length: 36 }, (_, i) => {
        const a = (i / 36) * Math.PI * 2 + hash(`sl${i}`) * 0.2;
        const r0 = 520 + hash(`r${i}${Math.floor(t * 12)}`) * 260;
        return <line key={i} x1={cx + Math.cos(a) * r0} y1={cy + Math.sin(a) * r0} x2={cx + Math.cos(a) * 1600} y2={cy + Math.sin(a) * 1600} stroke={c} strokeWidth={4 + hash(`w${i}`) * 10} opacity={0.5 * Math.max(0, Math.min(1, o))} />;
      })}
    </g>
  );
}

export { hash };
