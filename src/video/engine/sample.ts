import { type CharacterSpec, specFor } from '../characters/specs.js';
import { actorGagEffect } from './gagMath.js';
import type { MotionState } from '../characters/Character.js';
import { EMOTION_PARAMS, type Emotion, type FaceParams, mixFace } from '../rig/emotions.js';
import { mixPose, POSE_HANDS, POSE_PARAMS, type Hand, type Pose, type PoseParams } from '../rig/poses.js';
import type { ActorT, EpisodeT, LineT, SceneT } from './schema.js';

/**
 * Чистые функции выборки состояния по времени: треки актёров, камера, речь, моргание.
 * Не зависят от React/Remotion — тестируются юнит-тестами.
 */

export const BLEND_SEC = 0.35;

export function easeInOut(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

type Key = ActorT['track'][number];

/** Числовое поле трека: плавная интерполяция между ключами, где поле задано. */
export function sampleNumber(track: readonly Key[], field: 'x' | 'y' | 'scale' | 'headTurn' | 'lookX' | 'lookY' | 'opacity' | 'rotate', t: number, def: number): number {
  const keys = track.filter((k) => k[field] !== undefined).sort((a, b) => a.t - b.t);
  if (!keys.length) return def;
  if (t <= keys[0]!.t) return keys[0]![field] as number;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const k = b.t === a.t ? 1 : easeInOut((t - a.t) / (b.t - a.t));
      return (a[field] as number) + ((b[field] as number) - (a[field] as number)) * k;
    }
  }
  return keys[keys.length - 1]![field] as number;
}

/** Дискретное поле (эмоция, поза, ходьба): значение и плавное смешивание с предыдущим. */
export function sampleDiscrete<T>(track: readonly Key[], field: 'emotion' | 'pose' | 'walk' | 'facing', t: number, def: T): { prev: T; cur: T; k: number } {
  const keys = track.filter((k) => k[field] !== undefined).sort((a, b) => a.t - b.t);
  let prev = def;
  let cur = def;
  let since = Infinity;
  let first = true;
  for (const key of keys) {
    if (key.t <= t) {
      // первый ключ задаёт исходное состояние сцены — без перехода от значения по умолчанию
      prev = first && key.t <= 0.05 ? (key[field] as T) : cur;
      cur = key[field] as T;
      since = t - key.t;
      first = false;
    }
  }
  const k = since === Infinity ? 1 : Math.min(1, since / BLEND_SEC);
  return { prev, cur, k: easeInOut(k) };
}

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967295;
}

/** Моргание: детерминированно, раз в ~3–4 с, у каждого актёра своя фаза. */
export function blinkAt(ref: string, t: number): number {
  const period = 3.1 + hash(ref) * 1.4;
  const phase = (t + hash(ref + 'p') * period) % period;
  const d = 0.16;
  if (phase > d) return 0;
  return 1 - Math.abs(phase / d - 0.5) * 2;
}

export interface TalkSample {
  /** Открытость рта 0…1. */
  open: number;
  /** Активная реплика (для субтитров). */
  line?: LineT;
  /** Источник: огибающая аудио или процедурная анимация по таймингу реплики. */
  source: 'audio-envelope' | 'procedural' | 'silent';
}

/**
 * Рот при речи. Если есть огибающая громкости аудио — по амплитуде (НЕ фонемная синхронизация).
 * Без аудио — процедурно по таймингу реплики: ритм «слогов» по гласным текста.
 */
export function talkAt(lines: readonly LineT[], ref: string, t: number, envelope?: { values: number[]; fps: number; offsetSec: number }): TalkSample {
  const line = lines.find((l) => l.actor === ref && t >= l.t && t <= l.t + l.d);
  if (!line) return { open: 0, source: 'silent' };
  const local = t - line.t;
  const edge = Math.min(1, local / 0.08, (line.d - local) / 0.08);
  if (envelope && envelope.values.length) {
    const i = Math.floor((envelope.offsetSec + t) * envelope.fps);
    const v = envelope.values[Math.min(envelope.values.length - 1, Math.max(0, i))] ?? 0;
    return { open: Math.min(1, v * 1.6) * edge, line, source: 'audio-envelope' };
  }
  const chars = [...line.text];
  const vowels = /[аеёиоуыэюяaeiou]/i;
  const pos = Math.min(chars.length - 1, Math.floor((local / line.d) * chars.length));
  const ch = chars[pos] ?? ' ';
  const syllable = 0.5 + 0.5 * Math.sin(local * 2 * Math.PI * 4.2);
  const base = /[\s.,!?…—]/.test(ch) ? 0.1 : vowels.test(ch) ? 0.9 : 0.55;
  return { open: Math.min(1, base * (0.55 + 0.45 * syllable)) * Math.max(0, edge), line, source: 'procedural' };
}

