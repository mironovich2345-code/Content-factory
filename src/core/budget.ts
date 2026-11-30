import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env.js';
import { BudgetError, CfError, HttpError, TimeoutError } from './errors.js';
import { type Ledger, type Provider, type ReservationState, startOfDay, startOfMonth } from './ledger.js';

/**
 * Программный контроль расходов.
 *
 * Уведомление Yandex Cloud на 500 ₽ — не жёсткий лимит, поэтому каждая платная операция:
 *  1. резервирует максимальную оценку стоимости ДО отправки запроса (под межпроцессной блокировкой);
 *  2. после ответа фиксирует фактическую стоимость (settle) или освобождает резерв (release);
 *  3. при неопределённом исходе (таймаут, обрыв) резерв остаётся «потраченным» до сверки владельцем;
 *  4. повтор того же запроса (тот же idempotencyKey) блокируется, пока не разрешён явно;
 *  5. если фактическая стоимость превысила резерв или лимит — срабатывает аварийный стоп.
 */

export interface BudgetLimits {
  paidAllowed: boolean;
  perOperationRub: number;
  dailyRub: number;
  monthlyRub: number;
  /**
   * Журнал хранится на постоянном носителе. На Railway без Volume журнал обнулился бы при деплое,
   * и лимиты перестали бы работать, поэтому платные операции в этом случае запрещены.
   */
  persistentLedger?: boolean;
}

export function limitsFromEnv(env: Env): BudgetLimits {
  return {
    paidAllowed: env.PAID_OPERATIONS_ALLOWED,
    perOperationRub: env.BUDGET_PER_OPERATION_RUB,
    dailyRub: env.BUDGET_DAILY_RUB,
    monthlyRub: env.BUDGET_MONTHLY_RUB,
    persistentLedger: !env.IS_RAILWAY || env.DATA_ON_VOLUME,
  };
}

const NO_VOLUME = 'журнал бюджета не на постоянном томе Railway (подключите Volume и CF_DATA_DIR) — платные операции запрещены';

export interface PaidRequest {
  provider: Provider;
  operation: string;
  /** Максимальная ожидаемая стоимость (верхняя оценка). Резервируется целиком. */
  estimatedCostRub: number;
  /** Явное разрешение владельца на этот вызов (например, флаг CLI --allow-paid). */
  explicitApproval: boolean;
  /** Хеш содержимого запроса: одинаковый материал не оплачивается дважды без явного разрешения. */
  idempotencyKey?: string;
  /** Разрешить повторную оплату того же материала. */
  allowDuplicate?: boolean;
  videoId?: string;
}

/** Допуск превышения фактической стоимости над резервом до срабатывания аварийного стопа. */
export const OVERRUN_TOLERANCE = 1.1;

export class Reservation {
  private done = false;

  constructor(
    readonly id: string,
    readonly request: PaidRequest,
    private readonly guard: BudgetGuard,
  ) {}

  get finished(): boolean {
    return this.done;
  }

  /** Фиксация фактической стоимости. Если она неизвестна (NaN) — фиксируется сумма резерва. */
  settle(actualRub: number, units?: Record<string, number>, note?: string): number {
    this.assertOpen();
    this.done = true;
    return this.guard.settleReservation(this, actualRub, units, note);
  }

  /** Запрос точно не был тарифицирован (ошибка до отправки, отказ API 4xx). */
  release(reason: string): void {
    this.assertOpen();
    this.done = true;
    this.guard.closeReservation(this, 'released', reason);
  }

  /** Исход неизвестен (таймаут, обрыв). Сумма резерва остаётся занятой до сверки. */
  markUncertain(reason: string): void {
    this.assertOpen();
    this.done = true;
    this.guard.closeReservation(this, 'uncertain', reason);
  }

  /** Закрыть резерв по классу ошибки. */
  fail(error: unknown): void {
    const msg = (error as Error)?.message ?? String(error);
    if (classifyFailure(error) === 'released') this.release(msg);
    else this.markUncertain(msg);
  }

  private assertOpen(): void {
    if (this.done) throw new CfError('резерв уже закрыт', 'RESERVATION_CLOSED');
  }
}

