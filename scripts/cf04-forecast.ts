import { parseEnv } from '../src/config/env.js';
import { cycleQueries, researchCostEstimate } from '../src/editorial/research.js';
import { CYCLE_SIZE, expertEnv, expertForecastRub, libraryCostEstimate } from '../src/editorial/library.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { qcForecast } from '../src/qc/providers.js';

/**
 * CF-04: прогноз расходов одного цикла на 4 ролика (бесплатный расчёт, без запросов).
 * Тарифы — из окружения; если не заданы — пример: gpt-6-luna $0,10/$0,50, Tavily $0,008/кредит, 100 ₽/$.
 *   npx tsx scripts/cf04-forecast.ts
 */
const env = parseEnv({ USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008', ...process.env, CF_DATA_DIR: '/tmp/cf04-forecast' });
const r = researchCostEstimate(env, cycleQueries(env).length);
const lib = libraryCostEstimate(expertEnv(env), CYCLE_SIZE);
const voice = expertForecastRub(env, loadEpisode('ai-more-work')) * CYCLE_SIZE;
const qcOff = qcForecast(env, 60).rub * CYCLE_SIZE;
const qcAi = qcForecast(parseEnv({ ...process.env, CF_DATA_DIR: '/tmp/x', USD_RUB_RATE: '100', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', QC_IMAGE_INPUT_TOKENS: '85', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'asr', QC_ASR_USD_PER_MIN: '0.006' }), 60).rub * CYCLE_SIZE;
const rows = [
  [`Исследование (${cycleQueries(env).length} запросов Tavily + OpenAI)`, r.totalRub],
  ['4 экспертных сценария (OpenAI, с запасом на исправление)', lib.totalRub],
  ['Озвучка 4 роликов (SpeechKit, по эталону)', voice],
  ['Автопроверка: бесплатные проверки', qcOff],
  ['Публикация (API YouTube/Instagram)', 0],
  ['Статистика 24 ч / 72 ч / 7 дней (API)', 0],
] as const;
const total = rows.reduce((a, [, v]) => a + v, 0);
for (const [k, v] of rows) console.log(`${k}: ${v.toFixed(2)} ₽`);
console.log(`ИТОГО цикл: ${total.toFixed(2)} ₽ (без ИИ-автопроверки)`);
console.log(`Опционально ИИ-автопроверка (пример тарифов, не включена): +${qcAi.toFixed(2)} ₽ → ${(total + qcAi).toFixed(2)} ₽`);
console.log(`Тарифы: OPENAI ${env.OPENAI_PRICES ?? 'встроенный gpt-6-luna'}, Tavily ${env.TAVILY_PRICE_USD_PER_CREDIT}/кредит, ${env.USD_RUB_RATE} ₽/$, SpeechKit ${env.YANDEX_TTS_PRICE_RUB_PER_UNIT} ₽/250 симв.`);
