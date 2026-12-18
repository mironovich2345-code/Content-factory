import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';
import { CfError } from './errors.js';
import { redact } from './redact.js';

/**
 * Журнал операций и расходов (JSONL, append-only).
 * Хранится локально в data/ledger/operations.jsonl и не попадает в Git.
 *
 * Платные операции проходят жизненный цикл резерва:
 *   reserved → ok (фактическая стоимость)
 *            → released  (запрос точно не тарифицирован: ошибка до отправки, 4xx)
 *            → uncertain (таймаут/обрыв после отправки — сумма резерва считается потраченной)
 *   uncertain → resolved (владелец сверил с биллингом и указал фактическую сумму)
 *
 * Состояние восстанавливается из журнала при каждом чтении, поэтому переживает перезапуск.
 */

export type Provider = 'yandex-speechkit' | 'openai' | 'tavily' | 'telegram' | 'instagram' | 'youtube' | 'local';

export type OperationStatus =
  | 'ok'
  | 'error'
  | 'blocked'
  | 'cache-hit'
  | 'dry-run'
  | 'reserved'
  | 'released'
  | 'uncertain'
  | 'resolved'
  | 'breaker-tripped'
  | 'breaker-reset';

export interface LedgerEntry {
  ts: string;
  provider: Provider;
  operation: string;
  status: OperationStatus;
  /** Признак платной операции (даже если по факту стоила 0 из-за кеша). */
  paid: boolean;
  /** Единицы тарификации: символы, блоки, токены, кредиты, единицы квоты. */
  units?: Record<string, number>;
  /** Стоимость в рублях: для ok/resolved — фактическая (по тарифам), для reserved — сумма резерва. */
  estimatedCostRub: number;
  /** Связь записей одного платного запроса. */
  reservationId?: string;
  /** Ключ идемпотентности (хеш содержимого запроса) — защита от повторной оплаты. */
  idempotencyKey?: string;
  /** Связь с роликом (для расчёта себестоимости). */
  videoId?: string;
  requestHash?: string;
  note?: string;
}

export type ReservationStatus = 'reserved' | 'ok' | 'released' | 'uncertain' | 'resolved';

export interface ReservationState {
  id: string;
  provider: Provider;
  operation: string;
  status: ReservationStatus;
  startedAt: string;
  updatedAt: string;
  reservedRub: number;
  actualRub?: number;
  idempotencyKey?: string;
  videoId?: string;
  note?: string;
}

