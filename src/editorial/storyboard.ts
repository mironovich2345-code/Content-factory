import { z } from 'zod';
import { EMOTIONS } from '../video/rig/emotions.js';
import { POSES } from '../video/rig/poses.js';
import { LOCATIONS } from '../video/locations/Locations.js';
import { type EpisodeT, parseEpisode } from '../video/engine/schema.js';

/**
 * Раскадровка сценария — то, что генерирует OpenAI (structured output, строгая JSON-схема).
 * Модель описывает смысл (сцены, реплики, эмоции, крупные планы), а код детерминированно превращает это в JSON
 * эпизода движка: тайминги по длине реплик, позиции персонажей, камеру, субтитры, финал. Так ответ модели короче
 * (дешевле) и не может сломать раскладку кадра.
 */

export const CHAR_IDS = ['gennady', 'boss', 'sales', 'client', 'employee', 'ai'] as const;
export const CAMERA = ['wide', 'closeup', 'closeup_shake'] as const;
export const TRANSITIONS = ['cut', 'fade', 'wipe', 'zoom'] as const;

const PlatformDescriptionZ = z.object({
  title: z.string().min(3).max(120),
  description: z.string().min(10).max(1500),
  takeaway: z.string().min(5).max(300),
  hashtags: z.array(z.string()).min(1).max(8),
});

export const BeatZ = z.object({
  speaker: z.enum(CHAR_IDS),
  text: z.string().min(2).max(120),
  emotion: z.enum(EMOTIONS),
  pose: z.enum(POSES),
  camera: z.enum(CAMERA),
  reactor: z.enum(CHAR_IDS).nullable(),
  reactorEmotion: z.enum(EMOTIONS).nullable(),
  caption: z.string().max(40).nullable(),
  counter: z.object({ prefix: z.string().max(20), to: z.number(), suffix: z.string().max(20) }).nullable(),
});

export const StoryboardZ = z.object({
  title: z.string().min(3).max(80),
  hook: z.string().min(5).max(300),
  conflict: z.string().min(5).max(400),
  plot: z.string().min(5).max(800),
  twist: z.string().min(5).max(400),
  ending: z.string().min(5).max(400),
  takeaway: z.string().min(5).max(300),
  triggers: z.array(z.string()).min(1).max(5),
  scenes: z
    .array(
      z.object({
        location: z.enum(LOCATIONS),
        transition: z.enum(TRANSITIONS),
        cast: z.array(z.enum(CHAR_IDS)).min(1).max(3),
        beats: z.array(BeatZ).min(1).max(4),
      }),
    )
    .min(3)
    .max(6),
  descriptions: z.object({ youtube: PlatformDescriptionZ, instagram: PlatformDescriptionZ }),
});
export type Storyboard = z.infer<typeof StoryboardZ>;

// ---------- JSON Schema для OpenAI (strict: все поля обязательны, additionalProperties=false) ----------
const str = { type: 'string' } as const;
const nstr = { type: ['string', 'null'] } as const;
const en = (v: readonly string[]) => ({ type: 'string', enum: [...v] });
const nen = (v: readonly string[]) => ({ type: ['string', 'null'], enum: [...v, null] });
const obj = (props: Record<string, unknown>) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });
const platformDesc = obj({ title: str, description: str, takeaway: str, hashtags: { type: 'array', items: str } });

export const STORYBOARD_JSON_SCHEMA = obj({
  title: str,
  hook: str,
  conflict: str,
  plot: str,
  twist: str,
  ending: str,
  takeaway: str,
  triggers: { type: 'array', items: str },
  scenes: {
    type: 'array',
    items: obj({
      location: en(LOCATIONS),
      transition: en(TRANSITIONS),
      cast: { type: 'array', items: en(CHAR_IDS) },
      beats: {
        type: 'array',
        items: obj({
          speaker: en(CHAR_IDS),
          text: str,
          emotion: en(EMOTIONS),
          pose: en(POSES),
          camera: en(CAMERA),
          reactor: nen(CHAR_IDS),
          reactorEmotion: nen(EMOTIONS),
          caption: nstr,
          counter: { anyOf: [{ type: 'null' }, obj({ prefix: str, to: { type: 'number' }, suffix: str })] },
        }),
      },
    }),
  },
  descriptions: obj({ youtube: platformDesc, instagram: platformDesc }),
});

// ---------- Компилятор раскадровки в JSON эпизода ----------
export const SPEECH_CPS = 14;
const SCENES_MIN_SEC = 26; // + финал 4 с = 30 с
const POSITIONS: Record<number, number[]> = { 1: [540], 2: [270, 790], 3: [200, 540, 880] };
const SCALE: Record<string, number> = { gennady: 0.8, boss: 0.82, employee: 0.68, sales: 0.76, client: 0.74, ai: 0.74 };

export function beatDuration(text: string): number {
  return Math.min(6, Math.max(1.6, [...text].length / SPEECH_CPS + 0.4));
}

type CamKey = { t: number; zoom: number; x: number; y: number; rotate: number; shake: number };

