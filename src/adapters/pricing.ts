import type { Env } from '../config/env.js';

/**
 * Оценка стоимости платных операций в рублях.
 * Все тарифы задаются в .env владельцем по актуальным прайсам.
 * Если тариф не задан — возвращается NaN, и BudgetGuard блокирует операцию.
 */

export function usdToRub(env: Env, usd: number): number {
  if (env.USD_RUB_RATE === undefined) return Number.NaN;
  return usd * env.USD_RUB_RATE;
}

/** Грубая верхняя оценка токенов для русского текста (~2 символа на токен). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2);
}

export function estimateOpenAiRub(env: Env, inputText: string, maxOutputTokens: number): number {
  if (env.OPENAI_PRICE_INPUT_USD_PER_1M === undefined || env.OPENAI_PRICE_OUTPUT_USD_PER_1M === undefined) {
    return Number.NaN;
  }
  const usd =
    (estimateTokens(inputText) * env.OPENAI_PRICE_INPUT_USD_PER_1M + maxOutputTokens * env.OPENAI_PRICE_OUTPUT_USD_PER_1M) /
    1_000_000;
  return usdToRub(env, usd);
}

export function actualOpenAiRub(env: Env, inputTokens: number, outputTokens: number): number {
  if (env.OPENAI_PRICE_INPUT_USD_PER_1M === undefined || env.OPENAI_PRICE_OUTPUT_USD_PER_1M === undefined) {
    return Number.NaN;
  }
  const usd =
    (inputTokens * env.OPENAI_PRICE_INPUT_USD_PER_1M + outputTokens * env.OPENAI_PRICE_OUTPUT_USD_PER_1M) / 1_000_000;
  return usdToRub(env, usd);
}

export function estimateTavilyRub(env: Env, credits: number): number {
  if (env.TAVILY_PRICE_USD_PER_CREDIT === undefined) return Number.NaN;
  return usdToRub(env, credits * env.TAVILY_PRICE_USD_PER_CREDIT);
}

/** Тарифицируемые символы SpeechKit (с учётом возможного минимума на запрос). */
export function speechkitBillableChars(env: Env, text: string): number {
  return Math.max([...text].length, env.YANDEX_TTS_MIN_BILLABLE_CHARS);
}

export function estimateSpeechkitRub(env: Env, text: string): number {
  if (env.YANDEX_TTS_PRICE_RUB_PER_1M_CHARS === undefined) return Number.NaN;
  return (speechkitBillableChars(env, text) * env.YANDEX_TTS_PRICE_RUB_PER_1M_CHARS) / 1_000_000;
}
