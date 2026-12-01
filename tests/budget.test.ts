import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BudgetGuard, classifyFailure, limitsFromEnv } from '../src/core/budget.js';
import { BudgetError, CfError, HttpError, TimeoutError } from '../src/core/errors.js';
import { Ledger, STALE_RESERVATION_MS } from '../src/core/ledger.js';
import { PROJECT_ROOT } from '../src/config/env.js';
import { testEnv } from './helpers.js';

const req = { provider: 'openai' as const, operation: 'x', estimatedCostRub: 1, explicitApproval: true };
const PAID = { PAID_OPERATIONS_ALLOWED: 'true' };

function setup(over: Record<string, string> = PAID) {
  const env = testEnv(over);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  return { env, ledger, guard: new BudgetGuard(limitsFromEnv(env), ledger) };
}

describe('BudgetGuard: базовые запреты', () => {
  it('по умолчанию платные операции запрещены и попытка пишется в журнал', async () => {
    const { ledger, guard } = setup({});
    await expect(guard.reserve(req)).rejects.toBeInstanceOf(BudgetError);
    expect(ledger.readAll()[0]?.status).toBe('blocked');
  });

  it('лимиты по умолчанию: 5 / 20 / 300 ₽', () => {
    const l = limitsFromEnv(testEnv());
    expect(l).toEqual({ paidAllowed: false, perOperationRub: 5, dailyRub: 20, monthlyRub: 300, persistentLedger: true });
  });

  it('нужен явный --allow-paid даже при PAID_OPERATIONS_ALLOWED=true', async () => {
    const { guard } = setup();
    await expect(guard.reserve({ ...req, explicitApproval: false })).rejects.toThrow(/явного разрешения/);
    await expect(guard.reserve(req)).resolves.toBeDefined();
  });

  it('неизвестная стоимость (не настроен тариф) блокирует', async () => {
    const { guard } = setup();
    await expect(guard.reserve({ ...req, estimatedCostRub: Number.NaN })).rejects.toThrow(/тарифы/);
  });

  it('лимит на операцию', async () => {
    const { guard } = setup();
    await expect(guard.reserve({ ...req, estimatedCostRub: 5.01 })).rejects.toThrow(/на операцию/);
  });
});

describe('BudgetGuard: резервирование до отправки', () => {
  it('резерв записан до запроса и учитывается в лимите', async () => {
    const { ledger, guard } = setup({ ...PAID, BUDGET_DAILY_RUB: '3' });
    const r = await guard.reserve({ ...req, estimatedCostRub: 2 });
    expect(ledger.readAll().at(-1)?.status).toBe('reserved');
    expect(ledger.spentRub()).toBeCloseTo(2);
    await expect(guard.reserve({ ...req, estimatedCostRub: 2 })).rejects.toThrow(/дневной/);
    r.settle(0.5);
    expect(ledger.spentRub()).toBeCloseTo(0.5);
    await expect(guard.reserve({ ...req, estimatedCostRub: 2 })).resolves.toBeDefined();
  });

  it('release освобождает резерв, повторное закрытие запрещено', async () => {
    const { ledger, guard } = setup();
    const r = await guard.reserve(req);
    r.release('4xx');
    expect(ledger.spentRub()).toBe(0);
    expect(() => r.settle(1)).toThrow(CfError);
  });
});

describe('BudgetGuard: одновременные запросы', () => {
  it('в одном процессе параллельные резервы не превышают дневной лимит', async () => {
    const { ledger, guard } = setup({ ...PAID, BUDGET_DAILY_RUB: '10' });
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => guard.reserve({ ...req, estimatedCostRub: 3 })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(ledger.spentRub()).toBeLessThanOrEqual(10);
  });

  it('несколько процессов одновременно не превышают лимит (файловая блокировка)', async () => {
    const env = testEnv({ ...PAID, BUDGET_DAILY_RUB: '20' });
    const tsx = path.join(PROJECT_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    const script = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'reserve-worker.ts');
    const runWorker = () =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(tsx, [script, env.CF_DATA_DIR], { env: { ...process.env, CF_DISABLE_DOTENV: '1' } });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.on('error', reject);
        child.on('close', () => resolve(Number(out.trim().split('\n').at(-1))));
      });
    const counts = await Promise.all([runWorker(), runWorker(), runWorker(), runWorker()]);
    const total = counts.reduce((a, b) => a + b, 0);
    // каждый воркер пытается 5 раз по 3 ₽; лимит 20 ₽ → не больше 6 успешных резервов
    expect(total).toBe(6);
    expect(Ledger.inDataDir(env.CF_DATA_DIR).spentRub()).toBeLessThanOrEqual(20);
  }, 60_000);
});

