import type { Env } from '../config/env.js';
import type { OpenAiAdapter } from '../adapters/openai.js';
import { estimateAsrRub } from '../adapters/pricing.js';
import { modelProblem } from '../adapters/openaiModels.js';
import type { Recognizer, Word } from './asr.js';
import { OpenAiVisionReviewer, estimateQcVisionRub, type VisionReviewer } from './vision.js';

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
  const unknown: string[] = [];
  if (!env.QC_ENABLED) unknown.push('QC_ENABLED');
  if (!env.QC_AI_ENABLED) unknown.push('QC_AI_ENABLED');
  if (!env.QC_VISION_CONFIRMED) unknown.push('QC_VISION_CONFIRMED');
  if (!env.OPENAI_API_KEY) unknown.push('OPENAI_API_KEY');
  if (!env.OPENAI_MODEL_QC || modelProblem(env.OPENAI_MODEL_QC)) unknown.push('OPENAI_MODEL_QC');
  if (env.QC_ASR_PROVIDER !== 'openai') unknown.push('QC_ASR_PROVIDER=openai');
  if (env.QC_ASR_MODEL !== 'whisper-1') unknown.push('QC_ASR_MODEL=whisper-1 (таймкоды слов)');
  if (!(env.QC_ASR_USD_PER_MIN! > 0)) unknown.push('QC_ASR_USD_PER_MIN');
  if (!(env.QC_IMAGE_INPUT_TOKENS! > 0)) unknown.push('QC_IMAGE_INPUT_TOKENS');
  if (!Number.isInteger(env.QC_FRAMES_MAX) || env.QC_FRAMES_MAX < 1 || env.QC_FRAMES_MAX > 24) unknown.push('QC_FRAMES_MAX');
  if (!Number.isInteger(env.QC_MAX_OUTPUT_TOKENS) || env.QC_MAX_OUTPUT_TOKENS < 1024 || env.QC_MAX_OUTPUT_TOKENS > 32768) unknown.push('QC_MAX_OUTPUT_TOKENS (1024–32768)');
  if (!(env.USD_RUB_RATE! > 0)) unknown.push('USD_RUB_RATE');

  // Запас под сценарий, расшифровку, таймкоды выборки и инструментальные замечания.
  const visionRub = estimateQcVisionRub(env, env.QC_FRAMES_MAX, 'x'.repeat(10_000));
  const asrRub = estimateAsrRub(env, durationSec);
  if (!(visionRub > 0 && Number.isFinite(visionRub))) unknown.push('тариф анализа кадров (OPENAI_PRICES)');
  if (visionRub > env.BUDGET_PER_OPERATION_RUB || asrRub > env.BUDGET_PER_OPERATION_RUB) unknown.push('ИИ-проверка превышает лимит запроса');
  const total = visionRub + asrRub;
  if (total > env.QC_BUDGET_RUB || !(env.QC_BUDGET_RUB > 0)) {
    unknown.push(Number.isFinite(total) ? `ИИ-проверка ≈ ${total.toFixed(2)} ₽ превышает QC_BUDGET_RUB=${env.QC_BUDGET_RUB} ₽ (при лимите ответа ${env.QC_MAX_OUTPUT_TOKENS} токенов); рекомендуется QC_BUDGET_RUB=${Math.max(3, Math.ceil(total))}` : 'ИИ-проверка превышает QC_BUDGET_RUB');
  }
  return {
    rub: unknown.length ? 0 : Math.ceil(total * 100 - 1e-9) / 100,
    visionRub, asrRub, unknown,
    ai: env.QC_ENABLED && env.QC_AI_ENABLED,
  };
}

export function qcProductionBlock(env: Env, durationSec = 60): string | undefined {
  const { unknown } = qcForecast(env, durationSec);
  return unknown.length ? `Обязательный QC недоступен: ${unknown.join(', ')}` : undefined;
}
