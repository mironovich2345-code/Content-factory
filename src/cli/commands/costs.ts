import type { Context } from '../context.js';

export function runCosts(ctx: Context): void {
  const s = ctx.ledger.summary();
  console.log(`Журнал: ${ctx.ledger.file}`);
  console.log(`Операций: ${s.operations}, заблокировано: ${s.blocked}, открытых резервов: ${s.openReservations}, неопределённых: ${s.uncertain}`);
  console.log(`Расходы (оценка по тарифам, включая резервы): сегодня ${s.today.toFixed(2)} ₽, месяц ${s.month.toFixed(2)} ₽, всего ${s.total.toFixed(2)} ₽`);
  console.log(`Лимиты: операция ${ctx.env.BUDGET_PER_OPERATION_RUB} ₽ / день ${ctx.env.BUDGET_DAILY_RUB} ₽ / месяц ${ctx.env.BUDGET_MONTHLY_RUB} ₽`);
  for (const [p, v] of Object.entries(s.byProvider)) console.log(`  ${p}: записей ${v.count}, ${v.rub.toFixed(4)} ₽`);
  const b = ctx.ledger.breakerState();
  if (b.tripped) console.log(`\nАВАРИЙНЫЙ СТОП с ${b.at}: ${b.reason}\nСнятие: npm run cf -- budget:unlock --confirm`);
  const open = ctx.ledger.needsReconciliation();
  if (open.length) {
    console.log('\nТребуют сверки с биллингом (сумма резерва пока считается потраченной):');
    for (const r of open) {
      console.log(`  ${r.id}  ${r.provider}/${r.operation}  резерв ${r.reservedRub.toFixed(4)} ₽  ${r.status}  ${r.startedAt}`);
    }
    console.log('Сверка: npm run cf -- costs:resolve <id> --actual <₽>');
  }
  console.log('\nВажно: это оценка. Фактические суммы сверяйте с биллингом Yandex Cloud, OpenAI и Tavily.');
}
