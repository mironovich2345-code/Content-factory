import { z } from 'zod';
import { CHARACTER_IDS, GENNADY_LOOKS } from '../characters/specs.js';
import { SFX_IDS } from './sfxIds.js';
import { LOCATIONS } from '../locations/Locations.js';
import { PROP_TYPES } from '../props/Props.js';
import { EMOTIONS } from '../rig/emotions.js';
import { POSES } from '../rig/poses.js';
import { FRAME, STYLE_ID } from '../style/tokens.js';

/**
 * Структурированный JSON мультфильма (episode v1).
 * Один движок рендерит любой эпизод: отдельные React-компоненты на ролик не нужны.
 * Формат рассчитан на будущую автоматическую генерацию раскадровок (OpenAI) — схема строгая.
 * Время — в секундах от начала СЦЕНЫ.
 */

export const EPISODE_SCHEMA_VERSION = '1.0' as const;

const t = z.number().min(0);
const xy = z.number().min(-400).max(1480);
const yy = z.number().min(-400).max(2400);

export const ActorKey = z.object({
  t,
  x: xy.optional(),
  y: yy.optional(),
  scale: z.number().min(0.2).max(2.5).optional(),
  facing: z.union([z.literal(1), z.literal(-1)]).optional(),
  emotion: z.enum(EMOTIONS).optional(),
  pose: z.enum(POSES).optional(),
  headTurn: z.number().min(-1).max(1).optional(),
  lookX: z.number().min(-1).max(1).optional(),
  lookY: z.number().min(-1).max(1).optional(),
  walk: z.boolean().optional(),
  opacity: z.number().min(0).max(1).optional(),
  /** Эффект «исчезновения» (облачко) в момент t. */
  poof: z.boolean().optional(),
  /** Значок над головой с момента t ('none' — убрать). */
  mark: z.enum(['!', '?', '!?', '...', 'anger', 'idea', 'zzz', 'none']).optional(),
  /** Реакция «пружинкой» (сжатие-растяжение) в момент t. */
  pop: z.boolean().optional(),
  /** Наклон персонажа вокруг ступней, ° (лежит в кровати, отшатывается). */
  rotate: z.number().min(-95).max(95).optional(),
});

export const Effect = z.object({
  type: z.enum(['impact', 'flash', 'speedlines']),
  t,
  d: z.number().positive().max(5).default(0.5),
  x: xy.default(540),
  y: yy.default(900),
});

/**
 * GENNADY 3.1: гиперболизированные анимации (гэги). Привязываются ко времени сцены (в экспертном сценарии — к словам
 * через cue) и, для реакций и абсурдных пропорций, к персонажу (actor). Рисуются в мире сцены — двигаются с камерой.
 */
export const GAG_TYPES = [
  // огромные предметы
  'giantDrop', 'giantStack', 'giantClock',
  // абсурдные пропорции (меняют персонажа)
  'inflateHead', 'shrink',
  // преувеличенные реакции
  'jawDrop', 'steam', 'sweatRain', 'shockLines',
  // визуальные метафоры
  'wingedMoney', 'brainGears', 'weight', 'brokenLadder', 'bigBulb',
] as const;
export const Gag = z.object({
  type: z.enum(GAG_TYPES),
  t,
  d: z.number().positive().max(8).default(1.4),
  /** Персонаж, к голове которого привязан гэг (реакции, пропорции, лампа, шестерёнки, гиря). */
  actor: z.string().optional(),
  x: xy.default(540),
  y: yy.default(1500),
  scale: z.number().min(0.3).max(3).default(1),
  /** Предмет для giantDrop (по умолчанию — стопка документов). */
  object: z.enum(PROP_TYPES).optional(),
  /** Короткая надпись на предмете (гиря «ДЕДЛАЙН», лестница «КАРЬЕРА»). */
  text: z.string().max(24).optional(),
});

export const Actor = z.object({
  ref: z.string(),
  z: z.number().int().default(0),
  track: z.array(ActorKey).min(1),
});

