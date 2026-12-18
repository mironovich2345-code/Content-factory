import type React from 'react';
import { EMOTION_PARAMS, type FaceParams } from '../rig/emotions.js';
import type { Hand, PoseParams } from '../rig/poses.js';
import { PALETTE as P, STROKE } from '../style/tokens.js';
import type { CharacterSpec } from './specs.js';

/**
 * Модульный SVG-персонаж. Чистая функция состояния: (вид, лицо, поза, движение) → SVG.
 * Независимые части: хвост, ноги, корпус, руки (плечо → локоть → кисть), голова, уши,
 * глаза, веки, брови, рот, усы. Начало координат — между ступнями, ось Y вверх отрицательная.
 */

export interface MotionState {
  /** Время сцены, с (для дыхания, жестов, набора текста). */
  t: number;
  /** Закрытость век от моргания, 0…1. */
  blink: number;
  /** Поворот головы, −1…1. */
  headTurn: number;
  /** Открытость рта от речи, 0…1. */
  talk: number;
  /** Фаза ходьбы в циклах (null — стоит). */
  walk: number | null;
  /** Дополнительный взгляд (−1…1). */
  lookX: number;
  lookY: number;
  /** Сдвиг бровей от речи/акцента. */
  browBounce: number;
  /** GENNADY 3.1: множитель головы (гэг «голова надувается»). */
  headMul?: number;
}

export const STILL: MotionState = { t: 0, blink: 0, headTurn: 0, talk: 0, walk: null, lookX: 0, lookY: 0, browBounce: 0 };

export interface CharacterProps {
  spec: CharacterSpec;
  face: FaceParams;
  pose: PoseParams;
  hands: { r: Hand; l: Hand };
  motion: MotionState;
  /** Уникальный префикс id для clipPath (несколько персонажей в кадре). */
  uid: string;
  /** Аксессуары поверх головы (в координатах головы), корпуса и кистей (в координатах кисти). */
  extra?: { head?: React.ReactNode; body?: React.ReactNode; handR?: React.ReactNode; handL?: React.ReactNode };
}

