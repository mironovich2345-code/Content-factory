import { estimateSpeechkitRequestRub } from '../../adapters/pricing.js';
import { type CheckResult, result } from '../../adapters/types.js';
import { errorResult } from '../../adapters/diagnostics.js';
import type { Context } from '../context.js';

/**
 * Отдельно запускаемый платный тест SpeechKit. Никогда не запускается автоматически
 * (ни при старте, ни при перезапуске контейнера, ни из /admin/checks).
 * Один запрос, текст ≤ 250 символов → 1 единица тарификации → 0,25 ₽ по расчётному тарифу.
 */

export const PAID_TEST_TEXT = 'Геннадий на связи. Проверка озвучки.';
export const PAID_TEST_MAX_RUB = 0.25;

export async function runSpeechkitPaidTest(ctx: Context, opts: { confirm: boolean }): Promise<CheckResult> {
  const name = 'Yandex SpeechKit (платный тест)';
  const cost = estimateSpeechkitRequestRub(ctx.env, PAID_TEST_TEXT);
  if (cost > PAID_TEST_MAX_RUB + 1e-9) {
    return { ...result(name, 'FAIL', 'offline', `расчётная стоимость ${cost} ₽ выше допустимых ${PAID_TEST_MAX_RUB} ₽ — тест не выполнен`), code: 'CONFIG_INVALID', recommendation: 'Проверьте YANDEX_TTS_PRICE_RUB_PER_UNIT и YANDEX_TTS_UNIT_CHARS.' };
  }
  if (!opts.confirm) {
    return {
      ...result(name, 'PAID_TEST_REQUIRED', 'offline', `тест стоит ${cost.toFixed(2)} ₽ и не выполнен: добавьте --confirm`),
      code: 'PAID_TEST_REQUIRED',
      recommendation: 'Убедитесь, что PAID_OPERATIONS_ALLOWED=true, запустите с --confirm, затем верните PAID_OPERATIONS_ALLOWED=false.',
    };
  }
  try {
    const r = await ctx.speechkit.synthesize({ text: PAID_TEST_TEXT, allowPaid: true, allowDuplicate: true, videoId: 'cf01-paid-test' });
    if (r.cached) {
      return { ...result(name, 'NOT_VERIFIED', 'offline', 'ответ взят из кеша — API не вызывался, оплаты не было'), code: 'UNVERIFIED', recommendation: 'Удалите data/cache/tts на томе для повторной реальной проверки.' };
    }
    return { ...result(name, 'OK', 'real', `синтез выполнен: ${r.chars} симв., ${r.billingUnits} ед., ${r.costRub.toFixed(2)} ₽`, [`файл: ${r.file}`]), code: 'OK', recommendation: 'Верните PAID_OPERATIONS_ALLOWED=false.' };
  } catch (e) {
    const er = errorResult(name, 'speechkit', e);
    if ((e as Error)?.name === 'BudgetError') return { ...er, status: 'FAIL', code: 'BUDGET_BLOCKED', recommendation: 'Платная операция заблокирована политикой бюджета: см. сообщение.' };
    return er;
  }
}