export const PropItem = z.object({
  id: z.string(),
  type: z.enum(PROP_TYPES),
  x: xy,
  y: yy,
  scale: z.number().min(0.1).max(4).default(1),
  rotate: z.number().default(0),
  /** Слой: back — за персонажами, front — перед ними (стол). */
  layer: z.enum(['back', 'front']).default('back'),
  appear: z
    .object({ t, anim: z.enum(['none', 'pop', 'fade', 'drop', 'slide']).default('pop') })
    .default({ t: 0, anim: 'none' }),
  disappear: z.object({ t, anim: z.enum(['fade', 'pop', 'poof']).default('fade') }).optional(),
  params: z
    .object({
      text: z.string().max(80).optional(),
      values: z.array(z.number().min(0).max(1)).max(8).optional(),
      alert: z.boolean().optional(),
      /** Анимация параметра progress от/до за интервал. */
      progressFrom: z.number().min(0).max(10).optional(),
      progressTo: z.number().min(0).max(10).optional(),
      progressStart: t.optional(),
      progressEnd: t.optional(),
      alertAt: t.optional(),
      /** Моменты вибрации (предмет вздрагивает 0,5 с): телефон, будильник. */
      vibrate: z.array(t).max(12).optional(),
      /** Включён ли свет/экран (лампа, ноутбук, телефон ночью). */
      lit: z.boolean().optional(),
    })
    .default({}),
});

export const Line = z.object({
  actor: z.string(),
  text: z.string().min(1).max(250),
  t,
  d: z.number().positive().max(20),
  /** GENNADY 3.0: слова, выделяемые красным в субтитрах. */
  accents: z.array(z.string().min(1).max(40)).max(6).optional(),
  /** Управляемая пауза перед репликой, с (комедийная пауза рассказчика). */
  pauseBefore: z.number().min(0).max(2).optional(),
  /** Смысловые фразы субтитров со смещением от начала реплики (заполняется после выравнивания по озвучке). */
  phrases: z.array(z.object({ text: z.string().min(1), at: z.number().min(0) })).optional(),
});

/** Иконки инфографики (GENNADY 3.0). */
export const ICONS = ['person', 'money', 'doc', 'time', 'task', 'chart', 'ai', 'boss', 'check', 'cross', 'up', 'down', 'question', 'mail', 'bell', 'bookmark', 'comment'] as const;

/**
 * Блоки GENNADY 3.0 — графика поверх кадра в координатах экрана (не зависят от камеры):
 *  typography: headline; infographic: bigNumber, bars, line, beforeAfter, timer, flow, icons;
 *  demonstration: aiChat, table; instruction: steps, checklist, card; служебные: note (пометка «цифры условные»), stamp;
 *  финал: callout — крупная надпись призыва, строки появляются вместе с речью, ключевое действие красным (CF-03.3.3).
 * Элементы внутри блока раскрываются по своим временам (items[].t), подсветка — highlight[].
 */
export const BLOCK_TYPES = ['headline', 'bigNumber', 'bars', 'line', 'beforeAfter', 'timer', 'flow', 'icons', 'aiChat', 'table', 'steps', 'checklist', 'card', 'note', 'stamp', 'callout'] as const;

export const BlockItem = z.object({
  t,
  label: z.string().max(60).optional(),
  text: z.string().max(160).optional(),
  value: z.number().optional(),
  icon: z.enum(ICONS).optional(),
  accent: z.boolean().optional(),
  /** Пункт чек-листа отмечен в момент done; зачёркнут (неверно) — cross. */
  done: t.optional(),
  cross: z.boolean().optional(),
});

export const Block = z.object({
  id: z.string(),
  type: z.enum(BLOCK_TYPES),
  t,
  /** Длительность; по умолчанию — до конца сцены. */
  d: z.number().positive().optional(),
  x: z.number().min(0).max(1080).default(540),
  y: z.number().min(0).max(1920).default(900),
  w: z.number().min(80).max(1080).default(900),
  h: z.number().min(40).max(1920).default(500),
  title: z.string().max(60).optional(),
  text: z.string().max(200).optional(),
  accents: z.array(z.string()).max(8).default([]),
  items: z.array(BlockItem).max(12).default([]),
  highlight: z.array(z.object({ t, index: z.number().int().min(-1) })).default([]),
  from: z.number().optional(),
  to: z.number().optional(),
  /** Время анимации from → to (bigNumber, timer), с от t. */
  dur: z.number().positive().max(10).default(1),
  prefix: z.string().max(20).default(''),
  suffix: z.string().max(20).default(''),
  theme: z.enum(['light', 'dark']).optional(),
  /** Заголовок совпадает с речью — субтитры на время блока скрываются (не дублировать). */
  hideSubtitles: z.boolean().default(false),
  anim: z.enum(['pop', 'slide', 'fade', 'none']).default('pop'),
});

export const Caption = z.object({
  text: z.string().min(1).max(60),
  t,
  d: z.number().positive().max(15),
  style: z.enum(['title', 'label', 'stamp']).default('label'),
  x: xy.default(540),
  y: yy.default(420),
});

