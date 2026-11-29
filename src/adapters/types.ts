/**
 * Результат проверки интеграции.
 *
 * mode:
 *  - "real"    — был выполнен настоящий запрос к внешнему API;
 *  - "offline" — проверка без сети (наличие ключей, формат, файлы).
 * Mock-тесты никогда не возвращают mode=real.
 */
export type CheckStatus = 'OK' | 'WARN' | 'FAIL' | 'NOT_CONFIGURED' | 'NOT_VERIFIED';

export interface CheckResult {
  integration: string;
  status: CheckStatus;
  mode: 'real' | 'offline';
  summary: string;
  details?: string[];
}

export function result(
  integration: string,
  status: CheckStatus,
  mode: 'real' | 'offline',
  summary: string,
  details?: string[],
): CheckResult {
  return { integration, status, mode, summary, details };
}
