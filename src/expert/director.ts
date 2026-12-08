import { fittedBlockHeight } from '../video/engine/Blocks.js';
import { headCenterOf, specFor } from '../video/characters/specs.js';

/**
 * CF-07.3: визуальный режиссёр. Превращает «анимированную презентацию» в мультфильм: ведущий (рассказчик) в кадре
 * всегда, крупно, рядом с графикой; кадры чередуются (крупный план, боковой план, стол с ноутбуком, сцена);
 * ведущий реагирует и показывает на элементы графики в момент, когда звучат их слова; метафоры и предметы
 * подбираются по смыслу речи. Всё описано данными (таблицы кадров и словарь метафор), а не кодом под конкретного
 * героя: ведущий — параметр `lead`, библиотеки метафор и кадров можно расширять пользовательскими.
 *
 * Режиссёр работает над готовой (после привязки к речи) сценой: меняет положение героев, графики и камеры,
 * времена появления не трогает — смысловая синхронизация сохраняется.
 */

export const SHOTS = ['sideLeft', 'sideRight', 'bust', 'desk', 'story'] as const;
export type Shot = (typeof SHOTS)[number];

/** Сцена после привязки к речи: поля движка со временем в секундах от начала сцены. */
export type RawScene = Record<string, unknown> & { duration: number };
type Rec = Record<string, unknown>;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface ShotSpec {
  /** Положение ведущего: ступни (x, y), масштаб, куда смотрит. */
  lead: { x: number; y: number; scale: number; facing: 1 | -1; pose: string };
  /** Колонка основной графики и полоса заголовка (лица ведущего не перекрываются). */
  main: Rect;
  top: Rect;
  /** Сдвиг камеры за сцену (панорама, px) — вспомогательное движение, а не основной приём. */
  pan: number;
  zoom: [number, number];
  props?: Rec[];
}

/** Ведущий: масштаб 1 ≈ 1100 px высотой, лицо r = 200·scale над ступнями на headCenter·scale. */
export const SHOT_TABLE: Record<Exclude<Shot, 'story'>, ShotSpec> = {
  sideLeft: { lead: { x: 290, y: 1350, scale: 1.0, facing: 1, pose: 'explain' }, main: { x: 775, y: 870, w: 470, h: 700 }, top: { x: 775, y: 330, w: 470, h: 150 }, pan: 24, zoom: [1, 1.03] },
  sideRight: { lead: { x: 790, y: 1350, scale: 1.0, facing: -1, pose: 'explain' }, main: { x: 305, y: 870, w: 470, h: 700 }, top: { x: 305, y: 330, w: 470, h: 150 }, pan: -24, zoom: [1, 1.03] },
  bust: { lead: { x: 540, y: 1850, scale: 1.3, facing: 1, pose: 'explain' }, main: { x: 540, y: 1135, w: 900, h: 270 }, top: { x: 540, y: 330, w: 940, h: 160 }, pan: 0, zoom: [1, 1.0] },
  desk: {
    lead: { x: 290, y: 1440, scale: 0.98, facing: 1, pose: 'computer' },
    main: { x: 775, y: 850, w: 480, h: 700 },
    top: { x: 775, y: 330, w: 480, h: 150 },
    pan: 20,
    zoom: [1, 1.02],
    props: [
      { id: 'desk', type: 'desk', x: 400, y: 1560, scale: 1.05, layer: 'front' },
      { id: 'laptop', type: 'laptop', x: 330, y: 1310, scale: 0.95, layer: 'front' },
    ],
  },
};

const MODE_SHOTS: Record<string, Shot[]> = {
  presenter: ['sideLeft', 'sideRight', 'bust'],
  infographic: ['sideRight', 'sideLeft'],
  demonstration: ['desk'],
  instruction: ['sideLeft', 'sideRight'],
  typography: ['bust', 'sideLeft'],
  story: ['story'],
  cta: ['sideLeft'],
};

