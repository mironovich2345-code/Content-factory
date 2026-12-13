import React, { createContext, useContext } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Character, type MotionState } from '../video/characters/Character.js';
import { specFor, type LookId } from '../video/characters/specs.js';
import { EMOTION_PARAMS, type Emotion } from '../video/rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS, type Pose } from '../video/rig/poses.js';
import { Prop as PropBase, type PropType } from '../video/props/Props.js';
import { Location as LocationBase, FLOOR_Y, type LocationId } from '../video/locations/Locations.js';
import { PALETTE, FRAME, SAFE, FONT_FAMILY } from '../video/style/tokens.js';
import { blinkAt } from '../video/engine/sample.js';
import { SAFE_ZONES } from '../video/engine/safeZones.js';

/**
 * CF-09: единственный API, доступный сгенерированной анимации (`import … from '@cf/kit'`).
 * Фирменный стиль, персонаж Геннадий, реквизит и локации — готовые, внешность не генерируется заново.
 */

export interface SceneLine { id: string; text: string; actor: string; t: number; d: number }
export interface SceneInfo {
  id: string;
  /** Длительность сцены, с. */
  duration: number;
  fps: number;
  /** Реплики сцены; t — секунды от начала сцены. */
  lines: SceneLine[];
  look: LookId;
  /** CF-09.6: SVG-ресурсы вселенной клиента (прошли фильтр при загрузке библиотеки). */
  assets?: Record<string, { svg: string; width: number; height: number }>;
}
const Ctx = createContext<SceneInfo | null>(null);
export const SceneProvider = Ctx.Provider;

/** Сведения о сцене и текущем времени: `t` — секунды от начала сцены, `progress` 0…1. */
export function useScene(): SceneInfo & { t: number; frame: number; progress: number; speaking: (actor?: string) => boolean; line: SceneLine | undefined } {
  const info = useContext(Ctx);
  const frame = useCurrentFrame();
  const cfg = useVideoConfig();
  if (!info) throw new Error('useScene вне сцены');
  const t = frame / cfg.fps;
  const line = info.lines.find((l) => t >= l.t && t < l.t + l.d);
  return { ...info, t, frame, progress: Math.min(1, t / info.duration), line, speaking: (actor) => !!info.lines.some((l) => t >= l.t && t < l.t + l.d && (!actor || l.actor === actor)) };
}

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
export const easeInOut = (x: number): number => { const k = clamp01(x); return k * k * (3 - 2 * k); };
export const easeOutBack = (x: number): number => { const k = clamp01(x) - 1; return 1 + 2.70158 * k * k * k + 1.70158 * k * k; };

export { PALETTE, FRAME, SAFE, FLOOR_Y, FONT_FAMILY };
export const SAFE_ZONE = { top: SAFE_ZONES.top, bottom: SAFE_ZONES.bottom, left: SAFE_ZONES.left, right: SAFE_ZONES.right } as const;
export type { Emotion, Pose, PropType, LocationId };

export interface GennadyProps {
  /** Позиция ступней в кадре 1080×1920. */
  x?: number; y?: number; scale?: number;
  emotion?: Emotion; pose?: Pose;
  /** 1 — смотрит вправо, −1 — влево. */
  facing?: 1 | -1;
  /** Говорит сейчас (рот двигается). Если не задано — по репликам сцены. */
  talking?: boolean;
  lookX?: number; lookY?: number; headTurn?: number;
  /** Ходьба (шаги идут от времени сцены). */
  walking?: boolean;
  rotate?: number; opacity?: number;
  /** Другой персонаж библиотеки (boss, sales, client, employee, ai). */
  character?: string;
}

