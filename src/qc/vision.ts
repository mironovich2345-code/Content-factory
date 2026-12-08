import { z } from 'zod';
import type { Env } from '../config/env.js';
import type { OpenAiAdapter } from '../adapters/openai.js';
import { OpenAiIncompleteError } from '../core/errors.js';
import { estimateVisionRub } from '../adapters/pricing.js';
import { modelFor } from '../adapters/openaiModels.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { type FrameSample, jpegDataUrl } from './frames.js';
import { type FixArea, type QcIssue, type QcScores, SCORE_MAX, type Severity } from './types.js';

/**
 * ИИ-редактор по выборке кадров (CF-03.4).
 * Модель получает N реальных кадров с таймкодами, текст сценария, фактическую транскрипцию (если есть) и
 * замечания инструментальных проверок. Она НЕ смотрит непрерывное видео и НЕ слушает звук — это указано в промпте
 * и в отчёте. Возвращает баллы по критериям и замечания с таймкодами (строгая JSON-схема).
 */

export interface VisionInput {
  frames: FrameSample[];
  episode: EpisodeT;
  transcript?: string;
  instrumental: QcIssue[];
  /** Блок «Геометрия»: безопасные зоны и измеренные границы субтитров. */
  geometry?: string;
}

export interface VisionResult {
  scores: QcScores;
  issues: QcIssue[];
  summary: string;
  costRub: number;
}

export interface VisionReviewer {
  readonly name: string;
  estimateRub(frames: number, promptChars: number, maxOutputTokens?: number): number;
  /** maxOutputTokens — лимит этого запроса (по умолчанию QC_MAX_OUTPUT_TOKENS); repeat — явный повтор владельцем. */
  review(input: VisionInput, o: { videoId?: string; maxOutputTokens?: number; repeat?: boolean }): Promise<VisionResult>;
}

export const VISION_CATEGORIES = ['readability', 'cropped', 'overlap', 'safe_zone', 'character', 'metaphor', 'graphics_speech', 'variety', 'dynamics', 'finale', 'other'] as const;

