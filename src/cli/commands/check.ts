import type { CheckResult } from '../../adapters/types.js';
import type { Context } from '../context.js';

/**
 * check: РЕАЛЬНЫЕ запросы к внешним API, только чтение и только бесплатные эндпоинты.
 * Единственное исключение — speechkit --paid-test (платный синтез одной короткой фразы,
 * проходит BudgetGuard и требует PAID_OPERATIONS_ALLOWED=true).
 */

export const INTEGRATIONS = ['telegram', 'instagram', 'youtube', 'openai', 'tavily', 'speechkit'] as const;
export type IntegrationName = (typeof INTEGRATIONS)[number];

export async function runCheck(ctx: Context, which: IntegrationName[], opts: { paidTest?: boolean }): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const name of which) {
    switch (name) {
      case 'telegram':
        out.push(await ctx.telegram.check());
        break;
      case 'instagram':
        out.push(await ctx.instagram.check());
        break;
      case 'youtube':
        out.push(await ctx.youtube.check());
        break;
      case 'openai':
        out.push(await ctx.openai.check());
        break;
      case 'tavily':
        out.push(await ctx.tavily.check());
        break;
      case 'speechkit':
        out.push(await ctx.speechkit.check({ paidTest: opts.paidTest }));
        break;
    }
  }
  return out;
}