export const Counter = z.object({
  t,
  d: z.number().positive(),
  from: z.number(),
  to: z.number(),
  prefix: z.string().max(20).default(''),
  suffix: z.string().max(20).default(''),
  x: xy.default(540),
  y: yy.default(560),
  color: z.enum(['ink', 'red']).default('ink'),
});

export const CameraKey = z.object({
  t,
  zoom: z.number().min(0.6).max(3).default(1),
  /** Точка, на которую смотрит центр кадра. */
  x: xy.default(540),
  y: yy.default(960),
  shake: z.number().min(0).max(1).default(0),
  /** Наклон кадра (голландский угол), °. */
  rotate: z.number().min(-12).max(12).default(0),
});

/** Элемент на экране вставки: сообщение, срочное сообщение, будильник, режим «Не беспокоить», строка набора. */
export const ScreenItem = z.object({
  t,
  kind: z.enum(['msg', 'urgent', 'alarm', 'dnd', 'typing']).default('msg'),
  from: z.string().max(24).optional(),
  text: z.string().min(1).max(90),
});

/** Вставка экрана от первого лица: смартфон в лапах героя или ноутбук. Время — от начала сцены. */
export const ScreenInsert = z.object({
  kind: z.enum(['phone', 'laptop']),
  t,
  d: z.number().positive().max(15),
  header: z.string().max(24).optional(),
  theme: z.enum(['day', 'night']).default('night'),
  vibrate: z.array(t).max(12).optional(),
  items: z.array(ScreenItem).min(1).max(10),
});

/** Свет сцены: день, поздний вечер (офис после работы), ночь (спальня), утро. */
export const LIGHTING = ['day', 'evening', 'night', 'morning'] as const;

/** Пятно света (экран телефона ночью, настольная лампа) — поверх затемнения. */
export const Glow = z.object({
  x: xy,
  y: yy,
  r: z.number().min(40).max(900).default(260),
  t: t.default(0),
  d: z.number().positive().optional(),
  strength: z.number().min(0).max(1).default(0.7),
});

export const Scene = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  duration: z.number().min(0.5).max(20),
  location: z.enum(LOCATIONS),
  camera: z.array(CameraKey).min(1),
  actors: z.array(Actor).default([]),
  props: z.array(PropItem).default([]),
  lines: z.array(Line).default([]),
  captions: z.array(Caption).default([]),
  counters: z.array(Counter).default([]),
  effects: z.array(Effect).default([]),
  /** Переход входа. GENNADY 3.1 — комедийные: whip (рывок вбок), smash (удар-зум со вспышкой), iris (диафрагма), spin (вращение). */
  transitionIn: z.enum(['cut', 'fade', 'wipe', 'zoom', 'whip', 'smash', 'iris', 'spin']).default('cut'),
  /** Позиция субтитров: снизу (над интерфейсом площадки) или сверху (для сцен со столом). */
  subtitlePosition: z.enum(['bottom', 'top']).default('bottom'),
  /** Звуковые эффекты сцены (CF-03.3). Дополняют автоматическую расстановку по действию. */
  sfx: z.array(z.object({ id: z.enum(SFX_IDS), t, gainDb: z.number().min(-40).max(6).default(0) })).optional(),
  lighting: z.enum(LIGHTING).default('day'),
  glows: z.array(Glow).default([]),
  screens: z.array(ScreenInsert).default([]),
  /** GENNADY 3.0: режим визуализации сцены (для проверок и раскадровки) и графические блоки. */
  mode: z.enum(['presenter', 'infographic', 'demonstration', 'instruction', 'story', 'typography', 'cta']).optional(),
  blocks: z.array(Block).default([]),
  /** GENNADY 3.1: гиперболизированные анимации. Поле необязательное: старые раскадровки не меняются. */
  gags: z.array(Gag).optional(),
});

export const CtaPlatformOverride = z.object({
  enabled: z.boolean().optional(),
  text: z.string().max(80).optional(),
});

export const Cta = z.object({
  /** CTA в финале. На каждой площадке дополнительно действуют overrides и юридические правила. */
  enabled: z.boolean().default(true),
  /** Кодовое слово воронки ChatPlace. Утверждённый стандарт — «КАК». */
  keyword: z.literal('КАК').default('КАК'),
  /** Внутренняя метка продукта для UTM-атрибуции. В ролике НЕ показывается. */
  product: z.string().default('ai-career'),
  /** Длительность финальной карточки, с. */
  duration: z.number().min(1).max(8).default(4),
  /**
   * Вид финала: overlay — последний кадр сцены замирает, поверх — компактная плашка (по умолчанию, финалы разные);
   * card — отдельная карточка на абстрактном фоне (прежний вариант).
   */
  layout: z.enum(['overlay', 'card']).default('overlay'),
  overrides: z.partialRecord(z.enum(['instagram', 'youtube', 'telegram']), CtaPlatformOverride).default({}),
});

