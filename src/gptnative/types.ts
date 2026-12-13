import { z } from 'zod';

/** CF-09: материалы эксперимента — утверждённый сценарий, реальные тайминги озвучки. Никаких секретов. */
export const MaterialsSchema = z.object({
  title: z.string().min(1),
  /** Мультвселенная (CF-09.5): id из реестра universe.ts; по умолчанию первая демонстрационная — gennady. */
  universe: z.string().regex(/^[a-z][\w-]{0,30}$/).optional(),
  /** CF-09.6: библиотека вселенной клиента (формат cf-universe/1) — данные вместо правок кода. */
  library: z.unknown().optional(),
  universeVersion: z.number().int().min(1).optional(),
  fps: z.literal(30).default(30),
  look: z.enum(['classic', 'chibi', 'expressive', 'caricature']).default('chibi'),
  totalSec: z.number().positive().max(90),
  lines: z.array(z.object({
    id: z.string().regex(/^[\w-]+$/),
    text: z.string().min(1),
    actor: z.string().default('gennady'),
    startSec: z.number().min(0),
    durSec: z.number().positive(),
    /** Фразы субтитров со смещением от начала реплики. */
    phrases: z.array(z.object({ text: z.string(), at: z.number().min(0) })).optional(),
    /** Относительный путь WAV внутри каталога материалов (оплаченная озвучка из кеша). */
    audio: z.string().optional(),
  })).min(1),
});
export type Materials = z.infer<typeof MaterialsSchema>;

/** Ответ GPT: пакет сцен с исполняемыми компонентами. */
/** Единые ограничения: Zod, JSON Schema для GPT и инструкции режиссёра берут числа отсюда. */
export const SCENE_COMPONENT_MIN = 40;
export const SCENE_COMPONENT_MAX = 24_000;
export const SCENE_COUNT_MAX = 24;
export const SCENE_ID_PATTERN = '^[a-z][\\w-]{0,30}$';
export const SceneItemSchema = z.object({
    id: z.string().regex(new RegExp(SCENE_ID_PATTERN)),
    startSec: z.number().min(0),
    durationSec: z.number().positive(),
    /** Реплика(и) сцены дословно из материалов. */
    text: z.string(),
    subtitlePos: z.enum(['bottom', 'top', 'middle']),
    /** Исходный код TSX: один `export default function Scene()`. */
    component: z.string().min(SCENE_COMPONENT_MIN).max(SCENE_COMPONENT_MAX),
    assets: z.array(z.string()).max(40),
    actions: z.array(z.object({ t: z.number().min(0), what: z.string().max(200) })).max(40),
});
export const ScenePackageSchema = z.object({ scenes: z.array(SceneItemSchema).min(1).max(SCENE_COUNT_MAX) });
export type ScenePackage = z.infer<typeof ScenePackageSchema>;
export type SceneDef = ScenePackage['scenes'][number];

/** JSON Schema для structured output Responses API (strict). */
export const SCENE_PACKAGE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['scenes'],
  properties: {
    scenes: {
      type: 'array',
      description: `от 1 до ${SCENE_COUNT_MAX} сцен, подряд без разрывов от 0 до конца ролика`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'startSec', 'durationSec', 'text', 'subtitlePos', 'component', 'assets', 'actions'],
        properties: {
          id: { type: 'string', description: `латиницей, строчная первая буква, до 31 символа (шаблон ${SCENE_ID_PATTERN})` },
          startSec: { type: 'number' },
          durationSec: { type: 'number' },
          text: { type: 'string' },
          subtitlePos: { type: 'string', enum: ['bottom', 'top', 'middle'] },
          component: { type: 'string', description: `полный исходный код TSX сцены: один export default function Scene(); от ${SCENE_COMPONENT_MIN} до ${SCENE_COMPONENT_MAX} символов, пустой или короткий компонент недопустим` },
          assets: { type: 'array', items: { type: 'string' } },
          actions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['t', 'what'], properties: { t: { type: 'number' }, what: { type: 'string' } } } },
        },
      },
    },
  },
};

/** Ответ критика. */
export const CritiqueSchema = z.object({
  score: z.number().min(0).max(100),
  verdict: z.enum(['accept', 'rework']),
  defects: z.array(z.object({
    sceneId: z.string(),
    at: z.number().min(0),
    severity: z.enum(['critical', 'major', 'minor']),
    problem: z.string(),
    fix: z.string(),
  })).max(20),
  summary: z.string().max(400),
});
export type Critique = z.infer<typeof CritiqueSchema>;

export const CRITIQUE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'verdict', 'defects', 'summary'],
  properties: {
    score: { type: 'number' },
    verdict: { type: 'string', enum: ['accept', 'rework'] },
    defects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['sceneId', 'at', 'severity', 'problem', 'fix'], properties: { sceneId: { type: 'string' }, at: { type: 'number' }, severity: { type: 'string', enum: ['critical', 'major', 'minor'] }, problem: { type: 'string' }, fix: { type: 'string' } } } },
    summary: { type: 'string' },
  },
};

/** CF-09.5: предварительный режиссёрский план — для каждой реплики действие, объекты, наглядный пример, композиция и тайминги. */
export const PlanSchema = z.object({
  items: z.array(z.object({
    lineId: z.string(),
    action: z.string().max(300),
    objects: z.array(z.string().max(60)).max(10),
    example: z.string().max(300),
    composition: z.string().max(300),
    startSec: z.number().min(0),
    endSec: z.number().min(0),
    /** CF-09.6: крупность, камера, взаимодействие с предметом, ключевая точка и позиция субтитров (необязательны для старых планов). */
    shot: z.enum(['wide', 'medium', 'close']).optional(),
    camera: z.enum(['static', 'push', 'pull', 'pan']).optional(),
    interaction: z.string().max(200).optional(),
    focusY: z.number().min(0).max(1920).optional(),
    subtitlePos: z.enum(['top', 'middle', 'bottom']).optional(),
  })).min(1).max(40),
});
export type Plan = z.infer<typeof PlanSchema>;
export const PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['lineId', 'action', 'objects', 'example', 'composition', 'startSec', 'endSec', 'shot', 'camera', 'interaction', 'focusY', 'subtitlePos'], properties: {
    shot: { type: 'string', enum: ['wide', 'medium', 'close'] }, camera: { type: 'string', enum: ['static', 'push', 'pull', 'pan'] }, interaction: { type: 'string' }, focusY: { type: 'number' }, subtitlePos: { type: 'string', enum: ['top', 'middle', 'bottom'] },
    lineId: { type: 'string' }, action: { type: 'string' }, objects: { type: 'array', items: { type: 'string' } }, example: { type: 'string' }, composition: { type: 'string' }, startSec: { type: 'number' }, endSec: { type: 'number' },
  } } } },
};

/** CF-09.5: текстовая проверка «план/сцены ↔ содержание речи» до дорогого рендера. */
export const PlanCheckSchema = z.object({
  score: z.number().min(0).max(100),
  mismatches: z.array(z.object({ lineId: z.string(), sceneId: z.string(), severity: z.enum(['critical', 'major', 'minor']), problem: z.string(), fix: z.string() })).max(12),
});
export type PlanCheck = z.infer<typeof PlanCheckSchema>;
export const PLAN_CHECK_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['score', 'mismatches'],
  properties: { score: { type: 'number' }, mismatches: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['lineId', 'sceneId', 'severity', 'problem', 'fix'], properties: {
    lineId: { type: 'string' }, sceneId: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'major', 'minor'] }, problem: { type: 'string' }, fix: { type: 'string' },
  } } } },
};