export function compileStoryboard(sb: Storyboard, opts: { id: string; version: number }): EpisodeT {
  const castIds = [...new Set(sb.scenes.flatMap((s) => [...s.cast, ...s.beats.map((b) => b.speaker), ...s.beats.flatMap((b) => (b.reactor ? [b.reactor] : []))]))];
  // естественная длительность и добавочная пауза, чтобы ролик был не короче 30 с
  const natural = sb.scenes.reduce((a, s) => a + 0.4 + s.beats.reduce((x, b) => x + beatDuration(b.text) + 0.3, 0) + 0.3, 0);
  const beatsCount = sb.scenes.reduce((a, s) => a + s.beats.length, 0);
  const extra = natural < SCENES_MIN_SEC ? Math.min(1.5, (SCENES_MIN_SEC - natural) / beatsCount + 0.05) : 0;

  const scenes = sb.scenes.map((s, si) => {
    const onStage = [...new Set([...s.cast, ...s.beats.map((b) => b.speaker), ...s.beats.flatMap((b) => (b.reactor ? [b.reactor] : []))])].slice(0, 3);
    const xs = POSITIONS[onStage.length]!;
    const xOf = (id: string) => xs[Math.max(0, onStage.indexOf(id as (typeof onStage)[number]))] ?? 540;
    const tracks = new Map<string, Record<string, unknown>[]>();
    for (const id of onStage) {
      const x = xOf(id);
      const first = s.beats.find((b) => b.speaker === id);
      tracks.set(id, [{ t: 0, x, y: 1600, scale: SCALE[id] ?? 0.76, facing: x > 540 ? -1 : 1, emotion: first?.emotion ?? 'neutral', pose: 'stand', headTurn: onStage.length > 1 ? (x > 540 ? -0.3 : 0.3) : 0 }]);
    }
    const cam: CamKey[] = [{ t: 0, zoom: 1, x: 540, y: 1000, rotate: 0, shake: 0 }];
    const lines: EpisodeT['scenes'][number]['lines'] = [];
    const captions: EpisodeT['scenes'][number]['captions'] = [];
    const counters: EpisodeT['scenes'][number]['counters'] = [];
    const effects: EpisodeT['scenes'][number]['effects'] = [];
    let t = 0.4;
    s.beats.forEach((b, bi) => {
      const d = Math.round((beatDuration(b.text) + extra) * 100) / 100;
      const bt = Math.round(t * 100) / 100;
      tracks.get(b.speaker)?.push({ t: bt, emotion: b.emotion, pose: b.pose, ...(b.camera === 'closeup_shake' ? { pop: true } : {}) });
      if (b.reactor && b.reactor !== b.speaker && b.reactorEmotion) tracks.get(b.reactor)?.push({ t: Math.round((bt + d * 0.5) * 100) / 100, emotion: b.reactorEmotion });
      const last = cam.at(-1)!;
      const target: CamKey =
        b.camera === 'wide'
          ? { t: bt, zoom: 1, x: 540, y: 1000, rotate: 0, shake: 0 }
          : { t: bt, zoom: 1.7, x: xOf(b.speaker), y: b.pose === 'sit' || b.pose === 'computer' ? 1120 : 940, rotate: (bi % 2 ? 3 : -3) * (b.camera === 'closeup_shake' ? 1.6 : 1), shake: b.camera === 'closeup_shake' ? 0.6 : 0 };
      if (bt - 0.01 > last.t) cam.push({ ...last, t: Math.round((bt - 0.01) * 100) / 100, shake: 0 });
      cam.push(target);
      if (target.shake) {
        cam.push({ ...target, t: Math.round((bt + 0.6) * 100) / 100, shake: 0 });
        effects.push({ type: 'impact', t: bt, d: 0.5, x: target.x, y: 900 });
      }
      lines.push({ actor: b.speaker, text: b.text, t: bt, d });
      if (b.caption) captions.push({ text: b.caption, t: bt, d, style: 'label', x: 540, y: b.counter ? 560 : 420 });
      if (b.counter) counters.push({ t: bt, d: 1.2, from: 0, to: b.counter.to, prefix: b.counter.prefix, suffix: b.counter.suffix, x: 540, y: 420, color: 'red' });
      t = bt + d + 0.3;
    });
    const duration = Math.round((t + 0.3) * 100) / 100;
    if (cam.at(-1)!.t < duration) cam.push({ ...cam.at(-1)!, t: duration, zoom: Math.min(3, cam.at(-1)!.zoom * 1.03), shake: 0 });
    return {
      id: `s${si + 1}`,
      duration,
      location: s.location,
      transitionIn: si === 0 ? 'cut' : s.transition,
      camera: cam,
      actors: [...tracks.entries()].map(([ref, track]) => ({ ref, track })),
      props: [],
      lines,
      captions,
      counters,
      effects,
      subtitlePosition: 'bottom',
    };
  });

  return parseEpisode({
    schemaVersion: '1.0',
    style: 'gennady-editorial-v1',
    id: opts.id,
    title: sb.title,
    version: `v${opts.version}`,
    strategy: { audience: 'employees', triggers: sb.triggers, gennadyWithinSec: 3 },
    cast: castIds.map((c) => ({ id: c, character: c })),
    subtitles: { enabled: true },
    scenes,
    cta: { enabled: true, keyword: 'КАК', product: 'ai-career', duration: 4 },
  });
}
