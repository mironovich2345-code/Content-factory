import type { BotStore } from '../bot/store.js';
import { emptyFunnel, funnelReport, parseEvent, recordEvent, type FunnelReport, type RawEvent } from './funnel.js';

/** Приём событий воронки и отчёт. Хранится в общем состоянии бота (Volume), второго хранилища нет. */
export class FunnelService {
  constructor(
    private readonly store: BotStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async ingest(raw: RawEvent): Promise<{ ok: true; result: 'added' | 'duplicate' } | { error: string }> {
    const p = parseEvent(raw, this.now());
    if ('error' in p) return p;
    const result = await this.store.tx((s) => recordEvent((s.funnel ??= emptyFunnel()), p.event, this.now()));
    return { ok: true, result };
  }

  report(labels: { video: (id: string) => string; rubric: (id: string) => string }): FunnelReport {
    return funnelReport(this.store.snapshot().funnel, labels);
  }
}