export const Episode = z
  .object({
    schemaVersion: z.literal(EPISODE_SCHEMA_VERSION),
    style: z.literal(STYLE_ID),
    id: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(3).max(120),
    version: z.string().default('v1'),
    format: z
      .object({ width: z.literal(FRAME.width), height: z.literal(FRAME.height), fps: z.literal(FRAME.fps) })
      .default({ width: FRAME.width, height: FRAME.height, fps: FRAME.fps }),
    cast: z.array(z.object({ id: z.string(), character: z.enum(CHARACTER_IDS as [string, ...string[]]) })).min(1),
    /** GENNADY 3.1: образ Геннадия (без поля — классический; другие — только после выбора владельцем). */
    look: z.enum(GENNADY_LOOKS).optional(),
    audio: z
      .object({
        src: z.string(),
        /** Огибающая громкости по кадрам (0…1) для движения рта по амплитуде. */
        envelopeSrc: z.string().optional(),
      })
      .optional(),
    subtitles: z
      .object({ enabled: z.boolean().default(true), style: z.enum(['compact', 'expert']).default('compact') })
      .default({ enabled: true, style: 'compact' }),
    /** Формат: story — сюжетный мультфильм 30–45 с; expert — экспертный ролик с ведущим 45–60 с (GENNADY 3.0). */
    kind: z.enum(['story', 'expert']).default('story'),
    /** Рассказчик (expert): его реплики озвучиваются связными фрагментами. */
    narrator: z.string().optional(),
    /** Контент-стратегия: для кого ролик и на какие триггеры он работает (используется в проверках и для генерации). */
    strategy: z
      .object({
        audience: z.enum(['employees']).default('employees'),
        triggers: z.array(z.string()).default([]),
        /** Геннадий должен быть в кадре в первые N секунд (по умолчанию 3). */
        gennadyWithinSec: z.number().min(0).max(10).default(3),
      })
      .prefault({}),
    scenes: z.array(Scene).min(1),
    cta: Cta.prefault({}),
    /** GENNADY 3.0: какой призыв озвучен в финале и почему (если вместо «КАК» — запасной). */
    finale: z.object({ type: z.enum(['subscribe', 'comment', 'save', 'keyword']), usedFallback: z.boolean(), reason: z.string().optional() }).optional(),
  })
  .superRefine((ep, ctx) => {
    const cast = new Set(ep.cast.map((c) => c.id));
    ep.scenes.forEach((s, i) => {
      for (const a of s.actors) if (!cast.has(a.ref)) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'actors'], message: `актёр ${a.ref} не в составе` });
      for (const l of s.lines) {
        if (!cast.has(l.actor)) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'lines'], message: `реплика неизвестного актёра ${l.actor}` });
        if (l.t + l.d > s.duration + 0.01) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'lines'], message: `реплика «${l.text.slice(0, 20)}…» выходит за длительность сцены` });
      }
      for (const b of s.blocks) {
        if (b.t > s.duration + 0.01) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'blocks'], message: `блок ${b.id} появляется после конца сцены` });
      }
      for (const sc of s.screens) {
        if (sc.t + sc.d > s.duration + 0.01) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'screens'], message: 'вставка экрана выходит за длительность сцены' });
      }
      for (const a of s.actors) for (const k of a.track) if (k.t > s.duration) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'actors'], message: `ключ ${a.ref} t=${k.t} позже конца сцены` });
    });
    const ids = new Set<string>();
    ep.scenes.forEach((s, i) => {
      if (ids.has(s.id)) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'id'], message: 'повтор id сцены' });
      ids.add(s.id);
    });
  });

export type EpisodeT = z.infer<typeof Episode>;
export type SceneT = z.infer<typeof Scene>;
export type ActorT = z.infer<typeof Actor>;
export type PropItemT = z.infer<typeof PropItem>;
export type LineT = z.infer<typeof Line>;

export function parseEpisode(data: unknown): EpisodeT {
  return Episode.parse(data);
}

export function episodeDurationSec(ep: EpisodeT, withCta = true): number {
  const scenes = ep.scenes.reduce((a, s) => a + s.duration, 0);
  return scenes + (withCta && ep.cta.enabled ? ep.cta.duration : 0);
}
