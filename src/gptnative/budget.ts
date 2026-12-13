import type { Env } from '../config/env.js';
import { modelFor, priceFor } from '../adapters/openaiModels.js';
import { estimateTokens, usdToRub } from '../adapters/pricing.js';

/** CF-09: жёсткий потолок на один мультфильм — 100 ₽ (повышение запрещено; CF09_BUDGET_RUB может только уменьшить). */
export const CF09_HARD_CAP_RUB = 100;
export const MAX_FIX_ITERATIONS = 2;


/**
 * CF-09.7: коммерческие потолки НА ПОПЫТКУ. Standard 15 ₽ = GPT 9 + прочее (озвучка, рендер, хранение) 6;
 * Pro 25 ₽ = GPT 18 + прочее 7. До 40 попыток на 30 готовых роликов в месяц; неудачные попытки считаются.
 * reserve — неприкосновенный остаток GPT-бюджета (плановые запросы в него не заходят).
 */
export type Tier = 'standard' | 'pro';
export const TIERS: Record<Tier, { total: number; gpt: number; other: number; reserve: number }> = {
  standard: { total: 15, gpt: 9, other: 6, reserve: 1 },
  pro: { total: 25, gpt: 18, other: 7, reserve: 2 },
};
export const MAX_ATTEMPTS_PER_MONTH = 40;
export const READY_VIDEOS_PER_MONTH = 30;
export const capRub = (env: Env, tier?: Tier): number => Math.min(tier ? TIERS[tier].gpt : CF09_HARD_CAP_RUB, env.CF09_BUDGET_RUB);
export const reserveFor = (tier?: Tier): number => (tier ? TIERS[tier].reserve : CF09_RESERVE_RUB);

export class ExperimentBudget {
  spent = 0;
  readonly log: { op: string; rub: number; model?: string; inTok?: number; outTok?: number; reasoningTok?: number; ms?: number }[] = [];
  /** reserve — неприкосновенный резерв (CF-09.4): плановые запросы не должны залезать в последние `reserve` ₽ потолка. */
  constructor(readonly cap: number, readonly reserve = 0, spent0 = 0, log0: ExperimentBudget['log'] = []) { this.spent = spent0; this.log.push(...log0); }
  remaining(): number { return Math.max(0, this.cap - this.spent); }
  /** Можно ли начинать платный запрос с худшей стоимостью `worst` (NaN = цена неизвестна → нельзя). */
  canAfford(worst: number, reserveAfter = 0): boolean { return Number.isFinite(worst) && this.spent + worst + reserveAfter <= this.cap - this.reserve + 1e-9; }
  add(op: string, rub: number, extra: Omit<(typeof this.log)[number], 'op' | 'rub'> = {}): void {
    this.spent += rub;
    this.log.push({ op, rub, ...extra });
  }
}

/** Худшая стоимость запроса: весь вход + весь лимит выхода (включая рассуждение) по тарифу модели; `images` — токенов на изображения. */
export function worstCaseRub(env: Env, model: string, inputChars: number, maxOutputTokens: number, imageTokens = 0): number {
  const p = priceFor(env, model);
  if (!p) return Number.NaN;
  const rate = env.USD_RUB_RATE;
  if (rate === undefined) return Number.NaN;
  return usdToRub(env, ((Math.ceil(inputChars / 2) + imageTokens) * p.inputUsdPer1M + maxOutputTokens * p.outputUsdPer1M) / 1_000_000);
}

export interface CostRow { step: string; model: string; inTok: number; outTokCap: number; outTokExpected: number; worstRub: number; expectedRub: number }
export interface CostPlan {
  rate: number;
  cap: number;
  config: 'A: аниматор + экономичный критик' | 'B: всё на экономичной модели';
  /** false — режиссёру (Astra) не хватает выхода в пределах потолка: запуск НЕ стартует, решение за владельцем (автопереключения на Luna нет). */
  fits: boolean;
  rows: CostRow[];
  worstTotalRub: number;
  expectedTotalRub: number;
  directorOutCap: number;
  editorOutCap: number;
  criticOutCap: number;
  /** CF-09.5: лимиты выхода режиссёрского плана и проверки плана (экономичная модель). */
  planOutCap: number;
  checkOutCap: number;
  notes: string[];
}

/** Меньше этого режиссёр не уложится (ответ оборвётся, деньги потрачены впустую). */
export const MIN_DIRECTOR_OUT = 8_000;

/** Резерв CF-09.4: расчётный запас потолка (не планируется к расходу). */
export const CF09_RESERVE_RUB = 10;

export interface PlanInput { tier?: Tier; planIn?: number; checkIn?: number; reserveRub?: number; criticCalls?: number; directorInTokens: number; editorInTokens: number; criticInTokens: number; imagesPerCritic: number; imageTokens: number; nScenes: number }

/**
 * Смета и лимиты вывода по бюджету. Подбирает лимиты выходных токенов так, чтобы СУММА ХУДШИХ стоимостей не превышала потолок
 * (director + 2 доработки + 3 проверки). Если аниматору остаётся слишком мало токенов — fits=false и остановка (автоподмены модели нет).
 */
