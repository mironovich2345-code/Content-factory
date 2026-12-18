import { parseEnv } from '../../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../../src/core/budget.js';
import { Ledger } from '../../src/core/ledger.js';

// Воркер для теста межпроцессной блокировки: 5 попыток зарезервировать по 3 ₽.
const dataDir = process.argv[2]!;
const env = parseEnv({ CF_DATA_DIR: dataDir, PAID_OPERATIONS_ALLOWED: 'true', BUDGET_DAILY_RUB: '20' });
const guard = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(dataDir));
let ok = 0;
for (let i = 0; i < 5; i++) {
  try {
    await guard.reserve({ provider: 'openai', operation: 'x', estimatedCostRub: 3, explicitApproval: true });
    ok++;
  } catch {
    /* лимит */
  }
}
console.log(ok);