/** Чередование кадров: подряд не повторяется один и тот же кадр и сторона, режим задаёт допустимые варианты. */
export function chooseShots(modes: string[]): Shot[] {
  const out: Shot[] = [];
  const used: Record<string, number> = {};
  for (const [i, mode] of modes.entries()) {
    const options = MODE_SHOTS[mode] ?? ['sideLeft'];
    const prev = out[i - 1];
    const pick = [...options].sort((a, b) => (a === prev ? 1 : 0) - (b === prev ? 1 : 0) || (used[a] ?? 0) - (used[b] ?? 0))[0]!;
    out.push(pick);
    used[pick] = (used[pick] ?? 0) + 1;
  }
  return out;
}

const num = (v: unknown, d: number) => (typeof v === 'number' ? v : d);
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Центр и радиус лица ведущего в заданном кадре — для проверки, что графика его не закрывает. */
export function leadFace(shot: Exclude<Shot, 'story'>, character = 'gennady'): { x: number; y: number; r: number } {
  const s = SHOT_TABLE[shot].lead;
  const spec = specFor(character as never, undefined);
  return { x: s.x, y: s.y - headCenterOf(spec) * s.scale, r: 200 * spec.build.headScale * s.scale };
}

interface Block extends Rec {
  id: string;
  type: string;
  t: number;
  items?: { t: number; accent?: boolean }[];
}

const HEAD_TYPES = new Set(['headline', 'note']);

/** Расставляет графику по кадру: заголовок — в полосу заголовка, остальное — в колонку основной графики. */
function placeBlocks(blocks: Block[], spec: ShotSpec, shot: Exclude<Shot, 'story'>): Block[] {
  const heads = blocks.filter((b) => b.type === 'headline' || (b.type === 'card' && b.id === 'badge'));
  const notes = blocks.filter((b) => b.type === 'note');
  const mains = blocks.filter((b) => !heads.includes(b) && !notes.includes(b));
  const single = mains.length === 1 && !heads.length;
  const hasHead = heads.length > 0;
  const mainH = hasHead ? spec.main.h - 60 : spec.main.h;
  const mainY = hasHead ? spec.main.y + 40 : spec.main.y;
  for (const b of heads) {
    const need = fittedBlockHeight({ ...b, w: spec.top.w } as never) ?? spec.top.h;
    const h = Math.max(spec.top.h, need);
    Object.assign(b, { x: spec.top.x, y: spec.top.y - spec.top.h / 2 + h / 2, w: spec.top.w, h });
  }
  // «крупный план»: графика на груди ведущего — одна компактная полоса
  const mw = shot === 'bust' ? spec.main.w : spec.main.w;
  const stack = mains.length || 1;
  mains.forEach((b, i) => {
    const h = shot === 'bust' ? spec.main.h : Math.floor(mainH / stack) - (stack > 1 ? 20 : 0);
    Object.assign(b, { x: spec.main.x, y: shot === 'bust' ? spec.main.y : mainY - mainH / 2 + (i + 0.5) * (mainH / stack), w: mw, h: Math.max(shot === 'bust' ? 260 : 300, h) });
  });
  void single;
  for (const b of notes) Object.assign(b, { x: spec.main.x, y: 270, w: Math.min(600, spec.main.w), h: 40 });
  return blocks;
}

/**
 * Ведущий реагирует на графику: на каждый новый пункт — показывает на него и смотрит в сторону графики, на акцентный —
 * «пружинка» и значок над головой; между пунктами возвращается к объяснению. Без реакций кадр был бы статичным.
 */