/** Геннадий (или другой персонаж библиотеки). Лёгкое «дыхание» и моргание включены. */
export function Gennady({ x = 540, y = 1600, scale = 0.78, emotion = 'neutral', pose = 'stand', facing = 1, talking, lookX = 0, lookY = 0, headTurn = 0, walking = false, rotate = 0, opacity = 1, character = 'gennady' }: GennadyProps): React.ReactElement {
  const sc = useScene();
  const spec = specFor(character, sc.look);
  const speak = talking ?? sc.speaking(character === 'gennady' ? undefined : character);
  const talk = speak ? 0.5 + 0.5 * Math.sin(sc.t * 17) * Math.cos(sc.t * 5.3 + 1) : 0;
  const motion: MotionState = { t: sc.t, blink: blinkAt(character, sc.t), headTurn, talk: Math.max(0, talk), walk: walking ? sc.t * 1.7 : null, lookX, lookY, browBounce: 0 };
  return (
    <g transform={`translate(${x} ${y})`} opacity={opacity}>
      <g transform={`rotate(${rotate}) scale(${scale * facing} ${scale})`}>
        <Character spec={spec} face={EMOTION_PARAMS[emotion]} pose={POSE_PARAMS[pose]} hands={POSE_HANDS[pose]} motion={motion} uid={`g-${character}-${Math.round(x)}`} />
      </g>
    </g>
  );
}

/** Предмет из библиотеки реквизита в точке (x, y) — центр основания. */
export function Prop({ type, x, y, scale = 1, rotate = 0, opacity = 1, ...params }: { type: PropType; x: number; y: number; scale?: number; rotate?: number; opacity?: number; text?: string; values?: number[]; progress?: number; alert?: boolean; lit?: boolean }): React.ReactElement {
  const sc = useScene();
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotate}) scale(${scale})`} opacity={opacity}>
      <PropBase type={type} t={sc.t} {...params} />
    </g>
  );
}

/** Фон-локация (cabinet, openOffice, meetingRoom, salesDept, bossOffice, abstract, bedroom…). */
export function Location({ id }: { id: LocationId }): React.ReactElement {
  const sc = useScene();
  return <LocationBase id={id} t={sc.t} />;
}

/**
 * CF-09.6: виртуальная камера. Оборачивает содержимое сцены (персонажей, предметы, локацию) и плавно меняет масштаб и точку фокуса
 * от (zoom0, x0, y0) к (zoom1, x1, y1) за время сцены (или между t0 и t1). Масштаб 1…1.6; границы кадра не обнажаются.
 * Субтитры рисует система поверх — камера их не затрагивает.
 */
export function Camera({ zoom0 = 1, zoom1 = 1, x0 = 540, y0 = 960, x1, y1, t0 = 0, t1, children }: { zoom0?: number; zoom1?: number; x0?: number; y0?: number; x1?: number; y1?: number; t0?: number; t1?: number; children?: React.ReactNode }): React.ReactElement {
  const sc = useScene();
  const k = easeInOut((sc.t - t0) / Math.max(0.1, (t1 ?? sc.duration) - t0));
  const z = Math.max(1, Math.min(1.6, lerp(zoom0, zoom1, k)));
  const hw = FRAME.width / 2 / z, hh = FRAME.height / 2 / z;
  const fx = Math.max(hw, Math.min(FRAME.width - hw, lerp(x0, x1 ?? x0, k)));
  const fy = Math.max(hh, Math.min(FRAME.height - hh, lerp(y0, y1 ?? y0, k)));
  return <g transform={`translate(${FRAME.width / 2} ${FRAME.height / 2}) scale(${z}) translate(${-fx} ${-fy})`}>{children}</g>;
}

/** CF-09.6: собственная графика вселенной (предмет/локация из библиотеки клиента). Разметку берёт из доверенных данных сцены, не из кода GPT. */
export function Asset({ id, x = 0, y = 0, scale = 1, rotate = 0, opacity = 1 }: { id: string; x?: number; y?: number; scale?: number; rotate?: number; opacity?: number }): React.ReactElement | null {
  const a = useScene().assets?.[id];
  if (!a) return null;
  return <g transform={`translate(${x} ${y}) rotate(${rotate}) scale(${scale})`} opacity={opacity} dangerouslySetInnerHTML={{ __html: a.svg }} />;
}

/** Холст сцены 1080×1920: SVG на весь кадр; внутри — svg-элементы, Gennady, Prop, Location. */
export function Stage({ background = PALETTE.cream, children }: { background?: string; children?: React.ReactNode }): React.ReactElement {
  return (
    <AbsoluteFill style={{ background }}>
      <svg width={FRAME.width} height={FRAME.height} viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} style={{ position: 'absolute', left: 0, top: 0 }}>
        {children}
      </svg>
    </AbsoluteFill>
  );
}
