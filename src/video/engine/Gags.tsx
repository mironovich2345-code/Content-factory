import { headCenterOf, headTopOf } from '../characters/specs.js';
import { Prop } from '../props/Props.js';
import { FONT_FAMILY, PALETTE as P, STROKE } from '../style/tokens.js';
import { activeGags, gagEnvelope, type GagT } from './gagMath.js';
import type { ActorState } from './sample.js';
import type { SceneT } from './schema.js';

/**
 * GENNADY 3.1: библиотека гиперболизированных анимаций. Всё рисуется теми же линиями и палитрой, что и мир
 * Геннадия (кремовый, чёрный контур, красный акцент), — гэги усиливают комедию, но не выбиваются из стиля.
 */

const line = { stroke: P.ink, strokeWidth: STROKE.main, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
const easeOut = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;
const easeIn = (k: number) => Math.min(1, Math.max(0, k)) ** 2;

interface Anchor {
  x: number;
  y: number;
  top: number;
  s: number;
}

function anchorOf(g: GagT, actors: ActorState[]): Anchor {
  const a = g.actor ? actors.find((x) => x.ref === g.actor) : undefined;
  if (!a) return { x: g.x, y: g.y, top: g.y - 300 * g.scale, s: g.scale };
  const k = a.scale * (1 - a.squash);
  // размер гэга — от размера головы (с учётом образа), с запасом для читаемости на телефоне
  return { x: a.x, y: a.y - headCenterOf(a.spec) * k, top: a.y - headTopOf(a.spec) * k, s: a.scale * g.scale * 1.5 * a.spec.build.headScale };
}

function Dust({ age, x, y, s }: { age: number; x: number; y: number; s: number }) {
  if (age < 0 || age > 0.7) return null;
  const k = age / 0.7;
  return (
    <g opacity={1 - k}>
      {[-1, -0.5, 0.5, 1].map((d, i) => (
        <circle key={i} cx={x + d * (120 + 260 * easeOut(k)) * s} cy={y - 30 * s - 40 * k * s} r={(40 + 50 * k) * s} fill={P.creamDark} {...line} strokeWidth={STROKE.thin} />
      ))}
    </g>
  );
}

function Star({ x, y, r, rot = 0 }: { x: number; y: number; r: number; rot?: number }) {
  const pts = Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * Math.PI * 2 + rot;
    const rr = i % 2 ? r * 0.45 : r;
    return `${x + Math.cos(a) * rr},${y + Math.sin(a) * rr}`;
  }).join(' ');
  return <polygon points={pts} fill={P.red} {...line} />;
}

function Label({ text, x, y, fs, fill = P.creamLight }: { text: string; x: number; y: number; fs: number; fill?: string }) {
  return (
    <text x={x} y={y} textAnchor="middle" dominantBaseline="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={fill}>
      {text}
    </text>
  );
}

/** Огромный предмет падает сверху: ускорение, сплющивание при ударе, пыль и звезда удара. */
function GiantDrop({ g, age }: { g: GagT; age: number }) {
  const fall = 0.32;
  const s = 3.1 * g.scale;
  const y = age < fall ? -700 + (g.y + 700) * easeIn(age / fall) : g.y;
  const hit = age - fall;
  const sq = hit > 0 && hit < 0.35 ? Math.sin((hit / 0.35) * Math.PI) * 0.22 * (1 - hit / 0.35) : 0;
  return (
    <g>
      <g transform={`translate(${g.x} ${y}) scale(${s * (1 + sq)} ${s * (1 - sq)})`}>
        <Prop type={g.object ?? 'documents'} t={age} text={g.text} />
      </g>
      {hit > 0 && hit < 0.25 && <Star x={g.x + 170 * g.scale} y={g.y - 160 * g.scale} r={70 * g.scale * (1 + hit * 2)} rot={hit * 3} />}
      <Dust age={hit} x={g.x} y={g.y} s={g.scale} />
    </g>
  );
}