function leadTrack(spec: ShotSpec, shot: Exclude<Shot, 'story'>, base: Rec | undefined, scene: RawScene, blocks: Block[]): Rec[] {
  const L = spec.lead;
  const look = L.facing === 1 ? 0.7 : -0.7;
  const emotion = (base?.emotion as string | undefined) ?? 'confident';
  const keys: Rec[] = [{ t: 0, x: L.x, y: L.y, scale: L.scale, facing: L.facing, emotion, pose: L.pose, lookX: 0 }];
  const events: { t: number; accent: boolean }[] = [];
  for (const b of blocks) for (const it of b.items ?? []) events.push({ t: it.t, accent: !!it.accent });
  events.sort((a, b) => a.t - b.t);
  let last = 0;
  for (const e of events) {
    if (e.t < 0.4 || e.t - last < 1.1 || e.t > scene.duration - 0.5) continue;
    last = e.t;
    keys.push({ t: round(Math.max(0, e.t - 0.15)), pose: shot === 'desk' ? 'computer' : 'point', lookX: look, ...(e.accent ? { pop: true, emotion: 'surprised', mark: '!' } : {}) });
    keys.push({ t: round(Math.min(scene.duration - 0.1, e.t + 0.9)), pose: L.pose, lookX: 0, emotion, ...(e.accent ? { mark: 'none' } : {}) });
  }
  // длинная сцена: ведущий смещается (шаг), кадр не замирает
  if (scene.duration >= 5 && shot !== 'bust' && shot !== 'desk') {
    const step = L.facing === 1 ? -26 : 26;
    keys.push({ t: round(scene.duration * 0.55), x: L.x + step, scale: round(L.scale * 1.03), emotion: emotion === 'confident' ? 'pleased' : emotion });
  }
  // «пульс» кадра: если долго нет ни реакции, ни появления графики, ведущий меняет эмоцию/взгляд — кадр живой, а не слайд
  const beats = [0, scene.duration, ...keys.map((k) => k.t as number), ...blocks.map((b) => b.t), ...events.map((e) => e.t)].sort((a, b) => a - b);
  const alt = [{ emotion: 'pleased', lookX: look / 2 }, { emotion: emotion, lookX: 0 }, { emotion: 'thoughtful', lookX: look / 3 }];
  let n = 0;
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i]! - beats[i - 1]!;
    if (gap <= 2.4) continue;
    const parts = Math.ceil(gap / 2.2);
    for (let j = 1; j < parts; j++) keys.push({ t: round(beats[i - 1]! + (gap * j) / parts), ...alt[n++ % alt.length]! });
  }
  return keys.sort((a, b) => (a.t as number) - (b.t as number));
}

/** Применяет кадр к сцене: ведущий крупно, графика в колонке, предметы, панорама. Реплики, тайминги и cue не меняются. */
export function applyShot(scene: RawScene, shot: Shot, lead: string): RawScene {
  if (shot === 'story') return scene;
  const spec = SHOT_TABLE[shot];
  // заголовок, которому не хватает высоты в полосе (длинный текст), переводит кадр на боковой план с широкой полосой
  if (shot === 'bust') {
    const heads = ((scene.blocks as Block[] | undefined) ?? []).filter((b) => b.type === 'headline');
    if (heads.some((h) => (fittedBlockHeight({ ...h, w: spec.top.w } as never) ?? 0) > spec.top.h)) return applyShot(scene, 'sideLeft', lead);
  }
  // заголовок боковой полосы: высота по тексту, верхний край фиксирован
  const actors = ((scene.actors as Rec[] | undefined) ?? []).map((a) => structuredClone(a));
  const blocks = ((scene.blocks as Block[] | undefined) ?? []).map((b) => structuredClone(b));
  const existing = actors.find((a) => a.ref === lead);
  const base = (existing?.track as Rec[] | undefined)?.[0];
  const track = leadTrack(spec, shot, base, scene, blocks);
  // сохранить смысловые реакции режиссёра плана (поза/эмоция по cue), если они не конфликтуют с кадром
  const extra = ((existing?.track as Rec[] | undefined) ?? []).slice(1).filter((k) => typeof k.t === 'number' && (k.emotion || k.mark) && !track.some((m) => Math.abs((m.t as number) - (k.t as number)) < 0.35));
  const merged = [...track, ...extra.map((k) => ({ t: k.t, ...(k.emotion ? { emotion: k.emotion } : {}), ...(k.mark ? { mark: k.mark } : {}), ...(k.pop ? { pop: true } : {}) }))].sort((a, b) => (a.t as number) - (b.t as number));
  const leadActor: Rec = { ref: lead, z: 0, track: merged };
  const others = actors.filter((a) => a.ref !== lead);
  const dur = scene.duration;
  const props = [...((scene.props as Rec[] | undefined) ?? []).filter((p) => !(shot === 'desk' && (p.id === 'desk' || p.id === 'laptop'))), ...(spec.props ?? []).map((p) => structuredClone(p))];
  void num;
  return {
    ...scene,
    location: scene.location,
    camera: [
      { t: 0, x: 540 - spec.pan / 2, y: 960, zoom: spec.zoom[0] },
      ...((scene.blocks as Block[] | undefined) ?? []).filter((b) => b.t > 0.5 && b.t < dur - 0.5).slice(0, 3).map((b, i, a) => ({ t: round(b.t), x: round(540 - spec.pan / 2 + (spec.pan * (i + 1)) / (a.length + 2)), y: 960, zoom: round(spec.zoom[0] + ((spec.zoom[1] - spec.zoom[0]) * (i + 1)) / (a.length + 2)) })),
      { t: round(dur), x: 540 + spec.pan / 2, y: 960, zoom: spec.zoom[1] },
    ],
    actors: [leadActor, ...others],
    blocks: placeBlocks(blocks, spec, shot as Exclude<Shot, 'story'>),
    props,
  };
}

