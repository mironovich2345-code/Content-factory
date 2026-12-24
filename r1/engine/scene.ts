// cf-scene/1 — единый декларативный формат сцены (R1-P1).
// Сцена = окружение (слои с глубиной) + персонажи (cf-character/1 + действия cf-actions/1)
// + предметы + планы (камера, переход) + графика (экранные компоненты) + речь, подписи, звук, свет.
// GPT заполняет эти данные; исполняемого кода сцены нет.
import { Overlay } from '../../r3/overlays.js';
import { z } from 'zod';
import { ActionSchema } from './motion.js';

const Num = z.number();
const Pt = z.object({ x: Num, y: Num });
const Anim = z.object({ type: z.enum(['none', 'fade', 'pop', 'slideUp', 'slideDown', 'slideLeft', 'slideRight', 'drop']), at: Num, dur: Num.positive().default(0.35) });

export const LayerSchema = z.object({
  id: z.string(),
  /** Глубина: 0 — бесконечно далеко (не движется с камерой), 1 — плоскость персонажей, >1 — передний план. */
  depth: Num.min(0).max(2),
  z: Num,
  kind: z.enum(['vector', 'image']),
  /** vector: id ассета библиотеки; image: путь/URL картинки (сгенерированный слой). */
  asset: z.string().optional(), href: z.string().optional(),
  x: Num.default(0), y: Num.default(0), w: Num.optional(), h: Num.optional(),
  blur: Num.min(0).default(0),
});

export const EnvironmentSchema = z.object({
  id: z.string(),
  /** Размер мира в px; при общем плане (zoom 1) мир целиком заполняет кадр 9:16. */
  world: z.object({ w: Num.positive(), h: Num.positive() }),
  floorY: Num,
  layers: z.array(LayerSchema).min(1),
  seats: z.array(z.object({ id: z.string(), x: Num, y: Num })).default([]),
});

export const PropSchema = z.object({
  id: z.string(),
  kind: z.enum(['vector', 'image']),
  asset: z.string().optional(), href: z.string().optional(),
  /** Импортированные картинки по состояниям (default — запасное): размер в px мира, хват — от середины основания. */
  images: z.record(z.string(), z.object({ href: z.string(), w: Num.positive(), h: Num.positive(), grip: z.object({ x: Num, y: Num }).default({ x: 0, y: 0 }) })).optional(),
  /** Позиция основания предмета в мире; y — высота над полом со знаком минус (как в cf-actions). */
  x: Num, y: Num, rotation: Num.default(0), scale: Num.positive().default(1), z: Num.default(25),
  visible: z.boolean().default(true),
  /** Состояния (например off/on) — переключаются по времени, ассет сам знает, как их рисовать. */
  state: z.string().default('default'),
  states: z.array(z.object({ t: Num, state: z.string() })).default([]),
  /** Предмет можно взять действием pickUp персонажа; тогда он рисуется в руке. */
  pickable: z.boolean().default(false),
  enter: Anim.optional(), exit: Anim.optional(),
});

export const CastSchema = z.object({
  id: z.string(),
  character: z.string(), // id cf-character/1 из библиотеки персонажей
  scale: Num.positive().default(1),
  z: Num.default(30),
  start: z.object({ x: Num, dir: z.union([z.literal(1), z.literal(-1)]).default(1) }),
  actions: z.array(ActionSchema).default([]),
});

export const CameraSchema = z.object({
  frame: z.enum(['wide', 'medium', 'close', 'custom']),
  /** Цель: 'cast:<id>' (персонаж), 'head:<id>' (лицо), 'prop:<id>' (предмет) или точка мира. */
  target: z.string().optional(), point: Pt.optional(),
  /** Видимая высота мира в px: для custom обязательна, для medium/close — переопределяет (крупная голова, широкий кадр). */
  height: Num.positive().optional(),
  /** Смещение цели в кадре (доли кадра): например {x:0.2} — персонаж правее центра, место под графику слева. */
  offset: Pt.default({ x: 0, y: 0 }),
  move: z.object({ type: z.enum(['none', 'pushIn', 'pullOut', 'panLeft', 'panRight', 'panUp', 'panDown']), amount: Num.default(0.12) }).default({ type: 'none', amount: 0 }),
  /** Размытие окружения (фокус на графике/лице), px. */
  blur: Num.min(0).default(0),
});