/** Башня бумаг растёт до потолка и раскачивается; верхние листы слетают. */
function GiantStack({ g, age }: { g: GagT; age: number }) {
  const grow = easeOut(age / Math.max(0.4, g.d * 0.55));
  const n = Math.round(4 + 26 * grow);
  const sheet = 34 * g.scale;
  const w = 300 * g.scale;
  const sway = Math.sin(age * 5) * 4 * grow;
  return (
    <g transform={`rotate(${sway} ${g.x} ${g.y})`}>
      {Array.from({ length: n }, (_, i) => {
        const off = Math.sin(i * 1.7) * 18 * g.scale * (i / n);
        return <rect key={i} x={g.x - w / 2 + off} y={g.y - (i + 1) * sheet} width={w} height={sheet - 4} rx={4} fill={i % 5 === 4 ? P.creamDark : P.creamLight} {...line} strokeWidth={STROKE.thin} />;
      })}
      {g.text && (
        <g transform={`translate(${g.x} ${g.y - n * sheet * 0.5})`}>
          <rect x={-w * 0.42} y={-36 * g.scale} width={w * 0.84} height={72 * g.scale} rx={10} fill={P.red} {...line} strokeWidth={STROKE.thin} />
          <Label text={g.text} x={0} y={2} fs={40 * g.scale} />
        </g>
      )}
      {grow > 0.9 &&
        [0, 1, 2].map((i) => {
          const k = ((age * 0.9 + i * 0.33) % 1);
          return <rect key={i} x={g.x + (i - 1) * 120 + k * 260} y={g.y - n * sheet - 40 + k * 300} width={120 * g.scale} height={80 * g.scale} rx={4} fill={P.creamLight} {...line} strokeWidth={STROKE.thin} transform={`rotate(${k * 260} ${g.x} ${g.y - n * sheet})`} opacity={1 - k} />;
        })}
    </g>
  );
}

/** Гигантские часы: стрелки бешено крутятся, циферблат дрожит. */
function GiantClock({ g, age, e }: { g: GagT; age: number; e: number }) {
  const r = 300 * g.scale * e;
  const shake = Math.sin(age * 40) * 6 * g.scale;
  return (
    <g transform={`translate(${g.x + shake} ${g.y})`}>
      <circle r={r + 24 * g.scale} fill={P.red} {...line} />
      <circle r={r} fill={P.creamLight} {...line} />
      {Array.from({ length: 12 }, (_, i) => (
        <line key={i} x1={Math.cos((i / 12) * Math.PI * 2) * r * 0.82} y1={Math.sin((i / 12) * Math.PI * 2) * r * 0.82} x2={Math.cos((i / 12) * Math.PI * 2) * r * 0.94} y2={Math.sin((i / 12) * Math.PI * 2) * r * 0.94} {...line} strokeWidth={STROKE.thin + 2} />
      ))}
      <line x1={0} y1={0} x2={0} y2={-r * 0.55} {...line} strokeWidth={18 * g.scale} transform={`rotate(${age * 720})`} />
      <line x1={0} y1={0} x2={0} y2={-r * 0.8} {...line} strokeWidth={10 * g.scale} transform={`rotate(${age * 4320})`} stroke={P.red} />
      <circle r={18 * g.scale} fill={P.ink} />
      {g.text && <Label text={g.text} x={0} y={r * 0.45} fs={44 * g.scale} fill={P.ink} />}
    </g>
  );
}

/** Пар из ушей: клубы поднимаются и растут. */
function Steam({ a, age }: { a: Anchor; age: number }) {
  return (
    <g>
      {[-1, 1].map((side) =>
        [0, 1, 2, 3].map((i) => {
          const k = (age * 1.6 + i * 0.25) % 1;
          const x = a.x + side * (150 + 90 * k) * a.s;
          const y = a.y - (60 + 260 * k) * a.s;
          return <circle key={`${side}${i}`} cx={x} cy={y} r={(26 + 60 * k) * a.s} fill={P.creamLight} {...line} strokeWidth={STROKE.thin} opacity={1 - k * 0.8} />;
        }),
      )}
    </g>
  );
}

