import { z } from 'zod';

/** CF-09: материалы эксперимента — утверждённый сценарий, реальные тайминги озвучки. Никаких секретов. */
export const MaterialsSchema = z.object({
  title: z.string().min(1),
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
export const ScenePackageSchema = z.object({
  scenes: z.array(z.object({
    id: z.string().regex(/^[a-z][\w-]{0,30}$/),
    startSec: z.number().min(0),
    durationSec: z.number().positive(),
    /** Реплика(и) сцены дословно из материалов. */
    text: z.string(),
    subtitlePos: z.enum(['bottom', 'top', 'middle']),
    /** Исходный код TSX: один `export default function Scene()`. */
    component: z.string().min(40).max(24_000),
    assets: z.array(z.string()).max(40),
    actions: z.array(z.object({ t: z.number().min(0), what: z.string().max(200) })).max(40),
  })).min(1).max(24),
});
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
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'startSec', 'durationSec', 'text', 'subtitlePos', 'component', 'assets', 'actions'],
        properties: {
          id: { type: 'string' },
          startSec: { type: 'number' },
          durationSec: { type: 'number' },
          text: { type: 'string' },
          subtitlePos: { type: 'string', enum: ['bottom', 'top', 'middle'] },
          component: { type: 'string' },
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
