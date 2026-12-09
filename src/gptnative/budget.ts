import type { Env } from '../config/env.js';
import { modelFor, priceFor } from '../adapters/openaiModels.js';
import { estimateTokens, usdToRub } from '../adapters/pricing.js';

/** CF-09: жёсткий потолок на один мультфильм — 100 ₽ (повышение запрещено; CF09_BUDGET_RUB может только уменьшить). */
export const CF09_HARD_CAP_RUB = 100;
export const MAX_FIX_ITERATIONS = 2;

export const capRub = (env: Env): number => Math.min(CF09_HARD_CAP_RUB, env.CF09_BUDGET_RUB);

export class ExperimentBudget {
  spent = 0;
  readonly log: { op: string; rub: number; model?: string; inTok?: number; outTok?: number; reasoningTok?: number }[] = [];
  constructor(readonly cap: number) {}
  remaining(): number { return Math.max(0, this.cap - this.spent); }
  /** Можно ли начинать платный запрос с худшей стоимостью `worst` (NaN = цена неизвестна → нельзя). */
  canAfford(worst: number, reserveAfter = 0): boolean { return Number.isFinite(worst) && this.spent + worst + reserveAfter <= this.cap + 1e-9; }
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
  rows: CostRow[];
  worstTotalRub: number;
  expectedTotalRub: number;
  directorOutCap: number;
  editorOutCap: number;
  criticOutCap: number;
  notes: string[];
}

export interface PlanInput { directorInTokens: number; editorInTokens: number; criticInTokens: number; imagesPerCritic: number; imageTokens: number; nScenes: number }

/**
 * Смета и лимиты вывода по бюджету. Подбирает лимиты выходных токенов так, чтобы СУММА ХУДШИХ стоимостей не превышала потолок
 * (director + 2 доработки + 3 проверки). Если аниматору остаётся слишком мало токенов — переход на конфигурацию B (экономичная
 * модель для всего). Бюджет при этом не повышается.
 */
export function planCosts(env: Env, inp: PlanInput, forceConfig?: 'A' | 'B'): CostPlan {
  const rate = env.USD_RUB_RATE ?? 100;
  const e = env.USD_RUB_RATE === undefined ? ({ ...env, USD_RUB_RATE: 100 } as Env) : env;
  const cap = capRub(env);
  const anim = modelFor(env, 'native');
  const aux = modelFor(env, 'native_aux');
  const pa = priceFor(e, anim);
  const pu = priceFor(e, aux);
  const notes: string[] = [];
  if (env.USD_RUB_RATE === undefined) notes.push('USD_RUB_RATE не задан — смета посчитана по 100 ₽/$ (предположение); запуск без курса заблокирован');
  if (!pa || !pu) return { rate, cap, config: 'A: аниматор + экономичный критик', rows: [], worstTotalRub: Number.NaN, expectedTotalRub: Number.NaN, directorOutCap: 0, editorOutCap: 0, criticOutCap: 0, notes: [...notes, 'тариф модели неизвестен — смета невозможна'] };
  const criticOut = 1800;
  const usd = (m: { inputUsdPer1M: number; outputUsdPer1M: number }, i: number, o: number) => ((i * m.inputUsdPer1M + o * m.outputUsdPer1M) / 1_000_000) * rate;
  const criticCalls = 3;
  const criticWorst = usd(pu, inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens, criticOut) * criticCalls;
  const build = (cfg: 'A' | 'B'): CostPlan => {
    const m = cfg === 'A' ? pa : pu;
    const modelName = cfg === 'A' ? anim : aux;
    const fixedIn = usd(m, inp.directorInTokens, 0) + 2 * usd(m, inp.editorInTokens, 0);
    const room = cap - criticWorst - fixedIn;
    const outTokBudget = Math.max(0, room / (usd(m, 0, 1)));
    // 60 % выхода — режиссёр, по 20 % — каждая доработка
    const directorOutCap = Math.min(24_000, Math.floor(outTokBudget * 0.6));
    const editorOutCap = Math.min(8_000, Math.floor(outTokBudget * 0.2));
    const dExp = Math.min(directorOutCap, 600 * inp.nScenes + 3000);
    const eExp = Math.min(editorOutCap, 2500);
    const rows: CostRow[] = [
      { step: 'Режиссёр: сцены и код анимации', model: modelName, inTok: inp.directorInTokens, outTokCap: directorOutCap, outTokExpected: dExp, worstRub: usd(m, inp.directorInTokens, directorOutCap), expectedRub: usd(m, inp.directorInTokens, dExp) },
      { step: 'Доработка 1 (только проблемные сцены)', model: modelName, inTok: inp.editorInTokens, outTokCap: editorOutCap, outTokExpected: eExp, worstRub: usd(m, inp.editorInTokens, editorOutCap), expectedRub: usd(m, inp.editorInTokens, eExp) },
      { step: 'Доработка 2 (только проблемные сцены)', model: modelName, inTok: inp.editorInTokens, outTokCap: editorOutCap, outTokExpected: eExp, worstRub: usd(m, inp.editorInTokens, editorOutCap), expectedRub: usd(m, inp.editorInTokens, eExp) },
      { step: 'Критик ×3 (контрольные кадры, итог, повтор)', model: aux, inTok: (inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens) * criticCalls, outTokCap: criticOut * criticCalls, outTokExpected: 900 * criticCalls, worstRub: criticWorst, expectedRub: usd(pu, inp.criticInTokens + inp.imagesPerCritic * inp.imageTokens, 900) * criticCalls },
    ];
    return {
      rate, cap, config: cfg === 'A' ? 'A: аниматор + экономичный критик' : 'B: всё на экономичной модели', rows,
      worstTotalRub: rows.reduce((a, r) => a + r.worstRub, 0), expectedTotalRub: rows.reduce((a, r) => a + r.expectedRub, 0),
      directorOutCap, editorOutCap, criticOutCap: criticOut, notes,
    };
  };
  const a = build('A');
  if (forceConfig === 'B') return build('B');
  // аниматору нужно не меньше ~8 тыс. токенов выхода на режиссёра, иначе ответ оборвётся и деньги будут потрачены впустую
  if (forceConfig === 'A' || a.directorOutCap >= 8_000) return a;
  const b = build('B');
  b.notes.push(`конфигурация A не укладывается в ${cap} ₽ (режиссёру остаётся ${a.directorOutCap} токенов выхода) — выбрана B без повышения бюджета`);
  return b;
}

export const tokensOf = (text: string): number => estimateTokens(text);