/** Фонтан пота: капли разлетаются дугами. */
function SweatRain({ a, age }: { a: Anchor; age: number }) {
  return (
    <g>
      {Array.from({ length: 10 }, (_, i) => {
        const k = (age * 1.4 + i * 0.1) % 1;
        const dir = (i % 2 ? 1 : -1) * (0.4 + (i % 5) * 0.18);
        const x = a.x + dir * 360 * k * a.s;
        const y = a.top + (-200 * k + 520 * k * k) * a.s;
        return <path key={i} transform={`translate(${x} ${y}) scale(${a.s * 1.3})`} d="M 0 -26 C -12 -6 -16 6 0 12 C 16 6 12 -6 0 -26 Z" fill={P.creamLight} {...line} strokeWidth={STROKE.thin} opacity={1 - k * 0.6} />;
      })}
    </g>
  );
}

/** Линии шока вокруг головы (пульсируют). */
function ShockLines({ a, age }: { a: Anchor; age: number }) {
  const pulse = 1 + 0.12 * Math.sin(age * 22);
  return (
    <g>
      {Array.from({ length: 14 }, (_, i) => {
        const ang = (i / 14) * Math.PI * 2;
        const r1 = 260 * a.s * pulse;
        const r2 = 360 * a.s * pulse;
        return <line key={i} x1={a.x + Math.cos(ang) * r1} y1={a.y + Math.sin(ang) * r1} x2={a.x + Math.cos(ang) * r2} y2={a.y + Math.sin(ang) * r2} {...line} strokeWidth={STROKE.main + 3} stroke={i % 3 ? P.ink : P.red} />;
      })}
    </g>
  );
}

/** Деньги «на крыльях» улетают из кадра. */
function WingedMoney({ g, a, age }: { g: GagT; a: Anchor; age: number }) {
  return (
    <g>
      {[0, 1, 2, 3].map((i) => {
        const k = Math.max(0, age - i * 0.15) / Math.max(0.5, g.d - 0.2);
        const x = a.x + (i - 1.5) * 90 * a.s + k * 520 * a.s + Math.sin(k * 9 + i) * 40 * a.s;
        const y = a.top - k * 900 * a.s;
        const flap = Math.sin(age * 26 + i) * 30;
        return (
          <g key={i} transform={`translate(${x} ${y}) scale(${a.s * 1.4})`}>
            <path d="M -10 -10 Q -60 -60 -90 -20 Q -60 -24 -40 0 Z" fill={P.creamLight} {...line} strokeWidth={STROKE.thin} transform={`rotate(${flap} -10 -10)`} />
            <path d="M 10 -10 Q 60 -60 90 -20 Q 60 -24 40 0 Z" fill={P.creamLight} {...line} strokeWidth={STROKE.thin} transform={`rotate(${-flap} 10 -10)`} />
            <rect x={-46} y={-24} width={92} height={50} rx={6} fill={P.grey300} {...line} strokeWidth={STROKE.thin} />
            <Label text="₽" x={0} y={2} fs={34} fill={P.ink} />
          </g>
        );
      })}
    </g>
  );
}

