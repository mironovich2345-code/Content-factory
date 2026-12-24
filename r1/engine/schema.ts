import { z } from 'zod';

/**
 * R1: формат персонажа cf-character/1. Персонаж — ДАННЫЕ, а не код: движок одинаково управляет любым персонажем,
 * чей скелет совместим с шаблоном (biped/1). Новый персонаж = новый JSON; исходный код движка не меняется.
 *
 * Система координат покоя: пиксели персонажа, пол y = 0, вверх — отрицательный y, ось симметрии x = 0, вид спереди.
 * Все слои рисуются в координатах ПОКОЯ; движок вычисляет для каждой кости матрицу «покой → кадр».
 */
const V = z.object({ x: z.number(), y: z.number() });
const Color = z.string().regex(/^#[0-9a-fA-F]{3,8}$|^none$/);

export const BONES = [
  'root', 'spine', 'head',
  'upperArmA', 'forearmA', 'handA', 'upperArmB', 'forearmB', 'handB',
  'thighA', 'shinA', 'footA', 'thighB', 'shinB', 'footB',
  'tail1', 'tail2', 'tail3',
] as const;
export type BoneId = (typeof BONES)[number];
/** Обязательные кости шаблона biped/1 (хвост — необязательная цепочка). */
export const REQUIRED_BONES: BoneId[] = BONES.filter((b) => !b.startsWith('tail'));

export const BoneSchema = z.object({
  id: z.enum(BONES),
  parent: z.enum(BONES).nullable(),
  /** Сустав (начало кости) в покое. */
  joint: V,
  /** Конец кости в покое (для конечностей — следующий сустав). */
  tip: V,
  /** Ограничения поворота относительно покоя, градусы (мировой угол для конечностей задаёт IK и обрезается этими пределами). */
  minDeg: z.number().default(-180), maxDeg: z.number().default(180),
});

const Common = { id: z.string().min(1).max(40), bone: z.enum(BONES), z: z.number(), opacity: z.number().min(0).max(1).optional(),
  /** Смещение слоя при повороте головы (−1…1): параллакс «псевдо-3D» — уши, чёлка, нос. */
  parallax: z.number().min(-2).max(2).optional(),
  /** Отсечение слоя многоугольником в координатах покоя (автоматический риг из цельного изображения). */
  clip: z.array(V).min(3).optional(),
  /** Показывать слой только в этих состояниях (например, ухо сбоку при повороте). */
  showWhenTurn: z.object({ min: z.number(), max: z.number() }).optional() };

export const PartSchema = z.discriminatedUnion('kind', [
  z.object({ ...Common, kind: z.literal('path'), d: z.string().min(1).max(20_000), fill: Color.default('none'), stroke: Color.optional(), strokeWidth: z.number().optional() }),
  z.object({ ...Common, kind: z.literal('image'), href: z.string().min(1), x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() }),
  /** Гибкая конечность: «трубка» через три сустава (плечо–локоть–запястье, бедро–колено–лодыжка) — изгибается без швов. */
  z.object({ ...Common, kind: z.literal('limb'), upper: z.enum(BONES), lower: z.enum(BONES), widths: z.tuple([z.number(), z.number()]), fill: Color, stroke: Color.optional(), strokeWidth: z.number().optional() }),
]);

/** Параметры рта: раскрытие, ширина, округлость, зубы, язык. Значения 0…1. */
export const MouthShape = z.object({ open: z.number().min(0).max(1), wide: z.number().min(0).max(1.5), round: z.number().min(0).max(1), teeth: z.boolean().default(false), tongue: z.boolean().default(false) });
export const VISEMES = ['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export type Viseme = (typeof VISEMES)[number];

/** Эмоция: параметры лица и позы (аддитивно к нейтральной). */
export const ExpressionSchema = z.object({
  browY: z.number().default(0), browTilt: z.number().default(0), lidTop: z.number().default(0), lidBottom: z.number().default(0),
  pupil: z.number().default(1), mouthCurve: z.number().default(0), mouthOpen: z.number().default(0), mouthWide: z.number().default(0),
  headTilt: z.number().default(0), headNod: z.number().default(0), shoulders: z.number().default(0), lean: z.number().default(0), blush: z.number().default(0),
});
export const EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'scared', 'thinking', 'embarrassed', 'excited'] as const;
export type Emotion = (typeof EMOTIONS)[number];

export const FaceSchema = z.object({
  /** full — лицо рисует движок целиком; minimal — исходное лицо картинки остаётся, движок рисует только веки при моргании и открытый рот. */
  overlay: z.enum(['full', 'minimal']).default('full'),
  /** Центр лица и размеры — в координатах покоя головы. */
  center: V,
  /** Насколько смещаются черты лица при повороте головы (доля ширины головы). */
  turnShift: z.number().default(0.22),
  eyes: z.object({
    style: z.enum(['sclera', 'dot', 'glow']),
    dx: z.number(), y: z.number(), rx: z.number(), ry: z.number(),
    iris: Color, pupil: Color, sclera: Color.default('#ffffff'), lid: Color, outline: Color.optional(), irisScale: z.number().default(0.55),
  }),
  brows: z.object({ dx: z.number(), y: z.number(), len: z.number(), width: z.number(), color: Color }).optional(),
  mouth: z.object({ y: z.number(), w: z.number(), h: z.number(), lip: Color, inside: Color.default('#5a1a1a'), teeth: Color.default('#ffffff'), tongue: Color.default('#e06070'), patch: Color.optional() }),
  nose: z.object({ d: z.string(), fill: Color, stroke: Color.optional() }).optional(),
  blush: Color.optional(),
  /** Перекрытие исходных черт лица (автоматический риг из картинки): заливка цветом кожи перед рисованием новых. */
  cover: z.array(z.object({ cx: z.number(), cy: z.number(), rx: z.number(), ry: z.number(), fill: Color })).optional(),
});

/** Картинка в координатах покоя персонажа (пол y=0, ось x=0). */
const ImgRect = z.object({ href: z.string(), x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() });
/**
 * Спрайты иллюстрированного персонажа (путь R): лицо не перерисовывается параметрически,
 * а меняется картинками — голова по эмоции (+ blink), рот по виземе, поза целиком.
 */
/** Место рта на спрайте: центр, размер нарисованного рта (для заплатки), наклон головы в позе. */
const MouthBox = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(), rot: z.number().default(0) });
export const SpritesSchema = z.object({
  mode: z.enum(['parametric', 'sprites']).default('parametric'),
  /** Голова по эмоции; mouth — где на этой голове нарисован рот (его закрывает заплатка цвета мордочки во время речи). */
  heads: z.record(z.string(), ImgRect.extend({ mouth: MouthBox.optional() })).optional(),
  /** Рты-виземы: w — ширина в координатах персонажа (иначе sprites.mouth.w), scale — множитель (например, F = уменьшенное E). */
  mouths: z.record(z.string(), z.object({ href: z.string(), aspect: z.number().positive(), w: z.number().positive().optional(), scale: z.number().positive().default(1) })).optional(),
  mouth: z.object({ x: z.number(), y: z.number(), w: z.number().positive() }).optional(),
  /** Цвет заплатки под ртом-виземой (цвет мордочки). */
  patch: Color.optional(),
  /**
   * Иллюстрированные позы для крупных жестов. gesture — жест скелета, который подводит руки к позе (плавный вход/выход),
   * mouth — где рот на картинке позы (речь поверх позы), head — рамка головы для замены эмоцией (если голова позы фронтальна).
   */
  poses: z.record(z.string(), ImgRect.extend({
    head: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number(), rot: z.number().default(0) }).optional(),
    mouth: MouthBox.optional(),
    gesture: z.object({ name: z.string(), hand: z.enum(['A', 'B', 'both']).default('B') }).optional(),
    fade: z.number().min(0).max(1).default(0.1),
  })).optional(),
});
export const CharacterSchema = z.object({
  schema: z.literal('cf-character/1'),
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  version: z.number().int().positive(),
  name: z.string().min(1).max(60),
  skeleton: z.literal('biped/1'),
  /** Происхождение: builder (из описания внешности), autorig (из цельного изображения), manual. */
  source: z.object({ kind: z.enum(['builder', 'autorig', 'manual']), ref: z.string().optional(), license: z.string().optional() }),
  style: z.object({ outline: Color, outlineWidth: z.number().min(0), palette: z.record(z.string(), Color).default({}) }),
  /** Пропорции (для режиссёра и ограничений), в долях роста. */
  proportions: z.object({ height: z.number().positive(), head: z.number(), torso: z.number(), legs: z.number(), arms: z.number(), shoulders: z.number(), hips: z.number() }),
  bones: z.array(BoneSchema).min(REQUIRED_BONES.length),
  parts: z.array(PartSchema).min(3),
  face: FaceSchema,
  visemes: z.record(z.enum(VISEMES), MouthShape).optional(),
  expressions: z.record(z.enum(EMOTIONS), ExpressionSchema.partial()).optional(),
  /** Точки хвата и крепления (в координатах покоя своей кости). */
  attachments: z.object({ handA: V, handB: V, headTop: V }),
  /** Допустимые движения: что персонаж умеет (движок не выполнит недопустимое действие). */
  abilities: z.object({ walk: z.boolean(), sit: z.boolean(), grab: z.boolean(), talk: z.boolean(), tail: z.boolean() }),
  /** Параметры движения: длина шага (доля длины ноги), подпрыгивание, амплитуда хвоста. */
  sprites: SpritesSchema.optional(),
  motion: z.object({ stride: z.number().default(0.55), bounce: z.number().default(0.03), tailSway: z.number().default(12), armSwing: z.number().default(0.25) }).default({ stride: 0.55, bounce: 0.03, tailSway: 12, armSwing: 0.25 }),
}).superRefine((c, ctx) => {
  const ids = new Set(c.bones.map((b) => b.id));
  for (const b of REQUIRED_BONES) if (!ids.has(b)) ctx.addIssue({ code: 'custom', message: `нет обязательной кости ${b}`, path: ['bones'] });
  for (const b of c.bones) if (b.parent && !ids.has(b.parent)) ctx.addIssue({ code: 'custom', message: `кость ${b.id}: нет родителя ${b.parent}`, path: ['bones'] });
  for (const p of c.parts) if (!ids.has(p.bone)) ctx.addIssue({ code: 'custom', message: `слой ${p.id}: нет кости ${p.bone}`, path: ['parts'] });
  if (c.abilities.tail && !ids.has('tail1')) ctx.addIssue({ code: 'custom', message: 'abilities.tail без костей хвоста', path: ['abilities'] });
});
export type Character = z.infer<typeof CharacterSchema>;
export type Part = z.infer<typeof PartSchema>;
export type Bone = z.infer<typeof BoneSchema>;
export type MouthShapeT = z.infer<typeof MouthShape>;
export type Expression = z.infer<typeof ExpressionSchema>;

