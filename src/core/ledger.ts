import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { redact } from './redact.js';

/**
 * Журнал операций и расходов (JSONL, append-only).
 * Хранится локально в data/ledger/operations.jsonl и не попадает в Git.
 */

export type Provider = 'yandex-speechkit' | 'openai' | 'tavily' | 'telegram' | 'instagram' | 'youtube' | 'local';

export type OperationStatus = 'ok' | 'error' | 'blocked' | 'cache-hit' | 'dry-run';

export interface LedgerEntry {
  ts: string;
  provider: Provider;
  operation: string;
  status: OperationStatus;
  /** Признак платной операции (даже если по факту стоила 0 из-за кеша). */
  paid: boolean;
  /** Единицы тарификации: символы, токены, кредиты, единицы квоты. */
  units?: Record<string, number>;
  /** Оценка стоимости в рублях (по настроенным тарифам). */
  estimatedCostRub: number;
  /** Связь с роликом (для расчёта себестоимости). */
  videoId?: string;
  requestHash?: string;
  note?: string;
}

export class Ledger {
  constructor(readonly file: string) {}

  static inDataDir(dataDir: string): Ledger {
    return new Ledger(path.join(dataDir, 'ledger', 'operations.jsonl'));
  }

  record(entry: Omit<LedgerEntry, 'ts'> & { ts?: string }): LedgerEntry {
    const full: LedgerEntry = { ts: new Date().toISOString(), ...entry };
    if (full.note) full.note = redact(full.note);
    mkdirSync(path.dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(full) + '\n', 'utf8');
    return full;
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

  /** Сумма оценочных расходов по фактически выполненным платным операциям. */
  spentRub(filter: { since?: Date; provider?: Provider; videoId?: string } = {}): number {
    return this.readAll()
      .filter((e) => e.paid && e.status === 'ok')
      .filter((e) => !filter.since || new Date(e.ts) >= filter.since)
      .filter((e) => !filter.provider || e.provider === filter.provider)
      .filter((e) => !filter.videoId || e.videoId === filter.videoId)
      .reduce((s, e) => s + (e.estimatedCostRub || 0), 0);
  }

  summary(now = new Date()): {
    total: number;
    today: number;
    month: number;
    byProvider: Record<string, { count: number; rub: number }>;
    operations: number;
    blocked: number;
  } {
    const all = this.readAll();
    const byProvider: Record<string, { count: number; rub: number }> = {};
    for (const e of all) {
      const p = (byProvider[e.provider] ??= { count: 0, rub: 0 });
      p.count++;
      if (e.paid && e.status === 'ok') p.rub += e.estimatedCostRub || 0;
    }
    return {
      total: this.spentRub(),
      today: this.spentRub({ since: startOfDay(now) }),
      month: this.spentRub({ since: startOfMonth(now) }),
      byProvider,
      operations: all.length,
      blocked: all.filter((e) => e.status === 'blocked').length,
    };
  }
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