describe('BudgetGuard: неопределённый результат и перезапуск', () => {
  it('после таймаута сумма остаётся занятой и блокирует превышение', async () => {
    const { ledger, guard } = setup({ ...PAID, BUDGET_DAILY_RUB: '5' });
    const r = await guard.reserve({ ...req, estimatedCostRub: 4 });
    r.fail(new TimeoutError('openai', 1000));
    expect(ledger.reservations().get(r.id)?.status).toBe('uncertain');
    expect(ledger.spentRub()).toBeCloseTo(4);
    await expect(guard.reserve({ ...req, estimatedCostRub: 2 })).rejects.toThrow(/дневной/);
    expect(ledger.needsReconciliation().map((x) => x.id)).toContain(r.id);
  });

  it('сверка неопределённого резерва с биллингом', async () => {
    const { ledger, guard } = setup();
    const r = await guard.reserve({ ...req, estimatedCostRub: 4 });
    r.markUncertain('обрыв');
    guard.resolve(r.id, 0.3);
    expect(ledger.spentRub()).toBeCloseTo(0.3);
    expect(ledger.needsReconciliation()).toHaveLength(0);
    expect(() => guard.resolve(r.id, 1)).toThrow(/не требует сверки/);
  });

  it('незавершённый резерв переживает перезапуск приложения', async () => {
    const { env, guard } = setup({ ...PAID, BUDGET_DAILY_RUB: '5' });
    await guard.reserve({ ...req, estimatedCostRub: 4 }); // «падение» процесса до settle
    const ledger2 = Ledger.inDataDir(env.CF_DATA_DIR);
    const guard2 = new BudgetGuard(limitsFromEnv(env), ledger2);
    expect(ledger2.spentRub()).toBeCloseTo(4);
    await expect(guard2.reserve({ ...req, estimatedCostRub: 2 })).rejects.toThrow(/дневной/);
    const later = new Date(Date.now() + STALE_RESERVATION_MS + 1000);
    expect(ledger2.needsReconciliation(later)).toHaveLength(1);
  });

  it('классификация ошибок', () => {
    expect(classifyFailure(new TimeoutError('x', 1))).toBe('uncertain');
    expect(classifyFailure(new HttpError('x', undefined))).toBe('uncertain');
    expect(classifyFailure(new HttpError('x', 500))).toBe('uncertain');
    expect(classifyFailure(new HttpError('x', 401))).toBe('released');
    expect(classifyFailure(new HttpError('x', 429))).toBe('released');
    expect(classifyFailure(new CfError('SpeechKit: StatusCode.UNAUTHENTICATED', 'SPEECHKIT_ERROR'))).toBe('released');
    expect(classifyFailure(new CfError('SpeechKit: StatusCode.DEADLINE_EXCEEDED', 'SPEECHKIT_ERROR'))).toBe('uncertain');
    expect(classifyFailure(new Error('что-то неизвестное'))).toBe('uncertain');
  });
});

describe('BudgetGuard: повторная генерация одинакового материала', () => {
  it('тот же ключ во время выполнения — блок; после оплаты — блок без allowDuplicate', async () => {
    const { guard } = setup();
    const r = await guard.reserve({ ...req, idempotencyKey: 'k1' });
    await expect(guard.reserve({ ...req, idempotencyKey: 'k1' })).rejects.toThrow(/уже выполняется/);
    r.settle(1);
    await expect(guard.reserve({ ...req, idempotencyKey: 'k1' })).rejects.toThrow(/уже был оплачен/);
    await expect(guard.reserve({ ...req, idempotencyKey: 'k1', allowDuplicate: true })).resolves.toBeDefined();
    await expect(guard.reserve({ ...req, idempotencyKey: 'k2' })).resolves.toBeDefined();
  });

  it('после released (запрос не тарифицирован) повтор разрешён', async () => {
    const { guard } = setup();
    const r = await guard.reserve({ ...req, idempotencyKey: 'k1' });
    r.release('401');
    await expect(guard.reserve({ ...req, idempotencyKey: 'k1' })).resolves.toBeDefined();
  });
});

describe('BudgetGuard: превышение фактической стоимостью', () => {
  it('факт больше резерва → аварийный стоп блокирует все платные операции', async () => {
    const { ledger, guard } = setup();
    const r = await guard.reserve({ ...req, estimatedCostRub: 1 });
    expect(r.settle(3)).toBe(3);
    expect(ledger.spentRub()).toBeCloseTo(3);
    expect(ledger.breakerState().tripped).toBe(true);
    await expect(guard.reserve({ ...req, estimatedCostRub: 0.1 })).rejects.toThrow(/аварийный стоп/);
    guard.reset();
    await expect(guard.reserve({ ...req, estimatedCostRub: 0.1 })).resolves.toBeDefined();
  });

  it('факт выше лимита операции → аварийный стоп', async () => {
    const { ledger, guard } = setup();
    const r = await guard.reserve({ ...req, estimatedCostRub: 5 });
    r.settle(5.4);
    expect(ledger.breakerState().reason).toMatch(/лимита/);
  });

  it('факт в пределах допуска не срабатывает; неизвестный факт учитывается суммой резерва', async () => {
    const { ledger, guard } = setup();
    (await guard.reserve({ ...req, estimatedCostRub: 1 })).settle(1.05);
    expect(ledger.breakerState().tripped).toBe(false);
    (await guard.reserve({ ...req, estimatedCostRub: 2 })).settle(Number.NaN);
    expect(ledger.spentRub()).toBeCloseTo(3.05);
  });

  it('предварительная проверка многошаговой операции', () => {
    const { guard } = setup({ ...PAID, BUDGET_DAILY_RUB: '1' });
    expect(guard.precheckTotal(0.75, true)).toBeUndefined();
    expect(guard.precheckTotal(1.25, true)).toMatch(/дневной/);
    expect(guard.precheckTotal(0.5, false)).toMatch(/явного/);
  });
});
