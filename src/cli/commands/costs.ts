import type { Context } from '../context.js';

export function runCosts(ctx: Context): void {
  const s = ctx.ledger.summary();
  console.log(`Журнал: ${ctx.ledger.file}`);
  console.log(`Операций: ${s.operations}, заблокировано: ${s.blocked}`);
  console.log(`Расходы (оценка по тарифам из .env): сегодня ${s.today.toFixed(2)} ₽, месяц ${s.month.toFixed(2)} ₽, всего ${s.total.toFixed(2)} ₽`);
  console.log(`Лимиты: операция ${ctx.env.BUDGET_PER_OPERATION_RUB} ₽ / день ${ctx.env.BUDGET_DAILY_RUB} ₽ / месяц ${ctx.env.BUDGET_MONTHLY_RUB} ₽`);
  for (const [p, v] of Object.entries(s.byProvider)) console.log(`  ${p}: операций ${v.count}, ${v.rub.toFixed(4)} ₽`);
  console.log('Важно: это оценка. Фактические суммы сверяйте с биллингом Yandex Cloud, OpenAI и Tavily.');
}
