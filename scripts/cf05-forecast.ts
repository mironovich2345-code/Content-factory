import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { TrendseeClient } from '../src/autopilot/trendsee.js';
import { parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';

/**
 * CF-05: стоимость одного полного цикла автопилота (4 ролика), включая Trendsee. Бесплатный расчёт, запросов нет.
 * Тарифы — из окружения; если не заданы — пример: gpt-6-luna $0,10/$0,50, Tavily $0,008/кредит, 100 ₽/$, SpeechKit 0,25 ₽/250 симв.
 * Цена запроса Trendsee в проекте неизвестна: показаны режимы «нет / выгрузка / API с примерной ценой».
 *   npx tsx scripts/cf05-forecast.ts
 */
const base = { USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008', YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', YANDEX_FOLDER_ID: 'fake-folder', ...process.env, CF_DATA_DIR: '/tmp/cf05-forecast' }; // cf-allow-fake-secret
const mk = (over: Record<string, string>) => {
  const env = parseEnv({ ...base, ...over });
  const ledger = Ledger.inDataDir('/tmp/cf05-forecast');
  const sk = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
  return { env, ap: new AutopilotController({ env, trendsee: new TrendseeClient(env), speechkit: sk, store: undefined as never, messenger: undefined as never, ledger, kb: undefined as never, ownerChatId: 0 }) };
};
const scenarios: [string, Record<string, string>][] = [
  ['Trendsee не подключён (сейчас)', {}],
  ['Trendsee: выгрузка на Volume (бесплатно)', { TRENDSEE_IMPORT_FILE: '/dev/null' }],
  ['Trendsee API, цена запроса не задана', { TRENDSEE_API_URL: 'https://api.example', TRENDSEE_API_KEY: 'k' }],
  ['Trendsee API, ПРИМЕР: 2 ₽ за запрос', { TRENDSEE_API_URL: 'https://api.example', TRENDSEE_API_KEY: 'k', TRENDSEE_PRICE_RUB_PER_REQUEST: '2' }],
  ['Trendsee API, ПРИМЕР: 5 ₽ за запрос', { TRENDSEE_API_URL: 'https://api.example', TRENDSEE_API_KEY: 'k', TRENDSEE_PRICE_RUB_PER_REQUEST: '5' }],
];
for (const [name, over] of scenarios) {
  const { env, ap } = mk(over);
  const f = ap.forecast();
  const t = f.budget.totalRub;
  console.log(`\n== ${name}`);
  for (const l of f.lines) console.log(`  ${l.label}: ${l.rub.toFixed(2)} ₽`);
  console.log(`  ИТОГО цикл: ${t.toFixed(2)} ₽ (без резерва на доработку ${(t - f.budget.reworkReserveRub).toFixed(2)} ₽); на ролик ≈ ${(t / 4).toFixed(2)} ₽`);
  console.log(`  Лимиты: ${env.BUDGET_DAILY_RUB} ₽/день → циклов в сутки: ${Math.floor(env.BUDGET_DAILY_RUB / t)}; ${env.BUDGET_MONTHLY_RUB} ₽/месяц → циклов в месяц: ${Math.floor(env.BUDGET_MONTHLY_RUB / t)} (${Math.floor(env.BUDGET_MONTHLY_RUB / t) * 4} роликов)`);
  if (f.unknown.length) console.log(`  ⚠ цена неизвестна: ${f.unknown.join('; ')}`);
}