function Gear({ x, y, r, rot, fill }: { x: number; y: number; r: number; rot: number; fill: string }) {
  const teeth = Array.from({ length: 8 }, (_, i) => <rect key={i} x={-r * 0.18} y={-r * 1.28} width={r * 0.36} height={r * 0.4} rx={4} fill={fill} {...line} strokeWidth={STROKE.thin} transform={`rotate(${i * 45})`} />);
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot})`}>
      {teeth}
      <circle r={r} fill={fill} {...line} strokeWidth={STROKE.thin} />
      <circle r={r * 0.35} fill={P.cream} {...line} strokeWidth={STROKE.thin} />
    </g>
  );
}

/** Шестерёнки над головой: «мозг работает на пределе». */
function BrainGears({ a, age, e }: { a: Anchor; age: number; e: number }) {
  const s = a.s * e;
  return (
    <g>
      <Gear x={a.x - 70 * a.s} y={a.top - 150 * a.s} r={70 * s} rot={age * 200} fill={P.grey300} />
      <Gear x={a.x + 70 * a.s} y={a.top - 200 * a.s} r={52 * s} rot={-age * 270 + 20} fill={P.red} />
      <Gear x={a.x + 10 * a.s} y={a.top - 300 * a.s} r={40 * s} rot={age * 350} fill={P.grey400} />
    </g>
  );
}

/** Гиря с надписью падает на голову (персонаж сплющивается — actorGagEffect). */
function Weight({ g, a, age }: { g: GagT; a: Anchor; age: number }) {
  const fall = 0.3;
  const y = age < fall ? a.top - 1200 + 1200 * easeIn(age / fall) : a.top;
  const w = 260 * a.s;
  return (
    <g>
      <g transform={`translate(${a.x} ${y})`}>
        <path d={`M ${-w * 0.25} ${-w * 0.75} Q 0 ${-w * 1.05} ${w * 0.25} ${-w * 0.75}`} fill="none" {...line} strokeWidth={22 * a.s} />
        <path d={`M ${-w * 0.42} ${-w * 0.78} L ${w * 0.42} ${-w * 0.78} L ${w * 0.6} 0 L ${-w * 0.6} 0 Z`} fill={P.ink} {...line} />
        <Label text={g.text ?? '1000 кг'} x={0} y={-w * 0.36} fs={(g.text && g.text.length > 6 ? 40 : 54) * a.s} />
      </g>
      {age > fall && age < fall + 0.25 && <Star x={a.x + w * 0.7} y={a.top - w * 0.3} r={60 * a.s} rot={age * 4} />}
    </g>
  );
}

/** Карьерная лестница без ступенек: одна ступенька отваливается и падает. */
function BrokenLadder({ g, age, e }: { g: GagT; age: number; e: number }) {
  const h = 900 * g.scale * e;
  const w = 220 * g.scale;
  const rungs = 9;
  const missing = new Set([3, 5, 6]);
  const fallK = Math.max(0, age - 0.5);
  return (
    <g transform={`translate(${g.x} ${g.y})`}>
      <line x1={-w / 2} y1={0} x2={-w / 2 + 20} y2={-h} {...line} strokeWidth={18 * g.scale} />
      <line x1={w / 2} y1={0} x2={w / 2 - 20} y2={-h} {...line} strokeWidth={18 * g.scale} />
      {Array.from({ length: rungs }, (_, i) => {
        if (missing.has(i)) return null;
        const y = -((i + 1) / (rungs + 1)) * h;
        if (i === 7 && fallK > 0) {
          const dy = 900 * fallK * fallK * g.scale;
          return <line key={i} x1={-w / 2 + 14} y1={y + dy} x2={w / 2 - 14} y2={y + dy + 30} {...line} strokeWidth={14 * g.scale} stroke={P.red} transform={`rotate(${fallK * 240} 0 ${y + dy})`} opacity={Math.max(0, 1 - fallK)} />;
        }
        return <line key={i} x1={-w / 2 + 14} y1={y} x2={w / 2 - 14} y2={y} {...line} strokeWidth={14 * g.scale} />;
      })}
      {g.text && (
        <g transform={`translate(0 ${-h - 70 * g.scale})`}>
          <rect x={-150 * g.scale} y={-38 * g.scale} width={300 * g.scale} height={76 * g.scale} rx={12} fill={P.red} {...line} strokeWidth={STROKE.thin} />
          <Label text={g.text} x={0} y={2} fs={38 * g.scale} />
        </g>
      )}
    </g>
  );
}

/** Огромная лампочка-идея над головой: загорается с лучами. */
function BigBulb({ a, age, e }: { a: Anchor; age: number; e: number }) {
  const s = a.s * e * 1.5;
  const lit = age > 0.25;
  const cx = a.x;
  const cy = a.top - 230 * a.s;
  return (
    <g>
      {lit &&
        Array.from({ length: 10 }, (_, i) => {
          const ang = (i / 10) * Math.PI * 2 + age;
          const r1 = 150 * s;
          const r2 = (200 + 25 * Math.sin(age * 12 + i)) * s;
          return <line key={i} x1={cx + Math.cos(ang) * r1} y1={cy + Math.sin(ang) * r1} x2={cx + Math.cos(ang) * r2} y2={cy + Math.sin(ang) * r2} {...line} strokeWidth={STROKE.main + 2} stroke={P.red} />;
        })}
      <circle cx={cx} cy={cy} r={120 * s} fill={lit ? P.creamLight : P.grey300} {...line} />
      <rect x={cx - 50 * s} y={cy + 100 * s} width={100 * s} height={70 * s} rx={10} fill={P.grey400} {...line} strokeWidth={STROKE.thin} />
      <path d={`M ${cx - 36 * s} ${cy + 30 * s} L ${cx - 12 * s} ${cy - 30 * s} L ${cx + 12 * s} ${cy + 30 * s} L ${cx + 36 * s} ${cy - 30 * s}`} fill="none" {...line} strokeWidth={STROKE.thin + 2} stroke={lit ? P.red : P.ink} />
    </g>
  );
}

/** Слой гэгов сцены (внутри мира: двигается вместе с камерой). Гэги «голова/масштаб/лицо» применены в sampleActor. */
export function GagLayer({ scene, actors, t }: { scene: SceneT; actors: ActorState[]; t: number }) {
  const list = activeGags(scene, t);
  if (!list.length) return null;
  return (
    <g>
      {list.map((g, i) => {
        const age = t - g.t;
        const e = Math.max(0, gagEnvelope(age, g.d));
        const a = anchorOf(g, actors);
        switch (g.type) {
          case 'giantDrop':
            return <GiantDrop key={i} g={g} age={age} />;
          case 'giantStack':
            return <GiantStack key={i} g={g} age={age} />;
          case 'giantClock':
            return <GiantClock key={i} g={g} age={age} e={e} />;
          case 'steam':
            return <Steam key={i} a={a} age={age} />;
          case 'sweatRain':
            return <SweatRain key={i} a={a} age={age} />;
          case 'shockLines':
          case 'jawDrop':
            return <ShockLines key={i} a={a} age={age} />;
          case 'wingedMoney':
            return <WingedMoney key={i} g={g} a={a} age={age} />;
          case 'brainGears':
            return <BrainGears key={i} a={a} age={age} e={e} />;
          case 'weight':
            return <Weight key={i} g={g} a={a} age={age} />;
          case 'brokenLadder':
            return <BrokenLadder key={i} g={g} age={age} e={e} />;
          case 'bigBulb':
            return <BigBulb key={i} a={a} age={age} e={e} />;
          default:
            return null;
        }
      })}
    </g>
  );
}

/** Комедийные переходы входа сцены (кадры от начала сцены). */
export function comedicTransition(kind: SceneT['transitionIn'], frame: number): { dx: number; scale: number; rotate: number; flash: number; iris: number | null; streaks: number } {
  const id = { dx: 0, scale: 1, rotate: 0, flash: 0, iris: null as number | null, streaks: 0 };
  switch (kind) {
    case 'whip':
      return frame < 9 ? { ...id, dx: 1100 * (1 - easeOut(frame / 9)), streaks: 1 - frame / 9 } : id;
    case 'smash':
      return frame < 8 ? { ...id, scale: 1.55 - 0.55 * easeOut(frame / 8), flash: Math.max(0, 1 - frame / 5) } : id;
    case 'iris':
      return frame < 14 ? { ...id, iris: 40 + 1160 * easeOut(frame / 14) } : id;
    case 'spin':
      return frame < 12 ? { ...id, rotate: -200 * (1 - easeOut(frame / 12)), scale: 0.35 + 0.65 * easeOut(frame / 12) } : id;
    default:
      return id;
  }
}
