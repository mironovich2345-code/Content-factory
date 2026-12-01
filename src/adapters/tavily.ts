import type { Env } from '../config/env.js';
import { BudgetGuard } from '../core/budget.js';
import { stableHash } from '../core/cache.js';
import { HttpError, MissingConfigError } from '../core/errors.js';
import { httpJson } from '../core/http.js';
import type { Ledger } from '../core/ledger.js';
import { registerSecret } from '../core/redact.js';
import { estimateTavilyRub } from './pricing.js';
import { errorResult } from './diagnostics.js';
import { type CheckResult, result } from './types.js';

/**
 * Адаптер Tavily (поиск трендов и фактов).
 * Поиск расходует кредиты → проходит BudgetGuard. Проверка ключа — GET /usage (кредиты не тратит).
 */

export interface TavilySearchOptions {
  query: string;
  depth?: 'basic' | 'advanced';
  maxResults?: number;
  /** Период публикаций (Tavily time_range). */
  timeRange?: 'day' | 'week' | 'month' | 'year';
  topic?: 'general' | 'news';
  /** Фактическое потребление: кредиты по ответу Tavily и расчётная стоимость по PAYG. */
  onUsage?: (u: { credits: number; costRub: number }) => void;
  allowPaid: boolean;
  allowDuplicate?: boolean;
  videoId?: string;
}

export interface TavilyResult {
  title: string;
  url: string;
  content: string;
  score?: number;
  published_date?: string;
}

export class TavilyAdapter {
  constructor(
    private readonly env: Env,
    private readonly ledger: Ledger,
    private readonly guard: BudgetGuard,
  ) {
    registerSecret(env.TAVILY_API_KEY);
  }

  private key(): string {
    if (!this.env.TAVILY_API_KEY) throw new MissingConfigError(['TAVILY_API_KEY']);
    return this.env.TAVILY_API_KEY;
  }

  async search(opts: TavilySearchOptions): Promise<TavilyResult[]> {
    const key = this.key();
    const depth = opts.depth ?? 'basic';
    const credits = depth === 'advanced' ? 2 : 1;
    const estimate = estimateTavilyRub(this.env, credits);
    const body = {
      query: opts.query,
      search_depth: depth,
      max_results: Math.min(opts.maxResults ?? 5, 10),
      ...(opts.timeRange ? { time_range: opts.timeRange } : {}),
      ...(opts.topic ? { topic: opts.topic } : {}),
    };
    const reservation = await this.guard.reserve({
      provider: 'tavily',
      operation: `search.${depth}`,
      estimatedCostRub: estimate,
      explicitApproval: opts.allowPaid,
      idempotencyKey: stableHash({ provider: 'tavily', body }),
      allowDuplicate: opts.allowDuplicate,
      videoId: opts.videoId,
    });
    let res;
    try {
      res = await httpJson<{ results: TavilyResult[]; usage?: { credits?: number } }>({
        url: 'https://api.tavily.com/search',
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: { ...body, include_usage: true },
        timeoutMs: this.env.TAVILY_TIMEOUT_MS,
        retries: 0,
        label: 'tavily.search',
      });
    } catch (e) {
      reservation.fail(e);
      throw e;
    }
    const usedCredits = res.data.usage?.credits ?? credits;
    // Бесплатная квота не вычитается: без подтверждённого остатка каждый кредит считается по PAYG (верхняя граница).
    const costRub = estimateTavilyRub(this.env, usedCredits);
    reservation.settle(costRub, { credits: usedCredits });
    opts.onUsage?.({ credits: usedCredits, costRub });
    return res.data.results ?? [];
  }

  /** Использование кредитов (GET /usage, бесплатно). Поля ответа не фиксированы документацией в коде — возвращаем как есть. */
  async usage(): Promise<Record<string, unknown>> {
    const res = await httpJson<Record<string, unknown>>({
      url: 'https://api.tavily.com/usage',
      headers: { Authorization: `Bearer ${this.key()}` },
      timeoutMs: this.env.HTTP_TIMEOUT_MS,
      label: 'tavily.usage',
    });
    this.ledger.record({ provider: 'tavily', operation: 'usage', status: 'ok', paid: false, estimatedCostRub: 0 });
    return res.data;
  }

  async check(): Promise<CheckResult> {
    const name = 'Tavily API';
    if (!this.env.TAVILY_API_KEY) return result(name, 'NOT_CONFIGURED', 'offline', 'не задан TAVILY_API_KEY');
    try {
      const res = await httpJson<Record<string, unknown>>({
        url: 'https://api.tavily.com/usage',
        headers: { Authorization: `Bearer ${this.key()}` },
        timeoutMs: this.env.HTTP_TIMEOUT_MS,
        label: 'tavily.usage',
      });
      this.ledger.record({ provider: 'tavily', operation: 'usage', status: 'ok', paid: false, estimatedCostRub: 0 });
      return result(name, 'OK', 'real', 'ключ принят (GET /usage, кредиты не расходуются)', [
        `ответ usage: ${JSON.stringify(res.data).slice(0, 300)}`,
      ]);
    } catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
        return result(name, 'FAIL', 'real', 'ключ отклонён (401/403)');
      }
      if (e instanceof HttpError && e.status === 404) {
        return result(name, 'NOT_VERIFIED', 'real', 'эндпоинт /usage недоступен; ключ не проверен без платного поиска');
      }
      return errorResult(name, 'tavily', e);
    }
  }
}