/** Резерв без завершения дольше этого срока считается «зависшим» (требует сверки). */
export const STALE_RESERVATION_MS = 15 * 60_000;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Ledger {
  constructor(readonly file: string) {}

  static inDataDir(dataDir: string): Ledger {
    return new Ledger(path.join(dataDir, 'ledger', 'operations.jsonl'));
  }

  get lockFile(): string {
    return `${this.file}.lock`;
  }

  record(entry: Omit<LedgerEntry, 'ts'> & { ts?: string }): LedgerEntry {
    const full: LedgerEntry = { ts: new Date().toISOString(), ...entry };
    if (full.note) full.note = redact(full.note);
    mkdirSync(path.dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(full) + '\n', 'utf8');
    return full;
  }

  /**
   * Межпроцессная блокировка журнала (файл .lock, создаётся атомарно с флагом wx).
   * Нужна, чтобы два параллельных запуска не зарезервировали один и тот же остаток бюджета.
   */
  async withLock<T>(fn: () => T | Promise<T>): Promise<T> {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const deadline = Date.now() + LOCK_WAIT_MS;
    let fd: number | undefined;
    while (fd === undefined) {
      try {
        fd = openSync(this.lockFile, 'wx');
        writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        try {
          if (Date.now() - statSync(this.lockFile).mtimeMs > LOCK_STALE_MS) rmSync(this.lockFile, { force: true });
        } catch {
          /* файл уже удалён другим процессом */
        }
        if (Date.now() > deadline) throw new CfError('журнал расходов занят другим процессом', 'LEDGER_LOCKED');
        await sleep(15 + Math.random() * 35);
      }
    }
    try {
      return await fn();
    } finally {
      closeSync(fd);
      rmSync(this.lockFile, { force: true });
    }
  }

  readAll(): LedgerEntry[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as LedgerEntry];
        } catch {
          return [];
        }
      });
  }

  /** Текущее состояние всех резервов (последняя запись по reservationId). */
  reservations(entries: LedgerEntry[] = this.readAll()): Map<string, ReservationState> {
    const map = new Map<string, ReservationState>();
    for (const e of entries) {
      if (!e.reservationId) continue;
      const prev = map.get(e.reservationId);
      if (e.status === 'reserved') {
        map.set(e.reservationId, {
          id: e.reservationId,
          provider: e.provider,
          operation: e.operation,
          status: 'reserved',
          startedAt: e.ts,
          updatedAt: e.ts,
          reservedRub: e.estimatedCostRub,
          idempotencyKey: e.idempotencyKey,
          videoId: e.videoId,
        });
      } else if (prev && (e.status === 'ok' || e.status === 'released' || e.status === 'uncertain' || e.status === 'resolved')) {
        prev.status = e.status;
        prev.updatedAt = e.ts;
        if (e.status === 'ok' || e.status === 'resolved') prev.actualRub = e.estimatedCostRub;
        if (e.note) prev.note = e.note;
      }
    }
    return map;
  }

  /** Сумма, которую следует считать потраченной/занятой по резерву. */
  static committedRub(r: ReservationState): number {
    switch (r.status) {
      case 'ok':
      case 'resolved':
        return r.actualRub ?? 0;
      case 'reserved':
      case 'uncertain':
        return Math.max(r.reservedRub, 0);
      default:
        return 0;
    }
  }

  /**
   * Сумма расходов: фактические + открытые резервы + неопределённые (консервативно).
   * Резерв относится к дню, когда он был создан.
   */
  spentRub(filter: { since?: Date; provider?: Provider; videoId?: string } = {}, entries = this.readAll()): number {
    const pass = (ts: string, provider: Provider, videoId?: string) =>
      (!filter.since || new Date(ts) >= filter.since) &&
      (!filter.provider || provider === filter.provider) &&
      (!filter.videoId || videoId === filter.videoId);

    let sum = 0;
    for (const r of this.reservations(entries).values()) {
      if (pass(r.startedAt, r.provider, r.videoId)) sum += Ledger.committedRub(r);
    }
    // Записи старого формата (без резерва).
    for (const e of entries) {
      if (!e.reservationId && e.paid && e.status === 'ok' && pass(e.ts, e.provider, e.videoId)) sum += e.estimatedCostRub || 0;
    }
    return sum;
  }

  /** Резервы, требующие внимания: неопределённые и зависшие. */
  needsReconciliation(now = new Date()): ReservationState[] {
    return [...this.reservations().values()].filter(
      (r) => r.status === 'uncertain' || (r.status === 'reserved' && now.getTime() - new Date(r.startedAt).getTime() > STALE_RESERVATION_MS),
    );
  }

  /** Активен ли аварийный стоп платных операций. */
  breakerState(entries = this.readAll()): { tripped: boolean; reason?: string; at?: string } {
    let state: { tripped: boolean; reason?: string; at?: string } = { tripped: false };
    for (const e of entries) {
      if (e.status === 'breaker-tripped') state = { tripped: true, reason: e.note, at: e.ts };
      if (e.status === 'breaker-reset') state = { tripped: false };
    }
    return state;
  }

  summary(now = new Date()): {
    total: number;
    today: number;
    month: number;
    byProvider: Record<string, { count: number; rub: number }>;
    operations: number;
    blocked: number;
    openReservations: number;
    uncertain: number;
  } {
    const all = this.readAll();
    const byProvider: Record<string, { count: number; rub: number }> = {};
    for (const e of all) {
      if (e.status === 'reserved' || e.status.startsWith('breaker')) continue;
      (byProvider[e.provider] ??= { count: 0, rub: 0 }).count++;
    }
    for (const r of this.reservations(all).values()) {
      (byProvider[r.provider] ??= { count: 0, rub: 0 }).rub += Ledger.committedRub(r);
    }
    for (const e of all) {
      if (!e.reservationId && e.paid && e.status === 'ok') (byProvider[e.provider] ??= { count: 0, rub: 0 }).rub += e.estimatedCostRub || 0;
    }
    const res = [...this.reservations(all).values()];
    return {
      total: this.spentRub({}, all),
      today: this.spentRub({ since: startOfDay(now) }, all),
      month: this.spentRub({ since: startOfMonth(now) }, all),
      byProvider,
      operations: all.length,
      blocked: all.filter((e) => e.status === 'blocked').length,
      openReservations: res.filter((r) => r.status === 'reserved').length,
      uncertain: res.filter((r) => r.status === 'uncertain').length,
    };
  }
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