export function planCosts(env: Env, inp: PlanInput, forceConfig?: 'A' | 'B'): CostPlan {
  const rate = env.USD_RUB_RATE ?? 100;
  const e = env.USD_RUB_RATE === undefined ? ({ ...env, USD_RUB_RATE: 100 } as Env) : env;
  const cap = capRub(env, inp.tier) - (inp.reserveRub ?? 0);
  const anim = modelFor(env, 'native');
  const aux = modelFor(env, 'native_aux');
  const pa = priceFor(e, anim);
  const pu = priceFor(e, aux);
  const notes: string[] = [];
  if (env.USD_RUB_RATE === undefined) notes.push('USD_RUB_RATE не задан — смета посчитана по 100 ₽/$ (предположение); запуск без курса заблокирован');
  if (!pa || !pu) return { rate, cap, config: 'A: аниматор + экономичный критик', fits: false, rows: [], worstTotalRub: Number.NaN, expectedTotalRub: Number.NaN, directorOutCap: 0, editorOutCap: 0, criticOutCap: 0, planOutCap: 0, checkOutCap: 0, notes: [...notes, 'тариф модели неизвестен — смета невозможна'] };
  const criticOut = 1800;
  const usd = (m: { inputUsdPer1M: number; outputUsdPer1M: number }, i: number, o: number) => ((i * m.inputUsdPer1M + o * m.outputUsdPer1M) / 1_000_000) * rate;
  const criticCalls = inp.criticCalls ?? 3;
  const planOut = 3500;
  const checkOut = 1500;
  const planIn = inp.planIn ?? 0;
  const checkIn = inp.checkIn ?? 0;
  const planWorst = planIn ? usd(pu, planIn, planOut) + usd(pu, checkIn, checkOut) : 0;
  const criticWorst = usd(pu, inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens, criticOut) * criticCalls;
  const build = (cfg: 'A' | 'B'): CostPlan => {
    const m = cfg === 'A' ? pa : pu;
    const modelName = cfg === 'A' ? anim : aux;
    const fixedIn = usd(m, inp.directorInTokens, 0) + 2 * usd(m, inp.editorInTokens, 0);
    const room = cap - criticWorst - fixedIn - planWorst;
    const outTokBudget = Math.max(0, room / (usd(m, 0, 1)));
    // 60 % выхода — режиссёр, по 20 % — каждая доработка
    const directorOutCap = Math.min(24_000, Math.floor(outTokBudget * 0.6));
    const editorOutCap = Math.min(8_000, Math.floor(outTokBudget * 0.2));
    const dExp = Math.min(directorOutCap, 600 * inp.nScenes + 3000);
    const eExp = Math.min(editorOutCap, 2500);
    const rows: CostRow[] = [
      ...(planIn ? [
        { step: 'Режиссёрский план (реплика → действие, объекты, пример)', model: aux, inTok: planIn, outTokCap: planOut, outTokExpected: 1500, worstRub: usd(pu, planIn, planOut), expectedRub: usd(pu, planIn, 1500) },
        { step: 'Проверка плана и сцен по тексту (до рендера)', model: aux, inTok: checkIn, outTokCap: checkOut, outTokExpected: 500, worstRub: usd(pu, checkIn, checkOut), expectedRub: usd(pu, checkIn, 500) },
      ] : []),
      { step: 'Режиссёр: сцены и код анимации', model: modelName, inTok: inp.directorInTokens, outTokCap: directorOutCap, outTokExpected: dExp, worstRub: usd(m, inp.directorInTokens, directorOutCap), expectedRub: usd(m, inp.directorInTokens, dExp) },
      { step: 'Доработка 1 (только проблемные сцены)', model: modelName, inTok: inp.editorInTokens, outTokCap: editorOutCap, outTokExpected: eExp, worstRub: usd(m, inp.editorInTokens, editorOutCap), expectedRub: usd(m, inp.editorInTokens, eExp) },
      { step: 'Доработка 2 (только проблемные сцены)', model: modelName, inTok: inp.editorInTokens, outTokCap: editorOutCap, outTokExpected: eExp, worstRub: usd(m, inp.editorInTokens, editorOutCap), expectedRub: usd(m, inp.editorInTokens, eExp) },
      { step: `Критик ×${criticCalls} (контрольные кадры, итоговое видео, повторы)`, model: aux, inTok: (inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens) * criticCalls, outTokCap: criticOut * criticCalls, outTokExpected: 900 * criticCalls, worstRub: criticWorst, expectedRub: usd(pu, inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens, 900) * criticCalls },
    ];
    return {
      rate, cap, fits: cfg === 'B' || directorOutCap >= MIN_DIRECTOR_OUT, config: cfg === 'A' ? 'A: аниматор + экономичный критик' : 'B: всё на экономичной модели', rows,
      worstTotalRub: rows.reduce((a, r) => a + r.worstRub, 0), expectedTotalRub: rows.reduce((a, r) => a + r.expectedRub, 0),
      directorOutCap, editorOutCap, criticOutCap: criticOut, planOutCap: planOut, checkOutCap: checkOut, notes,
    };
  };
  // Автопереключения на экономичную модель в роли режиссёра НЕТ: B — только по явному forceConfig (решение владельца).
  if (forceConfig === 'B') return build('B');
  const a = build('A');
  if (!a.fits) a.notes.push(`Astra не укладывается в ${cap} ₽ (режиссёру остаётся ${a.directorOutCap} токенов выхода, нужно ≥ ${MIN_DIRECTOR_OUT}) — запуск остановлен; переход на Luna только с согласия владельца`);
  return a;
}

export const tokensOf = (text: string): number => estimateTokens(text);