const S = STROKE.main;
const line = { stroke: P.ink, strokeWidth: S, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
const thin = { stroke: P.ink, strokeWidth: STROKE.thin, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };

// ---------------------------------------------------------------- руки и кисти

function HandShape({ type, spec }: { type: Hand; spec: CharacterSpec }) {
  const fur = spec.species === 'robot' ? P.grey300 : spec.fur;
  switch (type) {
    case 'open':
      return (
        <g>
          <ellipse cx={0} cy={6} rx={27} ry={30} fill={fur} {...line} />
          {[-16, -5, 6, 16].map((x, i) => (
            <ellipse key={i} cx={x} cy={34} rx={7} ry={12} fill={fur} {...line} strokeWidth={STROKE.thin} />
          ))}
        </g>
      );
    case 'point':
      return (
        <g>
          <rect x={-8} y={18} width={16} height={46} rx={8} fill={fur} {...line} strokeWidth={STROKE.thin} />
          <circle cx={0} cy={6} r={25} fill={fur} {...line} />
        </g>
      );
    case 'fist':
      return <circle cx={0} cy={4} r={25} fill={fur} {...line} />;
    case 'phone':
      return (
        <g>
          <rect x={-30} y={-26} width={60} height={104} rx={10} fill={P.ink} />
          <rect x={-24} y={-18} width={48} height={84} rx={5} fill={P.creamLight} />
          <rect x={-16} y={-6} width={32} height={6} rx={3} fill={P.red} />
          <rect x={-16} y={6} width={24} height={5} rx={2.5} fill={P.grey400} />
          <rect x={-16} y={16} width={28} height={5} rx={2.5} fill={P.grey400} />
          <circle cx={0} cy={18} r={22} fill={fur} {...line} />
        </g>
      );
    default:
      return (
        <g>
          <circle cx={0} cy={6} r={26} fill={fur} {...line} />
          <path d="M -9 22 L -9 30 M 2 24 L 2 31" {...thin} />
        </g>
      );
  }
}

function Arm({
  side,
  raise,
  bend,
  hand,
  spec,
  x,
  y,
  item,
}: {
  item?: React.ReactNode;
  side: 1 | -1;
  raise: number;
  bend: number;
  hand: Hand;
  spec: CharacterSpec;
  x: number;
  y: number;
}) {
  const upper = 165 * spec.build.armLen;
  const fore = 150 * spec.build.armLen;
  const robot = spec.species === 'robot';
  const sleeve = robot ? P.grey300 : (spec.jacket ?? spec.shirt);
  const rolled = spec.extras.includes('rolledSleeves');
  const cuff = robot ? P.grey400 : spec.jacket ? spec.shirt : null;
  return (
    <g transform={`translate(${x} ${y}) scale(${side} 1)`}>
      <g transform={`rotate(${-raise})`}>
        <rect x={-27} y={-14} width={54} height={upper + 26} rx={26} fill={sleeve} {...line} />
        <g transform={`translate(0 ${upper}) rotate(${bend})`}>
          {rolled ? (
            <>
              <rect x={-21} y={-6} width={42} height={fore + 4} rx={20} fill={spec.fur} {...line} />
              <rect x={-27} y={-16} width={54} height={30} rx={12} fill={spec.shirt} {...line} />
            </>
          ) : (
            <rect x={-24} y={-12} width={48} height={fore + 12} rx={23} fill={sleeve} {...line} />
          )}
          {cuff && <rect x={-21} y={fore - 16} width={42} height={16} rx={6} fill={cuff} {...line} strokeWidth={STROKE.thin} />}
          {robot && <circle cx={0} cy={-2} r={10} fill={P.grey400} {...line} strokeWidth={STROKE.thin} />}
          <g transform={`translate(0 ${fore + 14})`}>
            <HandShape type={hand} spec={spec} />
            {item && <g transform={`scale(${side} 1)`}>{item}</g>}
          </g>
        </g>
      </g>
    </g>
  );
}

// ---------------------------------------------------------------- лицо

interface FaceLayout {
  eyeDX: number;
  eyeY: number;
  eyeRX: number;
  eyeRY: number;
  browY: number;
  mouthY: number;
  mouthW: number;
  lidColor: string;
  sclera: string;
  pupil: string;
  browColor: string;
  screen: boolean;
}

function Eye({ cx, cy, L, f, lid, uid, side }: { cx: number; cy: number; L: FaceLayout; f: FaceParams; lid: number; uid: string; side: 'l' | 'r' }) {
  const id = `${uid}-eye-${side}`;
  const px = cx + (f.lookX * L.eyeRX * 0.45);
  const py = cy + (f.lookY * L.eyeRY * 0.4);
  const pr = Math.max(6, L.eyeRX * 0.42 * f.pupil);
  const topY = cy - L.eyeRY;
  const lidH = 2 * L.eyeRY * Math.min(1, Math.max(0, lid));
  const lowH = 2 * L.eyeRY * Math.min(0.6, Math.max(0, f.lowerLid));
  if (L.screen) {
    // ИИ: глаза — светящиеся скруглённые прямоугольники на экране
    const h = Math.max(4, L.eyeRY * 2 * (1 - Math.min(1, lid)) * (1 - f.lowerLid * 0.6));
    return <rect x={cx - L.eyeRX * f.pupil * 0.9 + f.lookX * 8} y={cy - h / 2 + f.lookY * 6} width={L.eyeRX * 1.8 * f.pupil} height={h} rx={Math.min(10, h / 2)} fill={P.creamLight} />;
  }
  if (lid >= 0.92) {
    // закрытый глаз (сон, моргание): дуга ресниц без пустого контура глазницы
    return <path d={`M ${cx - L.eyeRX} ${cy} Q ${cx} ${cy + L.eyeRY * 0.55} ${cx + L.eyeRX} ${cy}`} fill="none" {...line} strokeWidth={STROKE.thin + 2} />;
  }
  return (
    <g>
      <defs>
        <clipPath id={id}>
          <ellipse cx={cx} cy={cy} rx={L.eyeRX} ry={L.eyeRY} />
        </clipPath>
      </defs>
      <ellipse cx={cx} cy={cy} rx={L.eyeRX} ry={L.eyeRY} fill={L.sclera} />
      <g clipPath={`url(#${id})`}>
        <circle cx={px} cy={py} r={pr} fill={L.pupil} />
        <circle cx={px - pr * 0.35} cy={py - pr * 0.4} r={pr * 0.28} fill={P.creamLight} />
        {lidH > 0.5 && <rect x={cx - L.eyeRX - 2} y={topY - 2} width={L.eyeRX * 2 + 4} height={lidH + 2} fill={L.lidColor} />}
        {lowH > 0.5 && <rect x={cx - L.eyeRX - 2} y={cy + L.eyeRY - lowH} width={L.eyeRX * 2 + 4} height={lowH + 2} fill={L.lidColor} />}
      </g>
      <ellipse cx={cx} cy={cy} rx={L.eyeRX} ry={L.eyeRY} fill="none" {...line} strokeWidth={STROKE.thin + 1} />
      {lidH > 3 && lidH < 2 * L.eyeRY - 2 && (
        <line x1={cx - L.eyeRX * 0.98} y1={topY + lidH} x2={cx + L.eyeRX * 0.98} y2={topY + lidH} {...thin} strokeWidth={STROKE.thin + 1} />
      )}
    </g>
  );
}

function Mouth({ L, f, talk, cx }: { L: FaceLayout; f: FaceParams; talk: number; cx: number }) {
  const w = L.mouthW * f.mouthWidth;
  const open = Math.min(1, f.mouthOpen + talk * 0.75);
  const y = L.mouthY;
  const lift = f.smile * 14;
  const yl = y - lift - f.smirk * 9;
  const yr = y - lift + f.smirk * 9;
  const cy = y + f.smile * 16;
  const color = L.screen ? P.creamLight : P.ink;
  if (open < 0.06) {
    return <path d={`M ${cx - w / 2} ${yl} Q ${cx} ${cy} ${cx + w / 2} ${yr}`} fill="none" stroke={color} strokeWidth={STROKE.thin + 2} strokeLinecap="round" />;
  }
  const depth = 10 + open * 34;
  const top = `M ${cx - w / 2} ${yl} Q ${cx} ${cy - 4} ${cx + w / 2} ${yr}`;
  const bottom = `Q ${cx} ${Math.max(cy, y) + depth} ${cx - w / 2} ${yl} Z`;
  if (L.screen) return <path d={`${top} ${bottom}`} fill={P.creamLight} />;
  return (
    <g>
      <path d={`${top} ${bottom}`} fill={P.ink} {...line} strokeWidth={STROKE.thin} />
      <ellipse cx={cx} cy={Math.max(cy, y) + depth * 0.62} rx={w * 0.22} ry={depth * 0.22} fill={P.redSoft} />
    </g>
  );
}

function Brows({ L, f, bounce, cx, width = 10 }: { L: FaceLayout; f: FaceParams; bounce: number; cx: number; width?: number }) {
  const len = L.eyeRX * 1.75;
  const y = L.browY - bounce * 6;
  const lx = cx - L.eyeDX;
  const rx = cx + L.eyeDX;
  const common = { stroke: L.browColor, strokeWidth: L.screen ? 7 : width, strokeLinecap: 'round' as const };
  return (
    <g>
      <line x1={lx - len / 2} y1={y + f.browLiftL} x2={lx + len / 2} y2={y + f.browLiftL} {...common} transform={`rotate(${f.browTiltL} ${lx} ${y + f.browLiftL})`} />
      <line x1={rx - len / 2} y1={y + f.browLiftR} x2={rx + len / 2} y2={y + f.browLiftR} {...common} transform={`rotate(${-f.browTiltR} ${rx} ${y + f.browLiftR})`} />
    </g>
  );
}

// ---------------------------------------------------------------- головы по видам

function headLayout(spec: CharacterSpec): FaceLayout {
  const common = { lidColor: spec.fur, sclera: P.creamLight, pupil: P.ink, browColor: P.ink, screen: false };
  switch (spec.species) {
    case 'bulldog':
      return { ...common, eyeDX: 58, eyeY: -872, eyeRX: 24, eyeRY: 20, browY: -906, mouthY: -790, mouthW: 78, browColor: P.ink };
    case 'fox':
      return { ...common, eyeDX: 50, eyeY: -870, eyeRX: 25, eyeRY: 20, browY: -904, mouthY: -800, mouthW: 46 };
    case 'owl':
      return { ...common, eyeDX: 58, eyeY: -862, eyeRX: 38, eyeRY: 38, browY: -912, mouthY: -800, mouthW: 30, browColor: P.grey900 };
    case 'rabbit':
      return { ...common, eyeDX: 46, eyeY: -866, eyeRX: 24, eyeRY: 24, browY: -900, mouthY: -800, mouthW: 40 };
    case 'robot':
      return { ...common, eyeDX: 52, eyeY: -868, eyeRX: 22, eyeRY: 22, browY: -905, mouthY: -808, mouthW: 64, lidColor: P.ink, sclera: P.ink, pupil: P.ink, browColor: P.creamLight, screen: true };
    default:
      return { ...common, eyeDX: 54, eyeY: -864, eyeRX: 30, eyeRY: 26, browY: -906, mouthY: -790, mouthW: 56 };
  }
}

function HeadBack({ spec, turn }: { spec: CharacterSpec; turn: number }) {
  const s = spec;
  const e = -turn * 8;
  switch (s.species) {
    case 'cat':
      return (
        <g transform={`translate(${e} 0)`}>
          <path d="M -128 -918 L -104 -1014 L -38 -958 Z" fill={s.fur} {...line} />
          <path d="M -112 -940 L -100 -990 L -66 -960 Z" fill={P.grey300} />
          <path d="M 128 -918 L 104 -1014 L 38 -958 Z" fill={s.fur} {...line} />
          <path d="M 112 -940 L 100 -990 L 66 -960 Z" fill={P.grey300} />
        </g>
      );
    case 'bulldog':
      return (
        <g transform={`translate(${e} 0)`}>
          <path d="M -150 -910 Q -170 -960 -118 -968 Q -110 -930 -128 -900 Z" fill={s.furDark} {...line} />
          <path d="M 150 -910 Q 170 -960 118 -968 Q 110 -930 128 -900 Z" fill={s.furDark} {...line} />
        </g>
      );
    case 'fox':
      return (
        <g transform={`translate(${e} 0)`}>
          <path d="M -120 -900 L -110 -1030 L -30 -960 Z" fill={s.fur} {...line} />
          <path d="M -114 -985 L -110 -1030 L -78 -1002 Z" fill={P.ink} />
          <path d="M 120 -900 L 110 -1030 L 30 -960 Z" fill={s.fur} {...line} />
          <path d="M 114 -985 L 110 -1030 L 78 -1002 Z" fill={P.ink} />
        </g>
      );
    case 'owl':
      return (
        <g transform={`translate(${e} 0)`}>
          <path d="M -120 -930 L -132 -1000 L -66 -962 Z" fill={s.furDark} {...line} />
          <path d="M 120 -930 L 132 -1000 L 66 -962 Z" fill={s.furDark} {...line} />
        </g>
      );
    case 'rabbit':
      return (
        <g transform={`translate(${e} 0)`}>
          <g transform="rotate(-8 -44 -950)">
            <ellipse cx={-44} cy={-1080} rx={30} ry={118} fill={s.fur} {...line} />
            <ellipse cx={-44} cy={-1070} rx={14} ry={86} fill={P.grey200} />
          </g>
          <g transform="rotate(22 44 -950)">
            <ellipse cx={44} cy={-1072} rx={30} ry={112} fill={s.fur} {...line} />
            <ellipse cx={44} cy={-1062} rx={14} ry={80} fill={P.grey200} />
          </g>
        </g>
      );
    case 'robot':
      return (
        <g transform={`translate(${e} 0)`}>
          <line x1={0} y1={-960} x2={0} y2={-1010} {...line} />
          <circle cx={0} cy={-1018} r={13} fill={P.red} {...line} strokeWidth={STROKE.thin} />
        </g>
      );
  }
}

function HeadShape({ spec }: { spec: CharacterSpec }) {
  const s = spec;
  switch (s.species) {
    case 'cat':
      return (
        <g>
          <path d="M -138 -850 C -140 -930 -80 -968 0 -968 C 80 -968 140 -930 138 -850 C 136 -800 120 -770 150 -752 C 110 -752 80 -732 0 -732 C -80 -732 -110 -752 -150 -752 C -120 -770 -136 -800 -138 -850 Z" fill={s.fur} {...line} />
          <path d="M -20 -962 L -14 -930 M 0 -966 L 0 -926 M 20 -962 L 14 -930" stroke={s.furDark} strokeWidth={8} strokeLinecap="round" />
        </g>
      );
    case 'bulldog':
      return (
        <g>
          <path d="M -150 -860 C -152 -940 -90 -972 0 -972 C 90 -972 152 -940 150 -860 C 150 -800 160 -760 120 -724 C 80 -700 -80 -700 -120 -724 C -160 -760 -150 -800 -150 -860 Z" fill={s.fur} {...line} />
          <path d="M -40 -950 Q 0 -936 40 -950" stroke={s.furDark} strokeWidth={6} fill="none" strokeLinecap="round" />
        </g>
      );
    case 'fox':
      return <path d="M -125 -880 C -130 -950 -60 -972 0 -972 C 60 -972 130 -950 125 -880 C 120 -830 70 -790 0 -748 C -70 -790 -120 -830 -125 -880 Z" fill={s.fur} {...line} />;
    case 'owl':
      return <path d="M -128 -850 C -130 -940 -70 -976 0 -976 C 70 -976 130 -940 128 -850 C 126 -780 80 -742 0 -740 C -80 -742 -126 -780 -128 -850 Z" fill={s.fur} {...line} />;
    case 'rabbit':
      return <ellipse cx={0} cy={-858} rx={104} ry={112} fill={s.fur} {...line} />;
    case 'robot':
      return (
        <g>
          <rect x={-126} y={-962} width={252} height={200} rx={44} fill={P.grey200} {...line} />
          <rect x={-104} y={-940} width={208} height={156} rx={30} fill={P.ink} />
        </g>
      );
  }
}

function Muzzle({ spec, dx, f, L }: { spec: CharacterSpec; dx: number; f: FaceParams; L: FaceLayout }) {
  const s = spec;
  const whiskerLift = f.smile * 6;
  switch (s.species) {
    case 'cat':
      return (
        <g transform={`translate(${dx} 0)`}>
          <ellipse cx={0} cy={-800} rx={66} ry={46} fill={s.muzzle} />
          <path d="M -12 -826 L 12 -826 L 0 -812 Z" fill={P.grey900} {...line} strokeWidth={STROKE.thin} />
          <line x1={0} y1={-812} x2={0} y2={L.mouthY - f.smile * 10} stroke={P.ink} strokeWidth={STROKE.thin} strokeLinecap="round" />
          {[-1, 1].map((side) => (
            <g key={side} {...thin} strokeWidth={STROKE.hair}>
              <path d={`M ${side * 58} -808 L ${side * 136} ${-822 - whiskerLift}`} />
              <path d={`M ${side * 60} -798 L ${side * 142} ${-798 - whiskerLift / 2}`} />
              <path d={`M ${side * 58} -788 L ${side * 134} ${-772}`} />
            </g>
          ))}
        </g>
      );
    case 'bulldog':
      return (
        <g transform={`translate(${dx} 0)`}>
          <path d="M -88 -830 C -92 -770 -60 -742 0 -742 C 60 -742 92 -770 88 -830 C 60 -846 -60 -846 -88 -830 Z" fill={s.muzzle} />
          <ellipse cx={0} cy={-832} rx={30} ry={18} fill={P.ink} />
          <path d="M -30 -776 L -24 -764 L -18 -776 Z M 18 -776 L 24 -764 L 30 -776 Z" fill={P.creamLight} {...line} strokeWidth={STROKE.hair} />
        </g>
      );
    case 'fox':
      return (
        <g transform={`translate(${dx} 0)`}>
          <path d="M -70 -840 C -60 -790 -30 -760 0 -750 C 30 -760 60 -790 70 -840 C 40 -820 -40 -820 -70 -840 Z" fill={s.muzzle} />
          <ellipse cx={0} cy={-818} rx={13} ry={10} fill={P.ink} />
        </g>
      );
    case 'owl':
      return (
        <g transform={`translate(${dx} 0)`}>
          <ellipse cx={-58} cy={-862} rx={56} ry={56} fill={s.muzzle} />
          <ellipse cx={58} cy={-862} rx={56} ry={56} fill={s.muzzle} />
          <path d="M -14 -826 L 14 -826 L 0 -796 Z" fill={P.grey900} {...line} strokeWidth={STROKE.thin} />
        </g>
      );
    case 'rabbit':
      return (
        <g transform={`translate(${dx} 0)`}>
          <ellipse cx={0} cy={-804} rx={48} ry={34} fill={s.muzzle} />
          <path d="M -9 -824 L 9 -824 L 0 -814 Z" fill={P.redSoft} {...line} strokeWidth={STROKE.hair} />
          <rect x={-11} y={-790} width={22} height={18} rx={3} fill={P.creamLight} {...line} strokeWidth={STROKE.hair} />
        </g>
      );
    default:
      return null;
  }
}

/** GENNADY 3.1: усиление мимики — отклонение от нейтрального лица умножается на gain (веки и взгляд — в пределах). */
export function amplifyFace(f: FaceParams, gain: number, baseSmirk = 0): FaceParams {
  const n = EMOTION_PARAMS.neutral;
  const k = (key: keyof FaceParams) => n[key] + (f[key] - n[key]) * gain;
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  return {
    ...f,
    browTiltL: k('browTiltL'),
    browTiltR: k('browTiltR'),
    browLiftL: k('browLiftL'),
    browLiftR: k('browLiftR'),
    lidL: clamp(k('lidL'), 0, 1),
    lidR: clamp(k('lidR'), 0, 1),
    lowerLid: clamp(k('lowerLid'), 0, 0.6),
    pupil: clamp(k('pupil'), 0.3, 1.3),
    smile: clamp(k('smile'), -1.2, 1.2),
    smirk: clamp(k('smirk') + baseSmirk, -1.2, 1.2),
    mouthWidth: clamp(k('mouthWidth'), 0.4, 1.8),
    mouthOpen: clamp(k('mouthOpen'), 0, 1),
    eyeScale: clamp(k('eyeScale'), 0.7, 1.7),
  };
}

export function stabilizeGennadyFace(face: FaceParams): FaceParams {
  const sharedLid = Math.min(face.lidL, face.lidR);
  const lid = sharedLid >= 0.92 ? 1 : Math.min(0.22, Math.max(0, sharedLid));
  return { ...face, lidL: lid, lidR: lid, lowerLid: Math.min(0.2, face.lowerLid),
    eyeScale: Math.min(1.15, face.eyeScale), smirk: 0, mouthWidth: Math.min(1.15, face.mouthWidth) };
}

function Head({ spec, face: face0, motion: motion0, uid }: { spec: CharacterSpec; face: FaceParams; motion: MotionState; uid: string }) {
  const lk = spec.look;
  const amplified = lk ? amplifyFace(face0, lk.faceGain, lk.baseSmirk) : face0;
  const face = spec.id === 'gennady' ? stabilizeGennadyFace(amplified) : amplified;
  const motion = lk && lk.faceGain > 1 ? { ...motion0, talk: Math.min(1, motion0.talk * Math.min(1.5, lk.faceGain)), browBounce: motion0.browBounce * lk.faceGain } : motion0;
  const L1 = headLayout(spec);
  const L0 = lk ? { ...L1, eyeRX: L1.eyeRX * lk.eyeSize, eyeRY: L1.eyeRY * lk.eyeSize, mouthW: L1.mouthW * lk.mouthWidth } : L1;
  const L: FaceLayout = { ...L0, eyeRX: L0.eyeRX * face.eyeScale, eyeRY: L0.eyeRY * face.eyeScale };
  const turn = motion.headTurn;
  const dx = turn * 18;
  const f: FaceParams = { ...face, lookX: Math.max(-1, Math.min(1, face.lookX + motion.lookX + turn * 0.5)), lookY: Math.max(-1, Math.min(1, face.lookY + motion.lookY)) };
  const lidL = Math.max(f.lidL, motion.blink);
  const lidR = Math.max(f.lidR, motion.blink);
  const owlMouth = spec.species === 'owl';
  return (
    <g>
      <HeadBack spec={spec} turn={turn} />
      <g transform={`translate(0 0) scale(${1 - Math.abs(turn) * 0.04} 1)`}>
        <HeadShape spec={spec} />
      </g>
      {spec.extras.includes('quiff') && (
        <path d={`M ${-30 + dx * 0.4} -968 C -40 -1030 10 -1060 40 -1040 C 10 -1032 0 -1010 22 -988 C 0 -1000 -10 -982 -6 -964 Z`} fill={spec.furDark} {...line} strokeWidth={STROKE.thin + 1} />
      )}
      <Muzzle spec={spec} dx={dx} f={f} L={L} />
      <g transform={`translate(${dx} 0)`}>
        {f.bags > 0.05 && !L.screen && (
          <g opacity={f.bags} {...thin} stroke={spec.furDark}>
            <path d={`M ${-L.eyeDX - 20} ${L.eyeY + L.eyeRY + 10} Q ${-L.eyeDX} ${L.eyeY + L.eyeRY + 18} ${-L.eyeDX + 20} ${L.eyeY + L.eyeRY + 10}`} />
            <path d={`M ${L.eyeDX - 20} ${L.eyeY + L.eyeRY + 10} Q ${L.eyeDX} ${L.eyeY + L.eyeRY + 18} ${L.eyeDX + 20} ${L.eyeY + L.eyeRY + 10}`} />
          </g>
        )}
        <Eye cx={-L.eyeDX} cy={L.eyeY} L={L} f={f} lid={lidL} uid={uid} side="l" />
        <Eye cx={L.eyeDX} cy={L.eyeY} L={L} f={f} lid={lidR} uid={uid} side="r" />
        <Brows L={L} f={f} bounce={motion.browBounce} cx={0} width={lk?.browWidth ?? 10} />
        {owlMouth ? (
          motion.talk > 0.1 || f.mouthOpen > 0.1 ? (
            <path d={`M -14 -826 L 14 -826 L 0 ${-796 + (motion.talk + f.mouthOpen) * 14} Z`} fill={P.ink} />
          ) : null
        ) : (
          <Mouth L={L} f={f} talk={motion.talk} cx={0} />
        )}
        {f.flush > 0.05 && !L.screen && (
          <g opacity={0.45 * f.flush}>
            <ellipse cx={-L.eyeDX - 18} cy={L.eyeY + 52} rx={24} ry={11} fill={P.red} />
            <ellipse cx={L.eyeDX + 18} cy={L.eyeY + 52} rx={24} ry={11} fill={P.red} />
          </g>
        )}
        {spec.extras.includes('expertGlasses') && (
          <g>
            <rect x={-L.eyeDX - L.eyeRX - 16} y={L.eyeY - L.eyeRY - 14} width={(L.eyeRX + 16) * 2} height={(L.eyeRY + 14) * 2} rx={12} fill={P.creamLight} fillOpacity={0.18} stroke={P.ink} strokeWidth={12} />
            <rect x={L.eyeDX - L.eyeRX - 16} y={L.eyeY - L.eyeRY - 14} width={(L.eyeRX + 16) * 2} height={(L.eyeRY + 14) * 2} rx={12} fill={P.creamLight} fillOpacity={0.18} stroke={P.ink} strokeWidth={12} />
            <line x1={-L.eyeDX + L.eyeRX + 16} y1={L.eyeY - 4} x2={L.eyeDX - L.eyeRX - 16} y2={L.eyeY - 4} stroke={P.ink} strokeWidth={10} />
            <path d={`M ${-L.eyeDX - L.eyeRX - 22} ${L.eyeY - L.eyeRY * 0.7} l -12 -6 M ${-L.eyeDX - L.eyeRX - 30} ${L.eyeY - L.eyeRY * 0.9} l -10 -12`} stroke={P.creamLight} strokeWidth={6} strokeLinecap="round" opacity={0.9} />
          </g>
        )}
        {spec.extras.includes('glasses') && (
          <g {...thin} strokeWidth={STROKE.thin + 1}>
            <circle cx={-L.eyeDX} cy={L.eyeY} r={L.eyeRX + 10} />
            <circle cx={L.eyeDX} cy={L.eyeY} r={L.eyeRX + 10} />
            <line x1={-L.eyeDX + L.eyeRX + 10} y1={L.eyeY} x2={L.eyeDX - L.eyeRX - 10} y2={L.eyeY} />
          </g>
        )}
      </g>
      {f.sweat > 0.05 && (
        <path opacity={f.sweat} d="M 128 -930 C 116 -900 112 -884 128 -878 C 144 -884 140 -900 128 -930 Z" fill={P.creamLight} {...line} strokeWidth={STROKE.thin} />
      )}
      {spec.extras.includes('headset') && (
        <g>
          <path d="M -122 -870 C -120 -990 120 -990 122 -870" fill="none" stroke={P.ink} strokeWidth={10} strokeLinecap="round" />
          <rect x={-136} y={-892} width={26} height={50} rx={10} fill={P.ink} />
          <path d="M -124 -852 Q -110 -790 -40 -790" fill="none" stroke={P.ink} strokeWidth={6} strokeLinecap="round" />
          <circle cx={-38} cy={-790} r={8} fill={P.red} />
        </g>
      )}
    </g>
  );
}

// ---------------------------------------------------------------- корпус и ноги

function Torso({ spec, breathe }: { spec: CharacterSpec; breathe: number }) {
  const b = spec.build;
  const top = -700;
  const bottom = top + b.torso;
  const sw = b.shoulder;
  const hw = b.hip;
  const belly = b.belly;
  const robot = spec.species === 'robot';
  const body = robot ? P.grey200 : (spec.jacket ?? spec.shirt);
  const path = `M ${-sw} ${top + 18} Q ${-sw} ${top} ${-sw + 30} ${top} L ${sw - 30} ${top} Q ${sw} ${top} ${sw} ${top + 18} C ${sw + belly} ${top + b.torso * 0.55} ${hw + belly} ${bottom - 30} ${hw} ${bottom} L ${-hw} ${bottom} C ${-hw - belly} ${bottom - 30} ${-sw - belly} ${top + b.torso * 0.55} ${-sw} ${top + 18} Z`;
  return (
    <g transform={`translate(0 ${bottom}) scale(1 ${1 + breathe * 0.012}) translate(0 ${-bottom})`}>
      <path d={path} fill={body} {...line} />
      {robot ? (
        <g>
          <rect x={-64} y={top + 50} width={128} height={110} rx={22} fill={P.grey300} {...line} strokeWidth={STROKE.thin} />
          <circle cx={0} cy={top + 105} r={20} fill={P.red} {...line} strokeWidth={STROKE.thin} />
          <line x1={-hw + 20} y1={bottom - 40} x2={hw - 20} y2={bottom - 40} {...thin} />
        </g>
      ) : (
        <g>
          {/* рубашка */}
          <path d={`M -46 ${top} L 46 ${top} L 0 ${top + 150} Z`} fill={spec.shirt} {...line} strokeWidth={STROKE.thin} />
          {spec.jacket && (
            <g>
              <path d={`M -46 ${top} L -8 ${top + 150} L -64 ${top + 96} Z`} fill={spec.jacketLapel} {...line} strokeWidth={STROKE.thin} />
              <path d={`M 46 ${top} L 8 ${top + 150} L 64 ${top + 96} Z`} fill={spec.jacketLapel} {...line} strokeWidth={STROKE.thin} />
              <circle cx={0} cy={top + 186} r={7} fill={P.ink} />
              <circle cx={0} cy={top + 226} r={7} fill={P.ink} />
            </g>
          )}
          {!spec.jacket && <line x1={0} y1={top + 150} x2={0} y2={bottom - 6} {...thin} />}
          {spec.tie && (
            <g transform={spec.look && spec.look.tieScale !== 1 ? `translate(0 ${top}) scale(${spec.look.tieScale} ${Math.min(1.45, 0.7 + spec.look.tieScale * 0.42)}) translate(0 ${-top})` : undefined}>
              <path d={`M -15 ${top + 2} L 15 ${top + 2} L 10 ${top + 24} L -10 ${top + 24} Z`} fill={spec.tie} {...line} strokeWidth={STROKE.thin} />
              <path d={`M -10 ${top + 24} L 10 ${top + 24} L 19 ${top + 150} L 0 ${top + 174} L -19 ${top + 150} Z`} fill={spec.tie} {...line} strokeWidth={STROKE.thin} />
            </g>
          )}
          {spec.extras.includes('pens') && (
            <g>
              <rect x={-sw + 52} y={top + 92} width={14} height={58} rx={5} fill={P.red} {...line} strokeWidth={STROKE.thin} />
              <rect x={-sw + 72} y={top + 84} width={14} height={66} rx={5} fill={P.creamLight} {...line} strokeWidth={STROKE.thin} />
              <rect x={-sw + 92} y={top + 98} width={14} height={52} rx={5} fill={P.grey400} {...line} strokeWidth={STROKE.thin} />
              <path d={`M ${-sw + 44} ${top + 140} L ${-sw + 116} ${top + 140}`} {...line} strokeWidth={STROKE.thin} />
            </g>
          )}
          {spec.extras.includes('pocketSquare') && <path d={`M ${sw - 78} ${top + 120} L ${sw - 40} ${top + 120} L ${sw - 46} ${top + 100} L ${sw - 58} ${top + 110} L ${sw - 70} ${top + 98} Z`} fill={P.red} {...line} strokeWidth={STROKE.thin} />}
          {spec.extras.includes('lanyard') && (
            <g>
              <path d={`M -40 ${top} L -12 ${top + 140} M 40 ${top} L 12 ${top + 140}`} stroke={P.red} strokeWidth={8} strokeLinecap="round" />
              <rect x={-28} y={top + 136} width={56} height={70} rx={8} fill={P.creamLight} {...line} strokeWidth={STROKE.thin} />
              <rect x={-18} y={top + 152} width={36} height={8} rx={4} fill={P.red} />
              <rect x={-18} y={top + 168} width={26} height={6} rx={3} fill={P.grey400} />
            </g>
          )}
          {spec.extras.includes('cardigan') && (
            <g {...thin}>
              <circle cx={-22} cy={top + 170} r={6} fill={P.grey700} />
              <circle cx={-22} cy={top + 206} r={6} fill={P.grey700} />
            </g>
          )}
        </g>
      )}
    </g>
  );
}

function Legs({ spec, walk, sit }: { spec: CharacterSpec; walk: number | null; sit: number }) {
  const b = spec.build;
  const hipY = -700 + b.torso;
  const len = (b.leg - 34) * (1 - sit * 0.62);
  const swing = walk === null ? 0 : Math.sin(walk * Math.PI * 2) * 22;
  const legX = Math.max(46, b.hip * 0.46);
  const leg = (x: number, angle: number, key: string) => (
    <g key={key} transform={`translate(${x} ${hipY}) rotate(${angle})`}>
      <rect x={-34} y={-10} width={68} height={len + 14} rx={20} fill={spec.trousers} {...line} />
      <path d={`M ${x > 0 ? -30 : -46} ${len + 4} Q ${x > 0 ? -30 : -46} ${len - 24} ${x > 0 ? 6 : -10} ${len - 24} L ${x > 0 ? 18 : 2} ${len - 24} Q ${x > 0 ? 50 : 34} ${len - 22} ${x > 0 ? 46 : 30} ${len + 4} Z`} fill={spec.shoes} {...line} />
    </g>
  );
  return <g>{[leg(-legX, swing, 'l'), leg(legX, -swing, 'r')]}</g>;
}

function Tail({ spec, t }: { spec: CharacterSpec; t: number }) {
  if (!spec.tail) return null;
  const sway = Math.sin(t * 1.6) * 10;
  const hipY = -700 + spec.build.torso;
  if (spec.species === 'fox') {
    return (
      <g transform={`rotate(${sway * 0.6} 60 ${hipY - 30})`}>
        <path d={`M 60 ${hipY - 30} C 190 ${hipY - 40} 230 ${hipY - 180} 180 ${hipY - 260} C 230 ${hipY - 150} 170 ${hipY - 50} 80 ${hipY - 10} Z`} fill={spec.fur} {...line} />
        <path d={`M 180 ${hipY - 260} C 206 ${hipY - 220} 210 ${hipY - 190} 200 ${hipY - 170} C 190 ${hipY - 200} 182 ${hipY - 230} 180 ${hipY - 260} Z`} fill={P.creamLight} />
      </g>
    );
  }
  return (
    <path
      transform={`rotate(${sway} 70 ${hipY - 20})`}
      d={`M 70 ${hipY - 20} C 170 ${hipY - 10} 200 ${hipY - 120} 170 ${hipY - 200}`}
      fill="none"
      stroke={P.ink}
      strokeWidth={34}
      strokeLinecap="round"
    />
  );
}

function TailFill({ spec, t }: { spec: CharacterSpec; t: number }) {
  if (!spec.tail || spec.species === 'fox') return null;
  const sway = Math.sin(t * 1.6) * 10;
  const hipY = -700 + spec.build.torso;
  return (
    <path
      transform={`rotate(${sway} 70 ${hipY - 20})`}
      d={`M 70 ${hipY - 20} C 170 ${hipY - 10} 200 ${hipY - 120} 170 ${hipY - 200}`}
      fill="none"
      stroke={spec.fur}
      strokeWidth={34 - S * 2}
      strokeLinecap="round"
    />
  );
}

// ---------------------------------------------------------------- сборка

export function Character({ spec, face, pose, hands, motion, uid, extra }: CharacterProps) {
  if (spec.id === 'gennady') {
    pose = { ...pose, headTilt: Math.max(-6, Math.min(6, pose.headTilt)) };
    motion = { ...motion, headMul: Math.max(0.9, Math.min(1.12, motion.headMul ?? 1)) };
  }
  const b = spec.build;
  const t = motion.t;
  const breathe = Math.sin(t * 2 * Math.PI * 0.28);
  const bob = motion.walk === null ? breathe * 2 : -Math.abs(Math.sin(motion.walk * Math.PI * 2)) * 10;
  const sitDrop = pose.sit * (b.leg - 34) * 0.62;
  const gesture = pose.gesture * Math.sin(t * 2 * Math.PI * 0.9) * 10;
  const typing = pose.typing * Math.sin(t * 2 * Math.PI * 3.2) * 6;
  const walkArm = motion.walk === null ? 0 : Math.sin(motion.walk * Math.PI * 2) * 14;
  const shoulderY = -690 - pose.shoulderLift;
  const shoulderX = b.shoulder - 22;
  const headScale = b.headScale * (motion.headMul ?? 1);
  const headPivotY = -720;
  const headTurnRot = motion.headTurn * 4 + pose.headTilt;
  const f: FaceParams = { ...face, lookY: Math.min(1, face.lookY + pose.lookDown * 0.7) };

  const arms = (
    <>
      <Arm side={-1} raise={pose.lRaise - walkArm} bend={pose.lBend + typing} hand={hands.l} spec={spec} x={-shoulderX} y={shoulderY} item={extra?.handL} />
      <Arm side={1} raise={pose.rRaise + gesture + walkArm} bend={pose.rBend - typing + gesture * 0.6} hand={hands.r} spec={spec} x={shoulderX} y={shoulderY} item={extra?.handR} />
    </>
  );

  // GENNADY 3.1: пропорции образа — тело масштабируется от ступней, голова следует за шеей
  const bx = spec.look?.bodyX ?? 1;
  const by = spec.look?.bodyY ?? 1;
  const body = (el: React.ReactNode) => (bx === 1 && by === 1 ? el : <g transform={`scale(${bx} ${by})`}>{el}</g>);
  const hipY = (-700 + b.torso) * by;
  const neckShift = headPivotY * by - headPivotY;

  return (
    <g transform={`translate(0 ${(sitDrop + bob) * by})`}>
      {body(
        <>
          <Tail spec={spec} t={t} />
          <TailFill spec={spec} t={t} />
          <g transform={`translate(0 ${-sitDrop})`}>
            <Legs spec={spec} walk={motion.walk} sit={pose.sit} />
          </g>
        </>,
      )}
      <g transform={`rotate(${pose.lean} 0 ${hipY})`}>
        {body(
          <>
            {/* шея и воротник: соединяют голову с корпусом */}
            <rect x={-42} y={-752} width={84} height={64} rx={14} fill={spec.species === 'robot' ? P.grey400 : spec.fur} {...line} />
            <Torso spec={spec} breathe={breathe} />
            {spec.species !== 'robot' && (
              <g>
                <path d={`M -52 -712 L -2 -700 L -30 -672 Z`} fill={spec.shirt} {...line} strokeWidth={STROKE.thin} />
                <path d={`M 52 -712 L 2 -700 L 30 -672 Z`} fill={spec.shirt} {...line} strokeWidth={STROKE.thin} />
              </g>
            )}
            {extra?.body}
            {pose.crossed < 0.5 && arms}
          </>,
        )}
        <g transform={`translate(0 ${neckShift}) translate(0 ${headPivotY}) rotate(${headTurnRot}) scale(${headScale}) translate(0 ${-headPivotY}) translate(0 ${-pose.shoulderLift * 0.4 * by})`}>
          <Head spec={spec} face={f} motion={motion} uid={uid} />
          {extra?.head}
        </g>
        {pose.crossed >= 0.5 && body(arms)}
      </g>
    </g>
  );
}

/** Пропорции для размещения: высота персонажа в единицах (до кончиков ушей). */
export function characterHeight(spec: CharacterSpec): number {
  if (spec.look) return Math.round(720 * spec.look.bodyY + 310 * spec.build.headScale);
  return spec.species === 'rabbit' ? 1200 : 1030;
}

export type CharacterElement = React.ReactElement;
