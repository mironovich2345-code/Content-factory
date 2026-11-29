import { describe, expect, it } from 'vitest';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { BudgetError } from '../src/core/errors.js';
import { Ledger } from '../src/core/ledger.js';
import { testEnv } from './helpers.js';

const req = { provider: 'openai' as const, operation: 'x', estimatedCostRub: 1, explicitApproval: true };

describe('контроль расходов', () => {
  it('по умолчанию платные операции запрещены и попытка пишется в журнал', () => {
    const env = testEnv();
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const g = new BudgetGuard(limitsFromEnv(env), ledger);
    expect(() => g.authorize(req)).toThrow(BudgetError);
    expect(ledger.readAll()[0]?.status).toBe('blocked');
  });

  it('нужен явный --allow-paid даже при PAID_OPERATIONS_ALLOWED=true', () => {
    const env = testEnv({ PAID_OPERATIONS_ALLOWED: 'true' });
    const g = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(env.CF_DATA_DIR));
    expect(() => g.authorize({ ...req, explicitApproval: false })).toThrow(/явного разрешения/);
    expect(() => g.authorize(req)).not.toThrow();
  });

  it('неизвестная стоимость (не настроен тариф) блокирует', () => {
    const env = testEnv({ PAID_OPERATIONS_ALLOWED: 'true' });
    const g = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(env.CF_DATA_DIR));
    expect(() => g.authorize({ ...req, estimatedCostRub: Number.NaN })).toThrow(/тарифы/);
  });

  it('лимит на операцию, день и месяц', () => {
    const env = testEnv({ PAID_OPERATIONS_ALLOWED: 'true', BUDGET_PER_OPERATION_RUB: '5', BUDGET_DAILY_RUB: '10', BUDGET_MONTHLY_RUB: '12' });
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const g = new BudgetGuard(limitsFromEnv(env), ledger);
    expect(() => g.authorize({ ...req, estimatedCostRub: 6 })).toThrow(/на операцию/);
    ledger.record({ provider: 'openai', operation: 'x', status: 'ok', paid: true, estimatedCostRub: 9 });
    expect(() => g.authorize({ ...req, estimatedCostRub: 2 })).toThrow(/дневной/);
    ledger.record({ provider: 'openai', operation: 'x', status: 'ok', paid: true, estimatedCostRub: 0.5, ts: new Date(Date.now() - 86_400_000 * 2).toISOString() });
    expect(g.check({ ...req, estimatedCostRub: 0.5 })).toBeUndefined();
  });

  it('сводка журнала считает только успешные платные операции', () => {
    const env = testEnv();
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    ledger.record({ provider: 'openai', operation: 'x', status: 'ok', paid: true, estimatedCostRub: 1.5 });
    ledger.record({ provider: 'openai', operation: 'x', status: 'error', paid: true, estimatedCostRub: 0 });
    ledger.record({ provider: 'yandex-speechkit', operation: 'tts', status: 'cache-hit', paid: true, estimatedCostRub: 0 });
    ledger.record({ provider: 'telegram', operation: 'getMe', status: 'ok', paid: false, estimatedCostRub: 0 });
    const s = ledger.summary();
    expect(s.total).toBeCloseTo(1.5);
    expect(s.operations).toBe(4);
  });
});