export class BudgetGuard {
  constructor(
    private readonly limits: BudgetLimits,
    private readonly ledger: Ledger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Атомарно проверяет лимиты и резервирует сумму. Бросает BudgetError и пишет blocked,
   * если операция недопустима.
   */
  async reserve(req: PaidRequest): Promise<Reservation> {
    return this.ledger.withLock(() => {
      const reason = this.check(req);
      if (reason) {
        this.ledger.record({
          provider: req.provider,
          operation: req.operation,
          status: 'blocked',
          paid: true,
          estimatedCostRub: 0,
          videoId: req.videoId,
          idempotencyKey: req.idempotencyKey,
          note: reason,
        });
        throw new BudgetError(reason);
      }
      const id = randomUUID();
      this.ledger.record({
        provider: req.provider,
        operation: req.operation,
        status: 'reserved',
        paid: true,
        estimatedCostRub: req.estimatedCostRub,
        reservationId: id,
        idempotencyKey: req.idempotencyKey,
        videoId: req.videoId,
      });
      return new Reservation(id, req, this);
    });
  }

  /** Проверка без резервирования. Вызывается под блокировкой из reserve(). */
  check(req: PaidRequest): string | undefined {
    if (!Number.isFinite(req.estimatedCostRub) || req.estimatedCostRub < 0) {
      return 'стоимость операции не определена (не настроены тарифы)';
    }
    if (this.limits.persistentLedger === false) return NO_VOLUME;
    if (!this.limits.paidAllowed) return 'PAID_OPERATIONS_ALLOWED не равен true';
    if (!req.explicitApproval) return 'нет явного разрешения владельца на этот вызов (--allow-paid)';
    const entries = this.ledger.readAll();
    const breaker = this.ledger.breakerState(entries);
    if (breaker.tripped) return `аварийный стоп расходов (${breaker.reason ?? 'причина не указана'}); снятие: npm run cf -- budget:unlock --confirm`;
    if (req.estimatedCostRub > this.limits.perOperationRub) {
      return `оценка ${req.estimatedCostRub.toFixed(4)} ₽ превышает лимит на операцию ${this.limits.perOperationRub} ₽`;
    }
    if (req.idempotencyKey) {
      const same = [...this.ledger.reservations(entries).values()].filter((r) => r.idempotencyKey === req.idempotencyKey);
      if (same.some((r) => r.status === 'reserved')) return 'такой же запрос уже выполняется (повтор заблокирован)';
      if (!req.allowDuplicate && same.some((r) => r.status === 'ok' || r.status === 'resolved' || r.status === 'uncertain')) {
        return 'такой же материал уже был оплачен; повторная генерация требует явного разрешения (allowDuplicate)';
      }
    }
    const now = this.now();
    const today = this.ledger.spentRub({ since: startOfDay(now) }, entries);
    if (today + req.estimatedCostRub > this.limits.dailyRub) {
      return `дневной лимит ${this.limits.dailyRub} ₽ будет превышен (занято ${today.toFixed(2)} ₽)`;
    }
    const month = this.ledger.spentRub({ since: startOfMonth(now) }, entries);
    if (month + req.estimatedCostRub > this.limits.monthlyRub) {
      return `месячный лимит ${this.limits.monthlyRub} ₽ будет превышен (занято ${month.toFixed(2)} ₽)`;
    }
    return undefined;
  }

  /**
   * Предварительная проверка многошаговой операции (например, озвучки длинного сценария
   * несколькими запросами), чтобы не останавливаться на середине. Лимит на операцию
   * применяется к каждому запросу отдельно, здесь — только день/месяц и разрешения.
   */
  precheckTotal(totalRub: number, explicitApproval: boolean): string | undefined {
    if (!Number.isFinite(totalRub) || totalRub < 0) return 'стоимость операции не определена (не настроены тарифы)';
    if (this.limits.persistentLedger === false) return NO_VOLUME;
    if (!this.limits.paidAllowed) return 'PAID_OPERATIONS_ALLOWED не равен true';
    if (!explicitApproval) return 'нет явного разрешения владельца на этот вызов (--allow-paid)';
    const entries = this.ledger.readAll();
    if (this.ledger.breakerState(entries).tripped) return 'аварийный стоп расходов';
    const now = this.now();
    const today = this.ledger.spentRub({ since: startOfDay(now) }, entries);
    if (today + totalRub > this.limits.dailyRub) return `дневной лимит ${this.limits.dailyRub} ₽ будет превышен`;
    const month = this.ledger.spentRub({ since: startOfMonth(now) }, entries);
    if (month + totalRub > this.limits.monthlyRub) return `месячный лимит ${this.limits.monthlyRub} ₽ будет превышен`;
    return undefined;
  }

  /** @internal вызывается из Reservation.settle */
  settleReservation(r: Reservation, actualRub: number, units?: Record<string, number>, note?: string): number {
    const reserved = r.request.estimatedCostRub;
    const actual = Number.isFinite(actualRub) && actualRub >= 0 ? actualRub : reserved;
    this.ledger.record({
      provider: r.request.provider,
      operation: r.request.operation,
      status: 'ok',
      paid: true,
      estimatedCostRub: actual,
      units,
      reservationId: r.id,
      idempotencyKey: r.request.idempotencyKey,
      videoId: r.request.videoId,
      note: Number.isFinite(actualRub) ? note : `фактическая стоимость неизвестна, учтён резерв. ${note ?? ''}`.trim(),
    });

    const reasons: string[] = [];
    if (actual > reserved * OVERRUN_TOLERANCE + 1e-9) {
      reasons.push(`фактическая стоимость ${actual.toFixed(4)} ₽ превысила резерв ${reserved.toFixed(4)} ₽`);
    }
    if (actual > this.limits.perOperationRub) reasons.push(`операция стоила больше лимита ${this.limits.perOperationRub} ₽`);
    const now = this.now();
    if (this.ledger.spentRub({ since: startOfDay(now) }) > this.limits.dailyRub) reasons.push('превышен дневной лимит');
    if (this.ledger.spentRub({ since: startOfMonth(now) }) > this.limits.monthlyRub) reasons.push('превышен месячный лимит');
    if (reasons.length) this.trip(`${r.request.provider}/${r.request.operation}: ${reasons.join('; ')}`);
    return actual;
  }

  /** @internal вызывается из Reservation.release / markUncertain */
  closeReservation(r: Reservation, status: 'released' | 'uncertain', reason: string): void {
    this.ledger.record({
      provider: r.request.provider,
      operation: r.request.operation,
      status,
      paid: true,
      estimatedCostRub: 0,
      reservationId: r.id,
      idempotencyKey: r.request.idempotencyKey,
      videoId: r.request.videoId,
      note: reason,
    });
  }

  /** Аварийный стоп: блокирует все платные операции до ручного снятия владельцем. */
  trip(reason: string): void {
    this.ledger.record({ provider: 'local', operation: 'budget.breaker', status: 'breaker-tripped', paid: false, estimatedCostRub: 0, note: reason });
  }

  reset(note = 'снят владельцем'): void {
    this.ledger.record({ provider: 'local', operation: 'budget.breaker', status: 'breaker-reset', paid: false, estimatedCostRub: 0, note });
  }

  /** Сверка неопределённого резерва с биллингом провайдера. */
  resolve(reservationId: string, actualRub: number, note?: string): ReservationState {
    const r = this.ledger.reservations().get(reservationId);
    if (!r) throw new CfError(`резерв ${reservationId} не найден`, 'RESERVATION_NOT_FOUND');
    if (r.status !== 'uncertain' && r.status !== 'reserved') throw new CfError(`резерв в статусе ${r.status} не требует сверки`, 'RESERVATION_NOT_OPEN');
    if (!Number.isFinite(actualRub) || actualRub < 0) throw new CfError('фактическая сумма должна быть неотрицательным числом', 'BAD_AMOUNT');
    this.ledger.record({
      provider: r.provider,
      operation: r.operation,
      status: 'resolved',
      paid: true,
      estimatedCostRub: actualRub,
      reservationId,
      idempotencyKey: r.idempotencyKey,
      videoId: r.videoId,
      note: note ?? 'сверено владельцем с биллингом',
    });
    return { ...r, status: 'resolved', actualRub };
  }
}

/**
 * Класс ошибки для закрытия резерва:
 *  - released: запрос точно не тарифицирован (ошибка до отправки, отказ API с кодом 4xx);
 *  - uncertain: запрос мог быть выполнен и оплачен (таймаут, обрыв, 5xx, неизвестная ошибка).
 */
export function classifyFailure(error: unknown): 'released' | 'uncertain' {
  if (error instanceof TimeoutError) return 'uncertain';
  if (error instanceof HttpError) {
    if (error.status === undefined) return 'uncertain';
    if (error.status >= 400 && error.status < 500 && error.status !== 408) return 'released';
    return 'uncertain';
  }
  if (error instanceof CfError) {
    if (['PYTHON_SPAWN', 'MISSING_CONFIG', 'TTS_EMPTY', 'TTS_TOO_LONG', 'TTS_INVALID_VOICE'].includes(error.code)) return 'released';
    if (error.code === 'SPEECHKIT_ERROR') {
      return /INVALID_ARGUMENT|UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|MissingConfig/.test(error.message)
        ? 'released'
        : 'uncertain';
    }
  }
  return 'uncertain';
}
