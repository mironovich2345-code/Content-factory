import type { Env } from '../config/env.js';
import type { OpenAiAdapter } from '../adapters/openai.js';
import { estimateAsrRub, estimateVisionRub } from '../adapters/pricing.js';
import { modelFor } from '../adapters/openaiModels.js';
import type { Recognizer, Word } from './asr.js';
import { OpenAiVisionReviewer, QC_INSTRUCTIONS, type VisionReviewer } from './vision.js';

/**
 * Подключение платных частей контроля качества (CF-03.4) по настройкам окружения.
 * По умолчанию всё выключено: QC_AI_ENABLED=false, QC_ASR_PROVIDER=none — работают только бесплатные проверки.
 * Включение — отдельное решение владельца после проверки тарифа и поддержки изображений выбранной моделью.
 */

/** Распознавание речи через OpenAI /v1/audio/transcriptions (модель QC_ASR_MODEL, цена QC_ASR_USD_PER_MIN). */
export class OpenAiRecognizer implements Recognizer {
  readonly name: string;
  constructor(
    private readonly env: Env,
    private readonly openai: Pick<OpenAiAdapter, 'transcribe'>,
  ) {
    this.name = env.QC_ASR_MODEL ?? 'openai-asr';
  }
  estimateRub(seconds: number): number {
    return this.env.QC_ASR_MODEL ? estimateAsrRub(this.env, seconds) : NaN;
  }
  async transcribe(o: { file: string; seconds: number; idempotencyKey: string; videoId?: string }): Promise<{ words: Word[]; costRub: number }> {
    const r = await this.openai.transcribe({ ...o, allowPaid: true });
    return { words: r.words, costRub: r.costRub };
  }
}

export function qcProviders(env: Env, openai: Pick<OpenAiAdapter, 'generate' | 'transcribe'>): { vision?: VisionReviewer; recognizer?: Recognizer } {
  if (!env.QC_ENABLED || !env.QC_AI_ENABLED) return {};
  return {
    ...(env.QC_VISION_CONFIRMED ? { vision: new OpenAiVisionReviewer(env, openai) } : {}),
    ...(env.QC_ASR_PROVIDER === 'openai' ? { recognizer: new OpenAiRecognizer(env, openai) } : {}),
  };
}

export interface QcForecast {
  /** Оценка платной части на ролик, ₽ (0 — ИИ-проверки выключены). */
  rub: number;
  visionRub: number;
  asrRub: number;
  /** Цена хотя бы одной включённой части неизвестна — эта часть не запустится (неизвестное ≠ 0). */
  unknown: string[];
  ai: boolean;
}

/** Прогноз стоимости ИИ-проверки одного ролика (выборка кадров + распознавание), для согласования расходов. */
export function qcForecast(env: Env, durationSec: number): QcForecast {
  const off = { rub: 0, visionRub: 0, asrRub: 0, unknown: [], ai: false };
  if (!env.QC_ENABLED || !env.QC_AI_ENABLED) return off;
  const unknown: string[] = [];
  let visionRub = 0;
  let asrRub = 0;
  if (env.QC_VISION_CONFIRMED) {
    // промпт: инструкция + сценарий и замечания (~4200 знаков)
    visionRub = estimateVisionRub(env, 'x'.repeat(QC_INSTRUCTIONS.length + 4200), env.QC_FRAMES_MAX, 1500, modelFor(env, 'qc'));
    if (!Number.isFinite(visionRub)) {
      unknown.push('анализ кадров');
      visionRub = 0;
    }
  }
  if (env.QC_ASR_PROVIDER === 'openai') {
    asrRub = env.QC_ASR_MODEL ? estimateAsrRub(env, durationSec) : NaN;
    if (!Number.isFinite(asrRub)) {
      unknown.push('распознавание речи');
      asrRub = 0;
    }
  }
  // сверх потолка проверки QC_BUDGET_RUB платная часть не запускается — в прогноз идёт не больше потолка
  const rub = Math.min(env.QC_BUDGET_RUB, visionRub + asrRub);
  return { rub: Math.round(rub * 100) / 100, visionRub, asrRub, unknown, ai: true };
}