export const ShotSchema = z.object({
  t: Num.min(0), dur: Num.positive(),
  camera: CameraSchema,
  transition: z.enum(['cut', 'smooth', 'blur', 'iris', 'whip']).default('cut'),
  note: z.string().optional(),
});

export const GraphicSchema = z.object({
  id: z.string(),
  component: z.enum(['title', 'card', 'arrow', 'barChart', 'steps', 'progress', 'compare', 'inputBox', 'checklist', 'badge', 'counter']),
  t: Num, dur: Num.positive(),
  /** Экранные координаты кадра 1080×1920 (графика не зависит от камеры). */
  x: Num, y: Num, w: Num.optional(),
  props: z.record(z.string(), z.unknown()).default({}),
  enter: Anim.optional(), exit: Anim.optional(),
});

export const WordSchema = z.object({ w: z.string(), t0: Num, t1: Num });

export const SceneSchema = z.object({
  schema: z.literal('cf-scene/1'),
  id: z.string(), title: z.string().optional(),
  profile: z.enum(['A-narrative', 'B-presenter', 'C-editorial']),
  format: z.object({ w: Num.default(1080), h: Num.default(1920), fps: Num.default(30) }).default({ w: 1080, h: 1920, fps: 30 }),
  duration: Num.positive(),
  environment: EnvironmentSchema,
  cast: z.array(CastSchema).default([]),
  props: z.array(PropSchema).default([]),
  shots: z.array(ShotSchema).min(1),
  overlays: z.array(Overlay).max(24).default([]),
  graphics: z.array(GraphicSchema).default([]),
  narration: z.object({ text: z.string(), voice: z.string().default('ru'), speaker: z.string().optional(), at: Num.default(0), audio: z.string().optional(), words: z.array(WordSchema).default([]) }).optional(),
  captions: z.object({ plate:z.boolean().optional(), style: z.enum(['karaoke', 'phrase', 'none']).default('karaoke'), y: Num.default(1500), accent: z.array(z.string()).default([]) }).default({ style: 'karaoke', y: 1500, accent: [] }),
  audio: z.array(z.object({ t: Num, sfx: z.enum(['whoosh', 'pop', 'click', 'type', 'ding']), gain: Num.default(0.6) })).default([]),
  lighting: z.object({ tint: z.string().optional(), tintOpacity: Num.default(0), vignette: Num.min(0).max(1).default(0.25), glows: z.array(z.object({ x: Num, y: Num, r: Num, color: z.string(), opacity: Num.default(0.35), when: z.string().optional() })).default([]) }).default({ tintOpacity: 0, vignette: 0.25, glows: [] }),
}).superRefine((s, ctx) => {
  const ids = new Set(s.props.map((p) => p.id)); const castIds = new Set(s.cast.map((c) => c.id));
  for (const sh of s.shots) {
    const tg = sh.camera.target; if (!tg) continue;
    const [k, id] = tg.split(':');
    if ((k === 'cast' || k === 'head') && !castIds.has(id!)) ctx.addIssue({ code: 'custom', message: `камера: нет персонажа ${id}` });
    if (k === 'prop' && !ids.has(id!)) ctx.addIssue({ code: 'custom', message: `камера: нет предмета ${id}` });
  }
  for (const c of s.cast) for (const a of c.actions) if (a.do === 'pickUp' && !s.props.some((p) => p.id === a.prop && p.pickable)) ctx.addIssue({ code: 'custom', message: `${c.id}: pickUp несуществующего/невзятого предмета ${a.prop}` });
  for (const c of s.cast) for (const a of c.actions) if ((a.do === 'reach' || a.do === 'putDown') && !ids.has(a.prop)) ctx.addIssue({ code: 'custom', message: `${c.id}: ${a.do} несуществующего предмета ${a.prop}` });
  const last = s.shots.at(-1)!; if (last.t + last.dur < s.duration - 0.01) ctx.addIssue({ code: 'custom', message: 'планы не покрывают длительность сцены' });
});
export type Scene = z.infer<typeof SceneSchema>;
export type SceneIn = z.input<typeof SceneSchema>;
export type Shot = z.infer<typeof ShotSchema>;

