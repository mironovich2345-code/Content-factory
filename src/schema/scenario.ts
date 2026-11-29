import { z } from 'zod';

/**
 * Базовая схема сценария мультфильма (версия 1.0).
 * Источник истины — эта Zod-схема; schemas/scenario.schema.json генерируется
 * командой npm run schema:generate и проверяется тестом на актуальность.
 */

export const SCENARIO_SCHEMA_VERSION = '1.0' as const;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/, 'id: латиница в нижнем регистре, цифры и дефис');

export const Emotion = z.enum(['neutral', 'happy', 'confident', 'surprised', 'thoughtful', 'tired', 'annoyed', 'sad', 'excited']);

export const Character = z.object({
  id: Id,
  name: z.string().min(1),
  role: z.enum(['main', 'secondary', 'extra']),
  /** Ссылка на переиспользуемый визуальный набор (SVG/PNG) в assets/. */
  assetSet: z.string().min(1),
  description: z.string().optional(),
});

export const Beat = z.object({
  characterId: Id,
  /** Реплика для озвучки (русский язык). Пустая строка — действие без реплики. */
  line: z.string().max(400),
  emotion: Emotion.default('neutral'),
  pose: z.string().optional(),
  action: z.string().optional(),
  /** Пауза после реплики, мс. */
  pauseAfterMs: z.number().int().min(0).max(5000).default(250),
});

export const Scene = z.object({
  id: Id,
  durationSec: z.number().positive().max(60),
  background: z.string().min(1),
  camera: z.enum(['static', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'shake']).default('static'),
  beats: z.array(Beat).min(1),
  onScreenText: z.string().max(120).optional(),
  sfx: z.array(z.string()).default([]),
});

export const Source = z.object({
  url: z.string().url(),
  title: z.string().optional(),
  retrievedAt: z.string().datetime().optional(),
});

export const Compliance = z.object({
  /** Является ли ролик рекламой в смысле 38-ФЗ «О рекламе». */
  containsAdvertising: z.boolean(),
  /** Токен ERID из ЕРИР — обязателен для рекламы. */
  erid: z.string().optional(),
  /** Наименование рекламодателя (для пометки «Реклама. ООО …»). */
  advertiser: z.string().optional(),
  /** Пометка «Реклама» на видео и в подписи. */
  adLabel: z.string().optional(),
  disclaimers: z.array(z.string()).default([]),
  /** Упоминаются ли ресурсы/организации, запрещённые или признанные нежелательными в РФ (должно быть false). */
  mentionsRestrictedResources: z.boolean().default(false),
});

export const Scenario = z
  .object({
    schemaVersion: z.literal(SCENARIO_SCHEMA_VERSION),
    id: Id,
    title: z.string().min(3).max(120),
    language: z.literal('ru'),
    topic: z.object({
      category: z.enum(['business', 'career', 'work', 'economics', 'ai']),
      summary: z.string().min(10).max(500),
      hook: z.string().min(3).max(200),
      sources: z.array(Source).default([]),
    }),
    format: z.object({
      width: z.number().int().default(1080),
      height: z.number().int().default(1920),
      fps: z.number().int().min(24).max(60).default(30),
      targetDurationSec: z.number().min(5).max(180),
    }),
    voice: z.object({
      provider: z.literal('yandex-speechkit'),
      voice: z.string().default('vasily'),
      role: z.string().default('sales'),
      speed: z.number().min(0.5).max(2).default(1),
    }),
    characters: z.array(Character).min(1),
    scenes: z.array(Scene).min(1),
    cta: z
      .object({
        text: z.string().max(200),
        url: z.string().url().optional(),
      })
      .optional(),
    caption: z.object({
      text: z.string().max(2200),
      hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u)).max(30).default([]),
    }),
    compliance: Compliance,
    approval: z
      .object({
        status: z.enum(['draft', 'idea-approved', 'script-approved', 'video-approved', 'rejected']),
        approvedVersionSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        comment: z.string().optional(),
      })
      .default({ status: 'draft' }),
    budget: z.object({ targetCostRub: z.number().min(0).default(5) }).default({ targetCostRub: 5 }),
  })
  .superRefine((s, ctx) => {
    const charIds = new Set(s.characters.map((c) => c.id));
    if (charIds.size !== s.characters.length) ctx.addIssue({ code: 'custom', path: ['characters'], message: 'повторяющиеся id персонажей' });
    if (!s.characters.some((c) => c.role === 'main')) {
      ctx.addIssue({ code: 'custom', path: ['characters'], message: 'нужен главный персонаж (role=main)' });
    }
    const sceneIds = new Set<string>();
    s.scenes.forEach((sc, i) => {
      if (sceneIds.has(sc.id)) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'id'], message: 'повторяющийся id сцены' });
      sceneIds.add(sc.id);
      sc.beats.forEach((b, j) => {
        if (!charIds.has(b.characterId)) {
          ctx.addIssue({ code: 'custom', path: ['scenes', i, 'beats', j, 'characterId'], message: `неизвестный персонаж ${b.characterId}` });
        }
      });
    });
    const total = s.scenes.reduce((a, sc) => a + sc.durationSec, 0);
    if (Math.abs(total - s.format.targetDurationSec) > Math.max(2, s.format.targetDurationSec * 0.15)) {
      ctx.addIssue({
        code: 'custom',
        path: ['scenes'],
        message: `сумма длительностей сцен ${total} с сильно отличается от targetDurationSec ${s.format.targetDurationSec} с`,
      });
    }
    if (s.compliance.containsAdvertising) {
      if (!s.compliance.erid) ctx.addIssue({ code: 'custom', path: ['compliance', 'erid'], message: 'реклама требует токен ERID (38-ФЗ)' });
      if (!s.compliance.advertiser) ctx.addIssue({ code: 'custom', path: ['compliance', 'advertiser'], message: 'реклама требует указания рекламодателя' });
      if (!s.compliance.adLabel) ctx.addIssue({ code: 'custom', path: ['compliance', 'adLabel'], message: 'реклама требует пометки «Реклама»' });
    }
    if (s.compliance.mentionsRestrictedResources) {
      ctx.addIssue({ code: 'custom', path: ['compliance', 'mentionsRestrictedResources'], message: 'ролик не должен призывать к использованию ресурсов, запрещённых в РФ' });
    }
  });

export type ScenarioT = z.infer<typeof Scenario>;

export function validateScenario(data: unknown): { ok: true; scenario: ScenarioT } | { ok: false; errors: string[] } {
  const r = Scenario.safeParse(data);
  if (r.success) return { ok: true, scenario: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}

/** Тексты всех реплик — для оценки стоимости озвучки. */
export function scenarioVoiceLines(s: ScenarioT): string[] {
  return s.scenes.flatMap((sc) => sc.beats.map((b) => b.line.trim()).filter(Boolean));
}

export function scenarioJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(Scenario, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
}
