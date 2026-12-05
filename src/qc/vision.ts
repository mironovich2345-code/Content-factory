import type { Env } from '../config/env.js';
import type { OpenAiAdapter } from '../adapters/openai.js';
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
}

export interface VisionResult {
  scores: QcScores;
  issues: QcIssue[];
  summary: string;
  costRub: number;
}

export interface VisionReviewer {
  readonly name: string;
  estimateRub(frames: number, promptChars: number): number;
  review(input: VisionInput, o: { videoId?: string }): Promise<VisionResult>;
}

export const VISION_CATEGORIES = ['readability', 'cropped', 'overlap', 'safe_zone', 'character', 'metaphor', 'graphics_speech', 'variety', 'dynamics', 'finale', 'other'] as const;

export const QC_INSTRUCTIONS = `Ты — строгий выпускающий редактор коротких вертикальных роликов (1080×1920) про Геннадия:
серый кот в чёрном костюме, белой рубашке и красном галстуке, офисный эксперт. Формат — экспертный ролик 45–60 с:
ведущий, инфографика, демонстрация ИИ, инструкция, короткие сценки, финал с одним призывом.
Тебе переданы ТОЛЬКО отдельные кадры с таймкодами (выборка), а не непрерывное видео, и текст речи. Звук ты не слышишь.
Оцени и верни JSON по схеме:
- scores: hook (0–20) сила хука в первые 3 с; value (0–20) практическая польза; visual (0–20) визуальная подача;
  dynamics (0–15) разнообразие и динамика кадров; audio (0–15) речь и звук ТОЛЬКО по транскрипции и замечаниям
  инструментальной проверки; cta (0–10) финал и призыв.
- issues: только реальные проблемы, видимые на кадрах или следующие из текста: читаемость текста, обрезанные
  элементы, наложение субтитров/персонажей/графики, безопасные зоны Instagram и YouTube (нижние 300 px, верхние 160 px),
  переполнение строк внутри карточек, пересечение текста с иконками, таймером, персонажем и CTA.
  Отдельно проверь Геннадия на каждом кадре: один закрытый или полузакрытый глаз, деформация морды, съехавшие
  черты лица и дефектная поза относятся к character. Симметричное моргание допустимо.
  Для overlap, safe_zone, cropped, character и нечитаемого текста ставь минимум major.
  Также оцени логичность визуальных метафор, соответствие графики произносимому тексту,
  разнообразие кадров, качество финала. Для каждой — at (таймкод кадра), category, severity (critical|major|minor),
  area (script|visual|voice|edit), problem, fix — конкретно и коротко.
Не оценивай охват и удержание аудитории. Не выдумывай то, чего нет на кадрах.`;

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
    input.instrumental.length ? `Замечания инструментальной проверки: ${input.instrumental.map((i) => `${i.at?.toFixed(1) ?? '—'} с: ${i.problem}`).join('; ').slice(0, 1500)}` : 'Инструментальная проверка замечаний не нашла.',
  ].join('\n');
}

export const QC_OUTPUT_TOKENS = 1500;
export const QC_SCHEMA = { name: 'qc_review', schema: SCHEMA as unknown as Record<string, unknown> };

export function estimateQcVisionRub(env: Env, frames: number, input: string, model = modelFor(env, 'qc')): number {
  return estimateVisionRub(env, QC_INSTRUCTIONS + input + JSON.stringify(QC_SCHEMA), frames, QC_OUTPUT_TOKENS, model);
}

const clampScores = (s: Partial<QcScores>): QcScores =>
  Object.fromEntries((Object.keys(SCORE_MAX) as (keyof QcScores)[]).map((k) => [k, Math.max(0, Math.min(SCORE_MAX[k], Math.round(Number(s[k] ?? 0))))])) as unknown as QcScores;

export function parseVision(text: string, costRub: number): VisionResult {
  const j = JSON.parse(text) as { scores: Partial<QcScores>; issues: { at: number; category: string; severity: Severity; area: FixArea; problem: string; fix: string }[]; summary: string };
  return {
    scores: clampScores(j.scores),
    issues: j.issues.map((i) => ({ at: i.at, check: `vision:${i.category}`, area: i.area, severity: i.severity, problem: i.problem, fix: i.fix, method: 'ai-frames' as const })),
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
  estimateRub(frames: number, promptChars: number): number {
    return estimateQcVisionRub(this.env, frames, 'x'.repeat(promptChars), this.name);
  }
  async review(input: VisionInput, o: { videoId?: string }): Promise<VisionResult> {
    const r = await this.openai.generate({
      instructions: QC_INSTRUCTIONS,
      input: visionPrompt(input),
      images: input.frames.map(jpegDataUrl),
      allowPaid: true,
      jsonSchema: QC_SCHEMA,
      maxOutputTokens: QC_OUTPUT_TOKENS,
      operation: 'qc.review',
      task: 'qc',
      videoId: o.videoId,
    });
    return parseVision(r.text, r.costRub);
  }
}

/** Имитация ИИ-редактора для бесплатных тестов: заранее заданный ответ в формате модели. */
export class FakeVisionReviewer implements VisionReviewer {
  readonly name = 'fake-vision';
  calls: VisionInput[] = [];
  constructor(private readonly answer: { scores: QcScores; issues?: { at: number; category: string; severity: Severity; area: FixArea; problem: string; fix: string }[]; summary?: string }) {}
  estimateRub(): number {
    return 0;
  }
  async review(input: VisionInput): Promise<VisionResult> {
    this.calls.push(input);
    return parseVision(JSON.stringify({ scores: this.answer.scores, issues: this.answer.issues ?? [], summary: this.answer.summary ?? 'имитация ответа модели' }), 0);
  }
}