/** Доля времени, в течение которого ведущий в кадре (для проверок качества и отчёта). */
export const isHeadType = (t: string) => HEAD_TYPES.has(t);

/**
 * Проверки «мультфильм, а не презентация»: ведущий в кадре почти всегда, не мелкий, а соседние сцены не повторяют
 * одну и ту же компоновку. Только для экспертных роликов; служебная сцена призыва (крупная надпись) исключается.
 */
export function directionProblems(episode: { scenes: { id: string; duration: number; blocks: { hideSubtitles?: boolean }[]; actors: { track: { scale?: number; x?: number; facing?: number }[] }[] }[] }): string[] {
  const out: string[] = [];
  const scenes = episode.scenes.filter((s) => !s.blocks.some((b) => b.hideSubtitles));
  const total = scenes.reduce((a, s) => a + s.duration, 0) || 1;
  const withLead = scenes.filter((s) => s.actors.length > 0).reduce((a, s) => a + s.duration, 0);
  if (withLead / total < 0.85) out.push(`ведущий в кадре только ${Math.round((withLead / total) * 100)} % времени (нужно ≥ 85 %)`);
  for (const s of scenes) {
    const sc = s.actors[0]?.track[0]?.scale;
    if (sc !== undefined && sc < 0.5) out.push(`${s.id}: ведущий слишком мелкий (масштаб ${sc})`);
  }
  for (let i = 1; i < scenes.length; i++) {
    const a = scenes[i - 1]!.actors[0]?.track[0];
    const b = scenes[i]!.actors[0]?.track[0];
    if (a && b && a.x === b.x && a.facing === b.facing && a.scale === b.scale) out.push(`${scenes[i]!.id}: компоновка повторяет предыдущую сцену`);
  }
  return out;
}

/**
 * Финальная сцена с призывом: субтитры скрыты, надпись занимает верх кадра, поэтому ведущий ставится в нижнюю зону
 * максимально крупно (лицо ниже надписи) — а не крошечной фигурой в углу. Реплики и cue не меняются.
 */
export function directCta(scene: Rec): Rec {
  const actors = ((scene.actors as { track?: Rec[] }[] | undefined) ?? []).map((a) => structuredClone(a));
  const first = actors[0]?.track?.[0];
  if (!first) return scene;
  Object.assign(first, { x: 270, y: 1900, scale: 0.76 });
  const blocks = ((scene.blocks as Rec[] | undefined) ?? []).map((b) => (b.hideSubtitles ? { ...b, y: 690, h: 740 } : b));
  return { ...scene, actors, blocks };
}
