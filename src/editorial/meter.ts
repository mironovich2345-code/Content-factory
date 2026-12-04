import { classifyFailure } from '../core/budget.js';
import { BudgetError, CfError, OpenAiIncompleteError } from '../core/errors.js';
import type { BotStore } from '../bot/store.js';
import { emptyEditorial, type JobBudget } from './types.js';

/**
 * Потолок согласованной суммы для конкретного задания редакции (CF-03.2.1).
 *
 * - Учёт хранится в предложении бюджета на Volume (editorial.proposals[id].budget): переживает перезапуск,
 *   перенос задания на следующий день и смену даты — сумма не «обнуляется».
 * - Перед КАЖДЫМ платным запросом (включая запрос на исправление сценария) проверяется остаток:
 *   согласовано − потрачено − зарезервировано − неопределённые исходы ≥ оценка запроса. Допусков сверх суммы нет.
 * - Резерв записывается до отправки запроса. Если процесс упадёт посреди запроса, резерв останется занятым:
 *   повторно потратить ту же сумму нельзя, пока владелец не сверит расходы.
 * - Неопределённый исход (тайм-аут, обрыв) считается потраченным.
 * Лимиты 5 / 50 / 300 ₽ по-прежнему проверяет BudgetGuard внутри адаптеров — это второй, независимый контур.
 */

export class BudgetCeilingError extends CfError {
  constructor(msg: string) {
    super(msg, 'BUDGET_CEILING');
  }
}

export function newJobBudget(approvedRub: number): JobBudget {
  return { approvedRub, spentRub: 0, reservedRub: 0, uncertainRub: 0, requests: 0, tavilyCredits: 0, openaiInputTokens: 0, openaiOutputTokens: 0 };
}

export function remainingRub(b: JobBudget): number {
  return b.approvedRub - b.spentRub - b.reservedRub - b.uncertainRub;
}

export interface MeteredResult {
  costRub: number;
  tavilyCredits?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

export class BudgetMeter {
  constructor(
    private readonly store: BotStore,
    readonly proposalId: string,
    private readonly runId?: string,
  ) {}

  budget(): JobBudget {
    const p = this.store.snapshot().editorial?.proposals[this.proposalId];
    if (!p?.budget) throw new CfError('у задания нет согласованного бюджета', 'BUDGET_CEILING');
    return p.budget;
  }

  /**
   * Выполнить платный запрос под потолком задания. estimateRub — верхняя оценка этого запроса.
   * fn возвращает фактическую стоимость; NaN (неизвестно) — засчитывается оценка.
   */
  async run<T extends MeteredResult>(estimateRub: number, fn: () => Promise<T>): Promise<T> {
    if (!Number.isFinite(estimateRub) || estimateRub < 0) throw new BudgetCeilingError('стоимость запроса не определена — запуск заблокирован');
    await this.store.tx((s) => {
      if (this.runId && s.autopilot?.runs[this.runId]?.status !== 'running') {
        throw new BudgetCeilingError('цикл остановлен до отправки запроса');
      }
      const p = (s.editorial ??= emptyEditorial()).proposals[this.proposalId];
      if (!p?.budget) throw new BudgetCeilingError('у задания нет согласованного бюджета');
      const b = p.budget;
      const left = remainingRub(b);
      if (estimateRub > left + 1e-9) {
        throw new BudgetCeilingError(`остаток согласованной суммы ${left.toFixed(2)} ₽ меньше оценки запроса ${estimateRub.toFixed(2)} ₽ (потрачено ${b.spentRub.toFixed(2)}, в резерве ${b.reservedRub.toFixed(2)}, неопределённо ${b.uncertainRub.toFixed(2)} из ${b.approvedRub.toFixed(2)} ₽)`);
      }
      b.reservedRub = round(b.reservedRub + estimateRub);
      b.requests += 1;
    });
    try {
      const r = await fn();
      await this.store.tx((s) => {
        const b = s.editorial!.proposals[this.proposalId]!.budget!;
        b.reservedRub = round(Math.max(0, b.reservedRub - estimateRub));
        b.spentRub = round(b.spentRub + (Number.isFinite(r.costRub) ? r.costRub : estimateRub));
        b.tavilyCredits += r.tavilyCredits ?? 0;
        b.openaiInputTokens += r.inputTokens ?? 0;
        b.openaiOutputTokens += r.outputTokens ?? 0;
      });
      return r;
    } catch (e) {
      await this.store.tx((s) => {
        const b = s.editorial!.proposals[this.proposalId]!.budget!;
        b.reservedRub = round(Math.max(0, b.reservedRub - estimateRub));
        // заблокировано лимитом до отправки или явный отказ 4xx — денег не списано
        if (e instanceof BudgetError || e instanceof BudgetCeilingError) return;
        // оборванный лимитом токенов ответ оплачен
        if (e instanceof OpenAiIncompleteError) {
          b.spentRub = round(b.spentRub + e.costRub);
          b.openaiInputTokens += e.inputTokens ?? 0;
          b.openaiOutputTokens += e.outputTokens ?? 0;
        } else if (e instanceof CfError && e.code === 'OPENAI_INCOMPLETE') b.spentRub = round(b.spentRub + estimateRub);
        else if (classifyFailure(e) === 'uncertain') b.uncertainRub = round(b.uncertainRub + estimateRub);
        b.lastError = (e as Error).message.slice(0, 200);
      });
      throw e;
    }
  }
}