/** Виземы по умолчанию (набор Rhubarb: X — покой, A — M/B/P, B — зубы/согласные, C — E, D — A, E — O, F — U/W, G — F/V, H — L). */
export const DEFAULT_VISEMES: Record<Viseme, MouthShapeT> = {
  X: { open: 0, wide: 0.9, round: 0, teeth: false, tongue: false },
  A: { open: 0, wide: 0.8, round: 0.1, teeth: false, tongue: false },
  B: { open: 0.22, wide: 1.0, round: 0, teeth: true, tongue: false },
  C: { open: 0.45, wide: 1.0, round: 0.1, teeth: false, tongue: false },
  D: { open: 0.85, wide: 1.05, round: 0.1, teeth: false, tongue: true },
  E: { open: 0.55, wide: 0.75, round: 0.6, teeth: false, tongue: false },
  F: { open: 0.3, wide: 0.5, round: 1, teeth: false, tongue: false },
  G: { open: 0.15, wide: 0.95, round: 0, teeth: true, tongue: false },
  H: { open: 0.5, wide: 0.95, round: 0.1, teeth: false, tongue: true },
};

export const DEFAULT_EXPRESSIONS: Record<Emotion, Partial<Expression>> = {
  neutral: {},
  happy: { browY: -0.15, mouthCurve: 0.9, lidBottom: 0.25, headTilt: 4, lean: -1 },
  sad: { browY: 0.05, browTilt: -0.8, lidTop: 0.35, mouthCurve: -0.7, headNod: 8, shoulders: 0.25, lean: 3 },
  angry: { browY: 0.25, browTilt: 0.9, lidTop: 0.3, mouthCurve: -0.5, mouthWide: 0.1, headNod: 5, shoulders: -0.2, lean: 4 },
  surprised: { browY: -0.6, pupil: 0.7, lidTop: -0.25, mouthOpen: 0.45, mouthWide: -0.25, headNod: -6, lean: -3 },
  scared: { browY: -0.4, browTilt: -0.7, pupil: 0.6, lidTop: -0.2, mouthCurve: -0.6, mouthOpen: 0.2, shoulders: 0.5, lean: -5 },
  thinking: { browY: -0.1, browTilt: 0.35, lidTop: 0.2, mouthCurve: -0.15, headTilt: -8, headNod: -4 },
  embarrassed: { browTilt: -0.4, lidTop: 0.25, mouthCurve: 0.35, headTilt: 9, headNod: 6, blush: 1, shoulders: 0.2 },
  excited: { browY: -0.35, pupil: 0.85, lidTop: -0.15, mouthCurve: 1, mouthOpen: 0.25, headTilt: 3, headNod: -3, lean: -2 },
};
