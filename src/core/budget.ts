import type { Env } from '../config/env.js';
import { BudgetError } from './errors.js';
import { type Ledger, type Provider, startOfDay, startOfMonth } from './ledger.js';

/**
 * Программный контроль расходов.
 *
 * Уведомление Yandex Cloud на 500 ₽ — не жёсткий лимит, поэтому каждая платная
 * операция обязана пройти BudgetGuard.authorize() ДО отправки запроса.
 */

export interface BudgetLimits {
  paidAllowed: boolean;
  perOperationRub: number;
  dailyRub: number;
  monthlyRub: number;
}

export function limitsFromEnv(env: Env): BudgetLimits {
  return {
    paidAllowed: env.PAID_OPERATIONS_ALLOWED,
    perOperationRub: env.BUDGET_PER_OPERATION_RUB,
    dailyRub: env.BUDGET_DAILY_RUB,
    monthlyRub: env.BUDGET_MONTHLY_RUB,
  };
}

export interface PaidRequest {
  provider: Provider;
  operation: string;
  estimatedCostRub: number;
  /** Явное разрешение на конкретный вызов (например, флаг CLI --allow-paid). */
  explicitApproval: boolean;
  videoId?: string;
}

export class BudgetGuard {
  constructor(
    private readonly limits: BudgetLimits,
    private readonly ledger: Ledger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Бросает BudgetError и пишет в журнал запись blocked, если операция недопустима. */
  authorize(req: PaidRequest): void {
    const reason = this.check(req);
    if (reason) {
      this.ledger.record({
        provider: req.provider,
        operation: req.operation,
        status: 'blocked',
        paid: true,
        estimatedCostRub: 0,
        videoId: req.videoId,
        note: reason,
      });
      throw new BudgetError(reason);
    }
  }

  check(req: PaidRequest): string | undefined {
    if (!Number.isFinite(req.estimatedCostRub) || req.estimatedCostRub < 0) {
      return 'стоимость операции не определена (не настроены тарифы)';
    }
    if (!this.limits.paidAllowed) return 'PAID_OPERATIONS_ALLOWED не равен true';
    if (!req.explicitApproval) return 'нет явного разрешения владельца на этот вызов (--allow-paid)';
    if (req.estimatedCostRub > this.limits.perOperationRub) {
      return `оценка ${req.estimatedCostRub.toFixed(4)} ₽ превышает лимит на операцию ${this.limits.perOperationRub} ₽`;
    }
    const now = this.now();
    const today = this.ledger.spentRub({ since: startOfDay(now) });
    if (today + req.estimatedCostRub > this.limits.dailyRub) {
      return `дневной лимит ${this.limits.dailyRub} ₽ будет превышен (потрачено ${today.toFixed(2)} ₽)`;
    }
    const month = this.ledger.spentRub({ since: startOfMonth(now) });
    if (month + req.estimatedCostRub > this.limits.monthlyRub) {
      return `месячный лимит ${this.limits.monthlyRub} ₽ будет превышен (потрачено ${month.toFixed(2)} ₽)`;
    }
    return undefined;
  }
}
