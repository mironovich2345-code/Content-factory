import type { CheckResult, CheckStatus } from '../adapters/types.js';
import { redact } from '../core/redact.js';

const icon: Record<CheckStatus, string> = {
  OK: '[ OK ]',
  WARN: '[WARN]',
  FAIL: '[FAIL]',
  NOT_CONFIGURED: '[ -- ]',
  NOT_VERIFIED: '[ ?? ]',
  PAID_TEST_REQUIRED: '[ $$ ]',
};

export function printResults(title: string, results: CheckResult[]): void {
  console.log(`\n=== ${title} ===`);
  for (const r of results) {
    console.log(redact(`${icon[r.status]} ${r.integration} (${r.mode === 'real' ? 'реальный запрос' : 'без сети'}): ${r.summary}`));
    for (const d of r.details ?? []) console.log(redact(`         · ${d}`));
  }
  const count = (s: CheckStatus) => results.filter((r) => r.status === s).length;
  console.log(
    `\nИтого: OK ${count('OK')}, WARN ${count('WARN')}, FAIL ${count('FAIL')}, не настроено ${count('NOT_CONFIGURED')}, не подтверждено ${count('NOT_VERIFIED')}, требуется платный тест ${count('PAID_TEST_REQUIRED')}`,
  );
  console.log('Легенда: [ -- ] не настроено (нет ключа), [ ?? ] не подтверждено реальным запросом, [ $$ ] требуется платный тест (бесплатной проверки нет).');
}

export function exitCodeFor(results: CheckResult[]): number {
  return results.some((r) => r.status === 'FAIL') ? 1 : 0;
}
