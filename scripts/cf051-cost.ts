import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { type KbFile, emptyStrategy } from '../src/autopilot/types.js';
import { parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { seedReserve } from '../src/generator/reserve.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';

/**
 * CF-05.1: себестоимость 120 и 300 роликов в месяц с учётом кеширования новостей, пакетной генерации сценариев и
 * пополнения резерва. Бесплатный расчёт, внешних запросов нет. Тарифы — из окружения; если не заданы — пример:
 * gpt-6-luna $0,10/$0,50 за 1M токенов, Tavily $0,008/кредит, 100 ₽/$, SpeechKit 0,25 ₽ за единицу.
 *   npx tsx scripts/cf051-cost.ts
 * Лимиты (5 ₽ / 20 ₽ в день / 300 ₽ в месяц) не меняются: расчёт показывает, помещается ли план в них.
 */
const DIR = '/tmp/cf051-cost';
const base = { USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', OPENAI_API_KEY: 'fake-openai-key-0000', TAVILY_API_KEY: 'fake-tavily-key-0000', YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', YANDEX_FOLDER_ID: 'fake-folder', YANDEX_TTS_PRICE_RUB_PER_UNIT: '0.25', ...process.env, CF_DATA_DIR: DIR } as Record<string, string>; // cf-allow-fake-secret

const NOW = new Date('2026-12-01T09:00:00Z');
const nextId = (kb: KbFile) => `kt${++kb.seq}`;

function kbWith(o: { news: 'due' | 'fresh'; unused: 'enough' | 'low' }): KbFile {
  const kb: KbFile = { schema: 1, seq: 0, topics: {}, snapshots: {}, strategy: emptyStrategy(NOW.toISOString()), strategyHistory: [], videos: {}, recommendations: [] };
  seedReserve(kb, NOW.toISOString(), nextId);
  if (o.unused === 'low') for (const t of Object.values(kb.topics).slice(0, 45)) t.status = 'produced';
  if (o.news === 'fresh') kb.news = { items: [], lastRunAt: NOW.toISOString() };
  return kb;
}

function controller(over: Record<string, string>, kb: KbFile) {
  const env = parseEnv({ ...base, ...over });
  const ledger = Ledger.inDataDir(DIR);
  const sk = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
  const ap = new AutopilotController({ env, speechkit: sk, store: undefined as never, messenger: undefined as never, ledger, kb: { read: () => kb } as never, ownerChatId: 0, now: () => NOW } as never);
  return { env, ap };
}

const rub = (v: number) => `${v.toFixed(2)} ₽`;

interface Model {
  name: string;
  videosPerMonth: number;
  /** Роликов в суточном цикле. */
  perCycle: number;
  /** Сценарии пачками по … (1 — как в CF-05: по одному). */
  batch: number;
  /** Новости: раз в N дней с кешем (1 — как в CF-05: каждый цикл). */
  newsEvery: number;
  newsQueries: number;
  reserve: boolean;
}

function month(m: Model) {
  const over = { AUTOPILOT_SCRIPT_BATCH: String(m.batch), NEWS_QUERIES_PER_RUN: String(m.newsQueries), NEWS_EVERY_DAYS: String(m.newsEvery), AUTOPILOT_VIDEOS: String(m.perCycle) };
  const days = 30;
  const cycles = m.videosPerMonth / m.perCycle;
  const due = controller(over, kbWith({ news: 'due', unused: 'enough' })).ap.forecast(m.perCycle).budget;
  const fresh = controller(over, kbWith({ news: 'fresh', unused: 'enough' })).ap.forecast(m.perCycle).budget;
  const low = controller(over, kbWith({ news: 'fresh', unused: 'low' })).ap.forecast(m.perCycle).budget;
  const newsOne = due.researchRub + due.annotateRub;
  const newsRuns = Math.min(cycles, Math.ceil(days / m.newsEvery));
  const refillOne = low.refillRub; // одно пополнение на RESERVE_REFILL_TARGET тем
  // тем нужно по одной на ролик на первом проходе; 50 в первоначальном резерве, остальное — пополнения (углы дают запас сверх этого)
  const topicsNeeded = Math.max(0, m.videosPerMonth - 50);
  const refills = m.reserve ? Math.ceil(topicsNeeded / 30) : 0;
  const perVideoFixed = fresh.scriptsRub / m.perCycle + fresh.voiceRub / m.perCycle + fresh.qcRub / m.perCycle;
  const production = cycles * (fresh.scriptsRub + fresh.voiceRub + fresh.qcRub);
  const rework = cycles * fresh.reworkReserveRub;
  const news = newsRuns * newsOne;
  const refill = refills * refillOne;
  const total = production + news + refill;
  return { cycles, news, newsRuns, refill, refills, production, rework, total, totalWithRework: total + rework, perVideo: total / m.videosPerMonth, perVideoFixed, cycleCost: fresh.totalRub - fresh.reworkReserveRub + (newsOne + refillOne) / Math.max(1, cycles) };
}

const scenarios: Model[] = [
  { name: 'CF-05 (было): новости каждый цикл, 9 запросов, сценарии по одному', videosPerMonth: 120, perCycle: 4, batch: 1, newsEvery: 1, newsQueries: 9, reserve: false },
  { name: 'CF-05.1: новости раз в 3 дня × 3 запроса, сценарии пачками по 2 (CF-05.2), резерв', videosPerMonth: 120, perCycle: 4, batch: 2, newsEvery: 3, newsQueries: 3, reserve: true },
  { name: 'CF-05 (было): новости каждый цикл, 9 запросов, сценарии по одному', videosPerMonth: 300, perCycle: 10, batch: 1, newsEvery: 1, newsQueries: 9, reserve: false },
  { name: 'CF-05.1: новости раз в 3 дня × 3 запроса, сценарии пачками по 2 (CF-05.2), резерв', videosPerMonth: 300, perCycle: 10, batch: 2, newsEvery: 3, newsQueries: 3, reserve: true },
];

const limits = parseEnv({ ...base });
for (const m of scenarios) {
  const r = month(m);
  const dayCost = r.production / r.cycles; // стоимость суточного цикла без новостей и пополнений
  console.log(`\n== ${m.videosPerMonth} роликов/мес · ${m.name}`);
  console.log(`  Производство (сценарии + озвучка + ИИ-проверка): ${rub(r.production)}  (${rub(r.perVideoFixed)} за ролик)`);
  console.log(`  Новости: ${r.newsRuns} обновл. за месяц → ${rub(r.news)}`);
  console.log(`  Пополнение резерва: ${r.refills} раз → ${rub(r.refill)}`);
  console.log(`  ИТОГО без резерва на доработку: ${rub(r.total)} · на ролик ${rub(r.perVideo)}`);
  console.log(`  Резерв на автодоработку (расходуется только при дефекте): ещё до ${rub(r.rework)} → максимум ${rub(r.totalWithRework)}`);
  console.log(`  Суточный цикл (${m.perCycle} роликов): ≈ ${rub(dayCost)} при лимите ${limits.BUDGET_DAILY_RUB} ₽/день; месяц ${rub(r.total)} при лимите ${limits.BUDGET_MONTHLY_RUB} ₽/мес → ${r.total <= limits.BUDGET_MONTHLY_RUB ? 'помещается' : `НЕ помещается (нужно ещё ${rub(r.total - limits.BUDGET_MONTHLY_RUB)}; лимиты не менялись)`}`);
}