// ---------- камера ----------
export interface Cam { cx: number; cy: number; zoom: number; blur: number }
export interface Subject { x: number; floor: number; height: number }
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (t: number) => { const x = clamp(t, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Камера плана в момент u ∈ [0,1] внутри плана. subjects — где сейчас персонажи и предметы (мир). */
export function solveShot(s: Scene, sh: Shot, u: number, subjects: Record<string, Subject>): Cam {
  const W = s.environment.world.w; const H = s.environment.world.h; const vw = s.format.w; const vh = s.format.h;
  const base = Math.max(vw / W, vh / H); // zoom 1 = мир заполняет кадр
  const c = sh.camera; let cx = W / 2; let cy = H / 2; let visH = H;
  const [kind, id] = (c.target ?? '').split(':');
  const sub = id ? subjects[`${kind === 'head' ? 'cast' : kind}:${id}`] : undefined;
  if (c.frame === 'wide') { visH = H; if (sub) cx = sub.x; }
  else if (sub) {
    const head = kind === 'head' || c.frame === 'close';
    visH = c.height ?? (c.frame === 'medium' ? sub.height * 1.55 : sub.height * 0.72);
    cx = sub.x; cy = head ? sub.floor - sub.height * 0.8 : sub.floor - sub.height * 0.55;
  } else if (c.point) { cx = c.point.x; cy = c.point.y; visH = c.height ?? H * 0.6; }
  // движение внутри плана
  const k = ease(u); const m = c.move;
  if (m.type === 'pushIn') visH *= 1 - m.amount * k;
  if (m.type === 'pullOut') visH *= 1 + m.amount * k - m.amount;
  const panPx = visH * (vw / vh) * m.amount * (k - 0.5);
  if (m.type === 'panLeft') cx -= panPx; if (m.type === 'panRight') cx += panPx;
  if (m.type === 'panUp') cy -= panPx; if (m.type === 'panDown') cy += panPx;
  const zoom = Math.max(1, H / visH);
  const sc = base * zoom; const halfW = vw / sc / 2; const halfH = vh / sc / 2;
  // смещение цели в кадре, затем удержание кадра в пределах мира
  cx -= c.offset.x * (vw / sc); cy -= c.offset.y * (vh / sc);
  cx = clamp(cx, halfW, W - halfW); cy = clamp(cy, halfH, H - halfH);
  return { cx, cy, zoom, blur: c.blur };
}

/** Камера сцены в момент t: текущий план + плавный переход для transition=smooth. */
export function cameraAt(s: Scene, t: number, subjects: Record<string, Subject>): Cam & { shot: number; sinceCut: number } {
  let i = s.shots.findIndex((x) => t >= x.t && t < x.t + x.dur); if (i < 0) i = t < s.shots[0]!.t ? 0 : s.shots.length - 1;
  const sh = s.shots[i]!; const u = (t - sh.t) / sh.dur;
  const cur = solveShot(s, sh, u, subjects);
  const tr = 0.55;
  if (i > 0 && sh.transition === 'smooth' && t - sh.t < tr) {
    const prev = s.shots[i - 1]!; const p = solveShot(s, prev, 1, subjects); const k = ease((t - sh.t) / tr);
    return { cx: lerp(p.cx, cur.cx, k), cy: lerp(p.cy, cur.cy, k), zoom: lerp(p.zoom, cur.zoom, k), blur: lerp(p.blur, cur.blur, k), shot: i, sinceCut: t - sh.t };
  }
  return { ...cur, shot: i, sinceCut: t - sh.t };
}

/** Состояние предмета в момент t. */
export const propState = (p: z.infer<typeof PropSchema>, t: number) => [...p.states].sort((a, b) => a.t - b.t).filter((x) => x.t <= t).at(-1)?.state ?? p.state;

/** Анимация появления/исчезновения: возвращает непрозрачность, сдвиг и масштаб. */
export function animK(t: number, enter?: z.infer<typeof Anim>, exit?: z.infer<typeof Anim>): { o: number; dx: number; dy: number; s: number } {
  let o = 1; let dx = 0; let dy = 0; let s = 1;
  const apply = (a: z.infer<typeof Anim>, k: number) => { // k: 0 — скрыто, 1 — на месте
    if (a.type === 'none') return; const e = ease(k);
    if (a.type === 'fade') o *= e;
    if (a.type === 'pop') { o *= clamp(k * 3, 0, 1); s *= k < 1 ? 0.6 + 0.4 * e + Math.sin(e * Math.PI) * 0.12 : 1; }
    if (a.type === 'slideUp') { o *= e; dy += (1 - e) * 120; }
    if (a.type === 'slideDown') { o *= e; dy -= (1 - e) * 120; }
    if (a.type === 'slideLeft') { o *= e; dx += (1 - e) * 200; }
    if (a.type === 'slideRight') { o *= e; dx -= (1 - e) * 200; }
    if (a.type === 'drop') { o *= clamp(k * 4, 0, 1); dy -= (1 - e) * 300; }
  };
  if (enter) { if (t < enter.at) return { o: 0, dx, dy, s }; apply(enter, (t - enter.at) / enter.dur); }
  if (exit && t >= exit.at) apply(exit, 1 - (t - exit.at) / exit.dur);
  return { o, dx, dy, s };
}

/** Распределение слов фразы по речевому отрезку пропорционально числу гласных (оценка без выравнивания). */
export function estimateWords(text: string, t0: number, t1: number): z.infer<typeof WordSchema>[] {
  const words = text.split(/\s+/).filter(Boolean);
  const weight = (w: string) => Math.max(1, (w.match(/[аеёиоуыэюяaeiouy]/gi) ?? []).length) + (/[,.!?—:]$/.test(w) ? 0.8 : 0);
  const tot = words.reduce((a, w) => a + weight(w), 0); let t = t0; const span = t1 - t0;
  return words.map((w) => { const d = span * weight(w) / tot; const o = { w, t0: Math.round(t * 1000) / 1000, t1: Math.round((t + d) * 1000) / 1000 }; t += d; return o; });
}

/**
 * Привязка к речи: любое поле `t` вида "@слово", "@слово#2" (второе вхождение) или "@слово+0.3"
 * заменяется временем начала слова в озвучке; `until: "@слово"` у действия задаёт dur до этого слова;
 * `dur: "auto"` у плана — до начала следующего плана.
 * Так GPT ставит смену планов и появление графики на слова, а не на секунды.
 */
export function resolveCues(raw: unknown, words: { w: string; t0: number; t1: number }[], duration: number): unknown {
  const norm = (x: string) => x.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\d]/gu, '');
  const at = (cue: string): number => {
    const m = /^@([^#+-]+)(?:#(\d+))?([+-][\d.]+)?$/.exec(cue); if (!m) throw new Error(`неверная привязка ${cue}`);
    const hits = words.filter((w) => norm(w.w) === norm(m[1]!)); const h = hits[(Number(m[2] ?? 1)) - 1];
    if (!h) throw new Error(`слово ${m[1]} не найдено в озвучке`);
    return Math.round((h.t0 + Number(m[3] ?? 0)) * 1000) / 1000;
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = Object.create(null);
      for (const [k, x] of Object.entries(v)) {
        // Only the host clock resolves speech cues. The layer owns its local timeline.
        if (k === 'layer' && 'provider' in v && v.provider === 'r2') o[k] = x;
        else o[k] = (k === 't' || k === 'at' || k === 'until') && typeof x === 'string' && x.startsWith('@') ? at(x) : walk(x);
      }
      // until — конец действия по слову: dur = until − t (поза до следующей фразы, склейка точно на слове)
      if (typeof o.until === 'number' && typeof o.t === 'number') { o.dur = Math.round((o.until - o.t) * 1000) / 1000; delete o.until; }
      return o;
    }
    return v;
  };
  const out = walk(raw) as { shots?: { t: number; dur: number | string }[] };
  const sh = out.shots ?? []; sh.sort((a, b) => a.t - b.t);
  sh.forEach((x, i) => { if (x.dur === 'auto') x.dur = Math.round(((sh[i + 1]?.t ?? duration) - x.t) * 1000) / 1000; });
  return out;
}
