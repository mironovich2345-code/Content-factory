import type { Env } from '../config/env.js';

/**
 * Модели OpenAI и их тарифы (CF-03.2.1).
 *
 * - Основная модель — gpt-6-luna. Тариф взят со страницы
 *   https://developers.openai.com/api/docs/models/gpt-6-luna по данным владельца (01.12.2026); из среды разработки
 *   страница недоступна, поэтому значение можно переопределить переменной OPENAI_PRICES без изменения кода.
 * - Для исследования, сценариев и будущего AI QC можно выбрать отдельные модели (OPENAI_MODEL_RESEARCH /
 *   OPENAI_MODEL_SCRIPTS / OPENAI_MODEL_QC). Автоматического переключения на другую (в том числе более дорогую)
 *   модель нет: запрос уходит только в настроенную модель, при ошибке — остановка.
 * - Неизвестный тариф = NaN (BudgetGuard блокирует операцию), а не 0.
 */

export const DEFAULT_MODEL = 'gpt-6-luna';

export interface ModelPrice {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  source: string;
}

export const OFFICIAL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'gpt-6-luna': { inputUsdPer1M: 0.1, outputUsdPer1M: 0.5, source: 'developers.openai.com/api/docs/models/gpt-6-luna (данные владельца, 01.12.2026)' },
  // CF-09: эксперимент GPT Native Animation. Тариф — публичная страница модели на 09.12.2026 (вход $8, кеш $0,40, выход $40 за 1 млн).
  'gpt-6.2-astra': { inputUsdPer1M: 8, outputUsdPer1M: 40, source: 'developers.openai.com/api/docs/models/gpt-6.2-astra (09.12.2026)' },
};

/** Модели, которые нельзя использовать (отключение, решение владельца). */
export const DISALLOWED_MODELS: Readonly<Record<string, string>> = {
  'gpt-5-mini': 'отключается 11.12.2026 — не использовать',
  'gpt-4.1-nano': 'отключена 23.10.2026 — не использовать',
};

export type ModelTask = 'default' | 'research' | 'scripts' | 'qc' | 'native' | 'native_aux';

/** CF-09: модель создания анимации и вспомогательная (критик/проверки). Без подмены: не заданы — явные значения по умолчанию, не OPENAI_MODEL. */
export const CF09_DEFAULT_MODEL = 'gpt-6.2-astra';

export function modelFor(env: Env, task: ModelTask = 'default'): string {
  if (task === 'native') return env.CF09_MODEL ?? CF09_DEFAULT_MODEL;
  if (task === 'native_aux') return env.CF09_MODEL_AUX ?? DEFAULT_MODEL;
  const specific = task === 'research' ? env.OPENAI_MODEL_RESEARCH : task === 'scripts' ? env.OPENAI_MODEL_SCRIPTS : task === 'qc' ? env.OPENAI_MODEL_QC : undefined;
  return specific ?? env.OPENAI_MODEL ?? DEFAULT_MODEL;
}

export function modelProblem(model: string): string | undefined {
  const base = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return DISALLOWED_MODELS[model] ?? DISALLOWED_MODELS[base];
}

/** OPENAI_PRICES="gpt-6-luna=0.10/0.50;other=1/4" — переопределение тарифов, $ за 1 млн токенов. */
export function parsePriceOverrides(value: string | undefined): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = {};
  for (const part of (value ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([\w.-]+)\s*=\s*([\d.]+)\s*\/\s*([\d.]+)$/.exec(part);
    if (m) out[m[1]!] = { inputUsdPer1M: Number(m[2]), outputUsdPer1M: Number(m[3]), source: 'OPENAI_PRICES' };
  }
  return out;
}

export function priceFor(env: Env, model: string): ModelPrice | undefined {
  const over = parsePriceOverrides(env.OPENAI_PRICES);
  if (over[model]) return over[model];
  // устаревшие переменные действуют только для основной модели OPENAI_MODEL
  if (model === env.OPENAI_MODEL && env.OPENAI_PRICE_INPUT_USD_PER_1M !== undefined && env.OPENAI_PRICE_OUTPUT_USD_PER_1M !== undefined) {
    return { inputUsdPer1M: env.OPENAI_PRICE_INPUT_USD_PER_1M, outputUsdPer1M: env.OPENAI_PRICE_OUTPUT_USD_PER_1M, source: 'OPENAI_PRICE_*' };
  }
  const base = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return OFFICIAL_PRICES[model] ?? OFFICIAL_PRICES[base];
}