export interface ActorState {
  ref: string;
  spec: CharacterSpec;
  x: number;
  y: number;
  scale: number;
  /** GENNADY 3.1: сплющивание гэгом «гиря», 0…0,4. */
  squash: number;
  facing: 1 | -1;
  /** Наклон всего персонажа вокруг ступней, ° (лежит, падает, отшатывается). */
  rotate: number;
  opacity: number;
  face: FaceParams;
  pose: PoseParams;
  hands: { r: Hand; l: Hand };
  motion: MotionState;
  talkSource: TalkSample['source'];
  /** Время с последнего «облачка» (для эффекта исчезновения). */
  poofAge: number | null;
  /** Текущий значок над головой и его возраст. */
  mark: { kind: string; age: number } | null;
  /** Время с последней реакции «пружинкой». */
  popAge: number | null;
  z: number;
}

export function sampleActor(ep: EpisodeT, scene: SceneT, actor: ActorT, t: number, envelope?: Parameters<typeof talkAt>[3]): ActorState {
  const castEntry = ep.cast.find((c) => c.id === actor.ref);
  const spec = specFor(castEntry?.character ?? 'gennady', ep.look);
  const tr = actor.track;
  const emo = sampleDiscrete<Emotion>(tr, 'emotion', t, 'neutral');
  const pose = sampleDiscrete<Pose>(tr, 'pose', t, 'stand');
  const walk = sampleDiscrete<boolean>(tr, 'walk', t, false);
  const facing = sampleDiscrete<1 | -1>(tr, 'facing', t, 1);
  const talk = talkAt(scene.lines, actor.ref, t, envelope);
  const gag = actorGagEffect(scene, actor.ref, t);
  const face0 = mixFace(EMOTION_PARAMS[emo.prev], EMOTION_PARAMS[emo.cur], emo.k);
  const poofKeys = tr.filter((k) => k.poof && k.t <= t);
  const lastPoof = poofKeys.length ? poofKeys[poofKeys.length - 1]! : null;
  return {
    ref: actor.ref,
    spec,
    x: sampleNumber(tr, 'x', t, 540),
    y: sampleNumber(tr, 'y', t, 1600),
    scale: sampleNumber(tr, 'scale', t, 0.78) * gag.scaleMul,
    facing: facing.cur,
    rotate: sampleNumber(tr, 'rotate', t, 0),
    opacity: sampleNumber(tr, 'opacity', t, 1),
    face: gag.face ? gag.face(face0) : face0,
    squash: gag.squash,
    pose: mixPose(POSE_PARAMS[pose.prev], POSE_PARAMS[pose.cur], pose.k),
    hands: pose.k < 0.5 ? POSE_HANDS[pose.prev] : POSE_HANDS[pose.cur],
    motion: {
      t,
      blink: blinkAt(actor.ref, t),
      headTurn: sampleNumber(tr, 'headTurn', t, 0),
      talk: talk.open,
      walk: walk.cur ? t * 1.7 : null,
      lookX: sampleNumber(tr, 'lookX', t, 0),
      lookY: sampleNumber(tr, 'lookY', t, 0),
      browBounce: talk.line ? Math.max(0, 1 - (t - talk.line.t) / 0.25) : 0,
      ...(gag.headMul !== 1 ? { headMul: gag.headMul } : {}),
    },
    talkSource: talk.source,
    poofAge: lastPoof ? t - lastPoof.t : null,
    mark: (() => {
      const ks = tr.filter((k) => k.mark !== undefined && k.t <= t);
      const last = ks[ks.length - 1];
      return last && last.mark !== 'none' ? { kind: last.mark!, age: t - last.t } : null;
    })(),
    popAge: (() => {
      const ks = tr.filter((k) => k.pop && k.t <= t);
      return ks.length ? t - ks[ks.length - 1]!.t : null;
    })(),
    z: actor.z,
  };
}

export function sampleCamera(scene: SceneT, t: number): { zoom: number; x: number; y: number; shake: number; rotate: number } {
  const keys = [...scene.camera].sort((a, b) => a.t - b.t);
  const at = (f: 'zoom' | 'x' | 'y' | 'shake' | 'rotate') => {
    if (t <= keys[0]!.t) return keys[0]![f];
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i]!;
      const b = keys[i + 1]!;
      if (t >= a.t && t <= b.t) return a[f] + (b[f] - a[f]) * easeInOut((t - a.t) / Math.max(1e-6, b.t - a.t));
    }
    return keys[keys.length - 1]![f];
  };
  return { zoom: at('zoom'), x: at('x'), y: at('y'), shake: at('shake'), rotate: at('rotate') };
}

/** Начало каждой сцены в секундах. */
export function sceneStarts(ep: EpisodeT): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const s of ep.scenes) {
    out.push(acc);
    acc += s.duration;
  }
  return out;
}