export const QC_INSTRUCTIONS = `Ты — строгий выпускающий редактор коротких вертикальных роликов (1080×1920) про Геннадия:
серый кот в чёрном костюме, белой рубашке и красном галстуке, офисный эксперт. Формат — экспертный ролик 25–90 с (рекомендуется 45–60 с):
ведущий, инфографика, демонстрация ИИ, инструкция, короткие сценки, финал с одним призывом.
Тебе переданы ТОЛЬКО отдельные кадры с таймкодами (выборка), а не непрерывное видео, и текст речи. Звук ты не слышишь.
Оцени и верни JSON по схеме:
- scores: hook (0–20) сила хука в первые 3 с; value (0–20) практическая польза; visual (0–20) визуальная подача;
  dynamics (0–15) разнообразие и динамика кадров; audio (0–15) речь и звук ТОЛЬКО по транскрипции и замечаниям
  инструментальной проверки; cta (0–10) финал и призыв.
- issues: только реальные проблемы, видимые на кадрах или следующие из текста: читаемость текста, обрезанные
  элементы, наложение субтитров/персонажей/графики, безопасные зоны Instagram и YouTube (точные границы и измерения субтитров даны ниже в блоке «Геометрия»; не оценивай глазом по уменьшенному кадру то, что измерено),
  переполнение строк внутри карточек, пересечение текста с иконками, таймером, персонажем и CTA.
  Отдельно проверь Геннадия на каждом кадре: один закрытый или полузакрытый глаз, деформация морды, съехавшие
  черты лица и дефектная поза относятся к character. Симметричное моргание допустимо.
  Для overlap, safe_zone, cropped, character и нечитаемого текста ставь минимум major.
  Также оцени логичность визуальных метафор, соответствие графики произносимому тексту,
  разнообразие кадров, качество финала. Для каждой — at (таймкод кадра), category, severity (critical|major|minor),
  area (script|visual|voice|edit), problem, fix — конкретно и коротко.
Не оценивай охват и удержание аудитории. Не выдумывай то, чего нет на кадрах.
Будь краток: не больше 12 замечаний; однотипные замечания на разных кадрах объединяй в одно (укажи первый таймкод);
problem — одна фраза до 160 символов, fix — до 120, summary — до 300. Не пересказывай сценарий и не рассуждай в ответе.
Критические дефекты (critical) указывай всегда и первыми — краткость не причина их пропустить.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scores', 'issues', 'summary'],
  properties: {
    scores: { type: 'object', additionalProperties: false, required: Object.keys(SCORE_MAX), properties: Object.fromEntries(Object.keys(SCORE_MAX).map((k) => [k, { type: 'integer' }])) },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['at', 'category', 'severity', 'area', 'problem', 'fix'],
        properties: {
          at: { type: 'number' },
          category: { type: 'string', enum: [...VISION_CATEGORIES] },
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          area: { type: 'string', enum: ['script', 'visual', 'voice', 'edit'] },
          problem: { type: 'string' },
          fix: { type: 'string' },
        },
      },
    },
    summary: { type: 'string' },
  },
} as const;

export function visionPrompt(input: VisionInput): string {
  const script = input.episode.scenes.map((s, i) => `Сцена ${i + 1} (${s.mode ?? 'story'}): ${s.lines.map((l) => l.text).join(' ')}`).join('\n');
  return [
    `Кадры (${input.frames.length}), по порядку: ${input.frames.map((f) => `${f.t.toFixed(1)} с — ${f.reason}`).join('; ')}.`,
    '',
    'Текст сценария:',
    script.slice(0, 4000),
    '',
    input.transcript ? `Фактическая речь (распознавание): ${input.transcript.slice(0, 2500)}` : 'Распознавание речи не выполнялось.',
    '',
    ...(input.geometry ? ['Геометрия:\n' + input.geometry.slice(0, 2500)] : []),
    input.instrumental.length ? `Замечания инструментальной проверки: ${input.instrumental.map((i) => `${i.at?.toFixed(1) ?? '—'} с: ${i.problem}`).join('; ').slice(0, 1500)}` : 'Инструментальная проверка замечаний не нашла.',
  ].join('\n');
}

/** CF-07.2: верхняя граница повторного запроса после остановки по max_output_tokens. */
export const QC_RETRY_TOKENS_CAP = 32768;
/** Лимит повторного запроса: вдвое больше прежнего, но не выше QC_RETRY_TOKENS_CAP. */
export const retryTokens = (limit: number): number => Math.min(limit * 2, QC_RETRY_TOKENS_CAP);
export const QC_SCHEMA = { name: 'qc_review', schema: SCHEMA as unknown as Record<string, unknown> };

export function estimateQcVisionRub(env: Env, frames: number, input: string, model = modelFor(env, 'qc'), maxOutputTokens = env.QC_MAX_OUTPUT_TOKENS): number {
  return estimateVisionRub(env, QC_INSTRUCTIONS + input + JSON.stringify(QC_SCHEMA), frames, maxOutputTokens, model);
}

/** Некорректный или неполный ответ ИИ-редактора. Не считается успешной проверкой; оплаченная стоимость сохраняется. */
export class VisionResponseError extends Error {
  constructor(message: string, readonly costRub: number) {
    super(message);
    this.name = 'VisionResponseError';
  }
}

/** Ответ оборван лимитом токенов (или иной причиной «incomplete»): оплачен, но не результат проверки. */
export class VisionIncompleteError extends VisionResponseError {
  constructor(message: string, costRub: number, readonly stop: { reason: string; limit: number; outputTokens?: number; reasoningTokens?: number }) {
    super(message, costRub);
    this.name = 'VisionIncompleteError';
  }
  get byTokens(): boolean {
    return this.stop.reason === 'max_output_tokens';
  }
}

const IssueZ = z.object({
  at: z.number().finite().min(0).max(600),
  category: z.enum(VISION_CATEGORIES),
  severity: z.enum(['critical', 'major', 'minor']),
  area: z.enum(['script', 'visual', 'voice', 'edit']),
  problem: z.string().trim().min(3),
  fix: z.string().trim().min(1),
});
const ScoresZ = z.object(Object.fromEntries((Object.keys(SCORE_MAX) as (keyof QcScores)[]).map((k) => [k, z.number().int().min(0).max(SCORE_MAX[k])])) as Record<keyof QcScores, z.ZodNumber>).strict();
const VisionZ = z.object({ scores: ScoresZ, issues: z.array(IssueZ).max(60), summary: z.string().trim().min(3) }).strict();

/** Строгий разбор: каждый балл обязателен и в допустимом диапазоне (без молчаливой подстановки 0 или обрезки), замечания полные. */
export function parseVision(text: string, costRub: number): VisionResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new VisionResponseError('ответ ИИ-редактора не является JSON', costRub);
  }
  const p = VisionZ.safeParse(raw);
  if (!p.success) {
    const i = p.error.issues[0];
    throw new VisionResponseError(`ответ ИИ-редактора неполный или некорректный: ${i?.path.join('.') || 'корень'} — ${i?.message ?? ''}`.slice(0, 220), costRub);
  }
  const j = p.data;
  return {
    scores: j.scores as QcScores,
    issues: j.issues.map((i) => ({ at: i.at, check: `vision:${i.category}`, area: i.area as FixArea, severity: i.severity as Severity, problem: i.problem, fix: i.fix, method: 'ai-frames' as const })),
    summary: j.summary,
    costRub,
  };
}

/** Настоящий ИИ-редактор через OpenAI (модель OPENAI_MODEL_QC). */
export class OpenAiVisionReviewer implements VisionReviewer {
  readonly name: string;
  constructor(
    private readonly env: Env,
    private readonly openai: Pick<OpenAiAdapter, 'generate'>,
  ) {
    this.name = modelFor(env, 'qc');
  }
  estimateRub(frames: number, promptChars: number, maxOutputTokens?: number): number {
    return estimateQcVisionRub(this.env, frames, 'x'.repeat(promptChars), this.name, maxOutputTokens);
  }
  async review(input: VisionInput, o: { videoId?: string; maxOutputTokens?: number; repeat?: boolean }): Promise<VisionResult> {
    const limit = o.maxOutputTokens ?? this.env.QC_MAX_OUTPUT_TOKENS;
    let r;
    try {
      r = await this.openai.generate({
        instructions: QC_INSTRUCTIONS,
        input: visionPrompt(input),
        images: input.frames.map(jpegDataUrl),
        allowPaid: true,
        jsonSchema: QC_SCHEMA,
        maxOutputTokens: limit,
        operation: 'qc.review',
        task: 'qc',
        videoId: o.videoId,
        // явный повтор владельцем (/recheck): защита от двойной оплаты того же запроса снимается только по его команде
        ...(o.repeat ? { allowDuplicate: true } : {}),
      });
    } catch (e) {
      if (e instanceof OpenAiIncompleteError) {
        const reason = e.reason ?? 'incomplete';
        throw new VisionIncompleteError(
          `ИИ-проверка остановлена: ${reason === 'max_output_tokens' ? 'исчерпан лимит выходных токенов' : reason} (лимит ${limit}${e.outputTokens !== undefined ? `, выдано ${e.outputTokens}` : ''}${e.reasoningTokens ? `, из них рассуждение ${e.reasoningTokens}` : ''}); оплачено ${e.costRub.toFixed(2)} ₽`,
          e.costRub,
          { reason, limit, outputTokens: e.outputTokens, reasoningTokens: e.reasoningTokens },
        );
      }
      throw e;
    }
    return parseVision(r.text, r.costRub);
  }
}

/** Имитация ИИ-редактора для бесплатных тестов: заранее заданный ответ в формате модели. */
export class FakeVisionReviewer implements VisionReviewer {
  readonly name = 'fake-vision';
  calls: VisionInput[] = [];
  /** Лимиты токенов, с которыми вызывали review (для тестов повторной проверки). */
  limits: (number | undefined)[] = [];
  constructor(
    private readonly answer: { scores: QcScores; issues?: { at: number; category: string; severity: Severity; area: FixArea; problem: string; fix: string }[]; summary?: string },
    /** Тестовый перехват: может бросить VisionIncompleteError (n — номер вызова с 1). */
    private readonly hook?: (n: number, o: { maxOutputTokens?: number }) => void,
    private readonly rub = 0,
  ) {}
  estimateRub(_frames?: number, _chars?: number, maxOutputTokens?: number): number {
    return this.rub * ((maxOutputTokens ?? 8192) / 8192);
  }
  async review(input: VisionInput, o: { videoId?: string; maxOutputTokens?: number } = {}): Promise<VisionResult> {
    this.calls.push(input);
    this.limits.push(o.maxOutputTokens);
    this.hook?.(this.calls.length, o);
    return parseVision(JSON.stringify({ scores: this.answer.scores, issues: this.answer.issues ?? [], summary: this.answer.summary ?? 'имитация ответа модели' }), 0);
  }
}
