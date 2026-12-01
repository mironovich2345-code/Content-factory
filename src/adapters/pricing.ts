import type { Env } from '../config/env.js';
import { modelFor, priceFor } from './openaiModels.js';

/**
 * Оценка стоимости платных операций в рублях.
 * Тарифы OpenAI/Tavily задаются владельцем; если тариф не задан — возвращается NaN,
 * и BudgetGuard блокирует операцию.
 */

export function usdToRub(env: Env, usd: number): number {
  if (env.USD_RUB_RATE === undefined) return Number.NaN;
  return usd * env.USD_RUB_RATE;
}

/** Грубая верхняя оценка токенов для русского текста (~2 символа на токен). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2);
}

export function estimateOpenAiRub(env: Env, inputText: string, maxOutputTokens: number, model: string = modelFor(env)): number {
  const p = priceFor(env, model);
  if (!p) return Number.NaN;
  // max_output_tokens в Responses API включает и токены рассуждения — оценка остаётся верхней границей
  return usdToRub(env, (estimateTokens(inputText) * p.inputUsdPer1M + maxOutputTokens * p.outputUsdPer1M) / 1_000_000);
}

/**
 * CF-03.4: оценка запроса с изображениями кадров. Токены изображения зависят от модели и detail — задаются
 * QC_IMAGE_INPUT_TOKENS по тарифам выбранной модели; не заданы — цена неизвестна (NaN), запуск блокируется.
 */
export function estimateVisionRub(env: Env, inputText: string, images: number, maxOutputTokens: number, model: string): number {
  const p = priceFor(env, model);
  if (!p || (images > 0 && env.QC_IMAGE_INPUT_TOKENS === undefined)) return Number.NaN;
  const tokens = estimateTokens(inputText) + images * (env.QC_IMAGE_INPUT_TOKENS ?? 0);
  return usdToRub(env, (tokens * p.inputUsdPer1M + maxOutputTokens * p.outputUsdPer1M) / 1_000_000);
}

/** CF-03.4: распознавание речи — по минутам аудио (QC_ASR_USD_PER_MIN); не задано — NaN. */
export function estimateAsrRub(env: Env, seconds: number): number {
  if (env.QC_ASR_USD_PER_MIN === undefined) return Number.NaN;
  return usdToRub(env, (Math.ceil(seconds) / 60) * env.QC_ASR_USD_PER_MIN);
}

export function actualOpenAiRub(env: Env, inputTokens: number, outputTokens: number, model: string = modelFor(env)): number {
  const p = priceFor(env, model);
  if (!p) return Number.NaN;
  return usdToRub(env, (inputTokens * p.inputUsdPer1M + outputTokens * p.outputUsdPer1M) / 1_000_000);
}

export function estimateTavilyRub(env: Env, credits: number): number {
  if (env.TAVILY_PRICE_USD_PER_CREDIT === undefined) return Number.NaN;
  return usdToRub(env, credits * env.TAVILY_PRICE_USD_PER_CREDIT);
}

// ---------------- Yandex SpeechKit ----------------

/** Число символов так, как его видит провайдер: кодовые точки Unicode, включая пробелы и знаки. */
export function speechkitChars(text: string): number {
  return [...text].length;
}

/**
 * Единицы тарификации ОДНОГО запроса: блоки по YANDEX_TTS_UNIT_CHARS символов,
 * округление вверх, минимум одна единица за непустой запрос.
 * Пример при блоке 250: 1 симв. → 1 ед., 250 → 1 ед., 251 → 2 ед.
 */
export function speechkitBillingUnits(env: Env, text: string): number {
  const chars = speechkitChars(text);
  if (chars === 0) return 0;
  return Math.max(1, Math.ceil(chars / env.YANDEX_TTS_UNIT_CHARS));
}

/** Стоимость одного запроса синтеза. */
export function estimateSpeechkitRequestRub(env: Env, text: string): number {
  return speechkitBillingUnits(env, text) * env.YANDEX_TTS_PRICE_RUB_PER_UNIT;
}

/** Стоимость серии запросов: каждый запрос тарифицируется отдельно. */
export function estimateSpeechkitRequestsRub(env: Env, requests: string[]): number {
  return requests.reduce((sum, t) => sum + estimateSpeechkitRequestRub(env, t), 0);
}

/** Оценка продолжительности речи в секундах. */
export function estimateSpeechSeconds(env: Env, text: string, speed = env.YANDEX_TTS_SPEED): number {
  return speechkitChars(text) / (env.YANDEX_TTS_CHARS_PER_SECOND * Math.max(speed, 0.1));
}
