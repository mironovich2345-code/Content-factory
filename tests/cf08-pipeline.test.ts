import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { pack, setup, start } from './queueHarness.js';

/**
 * CF-08: комплексная приёмка единого конвейера. Четыре разных сценария импортируются, владелец один раз нажимает «Запустить»,
 * дальше — ни одной команды: озвучка → рендер → GPT-QC → исправление → повторный рендер → повторный QC → выдача.
 * QC-вердикты — управляемые (платных запросов нет); рендер — настоящие MP4 (FFmpeg), озвучка — FakeTts.
 */
const T = EXPERT_PLAN_FIXTURES.slice(0, 4).map((p) => p.title);
const entries = (file: string) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { provider: string; status: string; idempotencyKey?: string; estimatedCostRub: number; operation: string });

describe('CF-08: четыре ролика — один запуск, без вмешательства', () => {
  it('1 — сразу допуск; 2 — визуальный дефект исправляется; 3 — графика не по речи исправляется; 4 — сбой рендера, восстановление; все доставлены', async () => {
    const qcSeen: Record<string, number> = {};
    const s = setup({
      over: { AUTOPILOT_VIDEOS: '4' },
      renderFail: (title, nth) => title === T[3] && nth === 1,
      qc: (_n, c) => {
        qcSeen[c.title] = c.nth;
        if (c.title === T[1] && c.nth === 1) return { verdict: 'rework', score: 80, issues: [{ at: 9, severity: 'major', area: 'visual', problem: 'Надпись перекрывает лицо Геннадия', fix: 'Уменьшить графику и дать крупный план' }] };
        if (c.title === T[2] && c.nth === 1) return { verdict: 'rework', score: 79, issues: [{ at: 14, severity: 'major', area: 'visual', problem: 'Графика не соответствует речи: пункты чек-листа появляются раньше слов', fix: 'Привязать появление пунктов к произносимым словам' }] };
        return { verdict: 'accept', score: 94, issues: [] };
      },
    });
    await s.queue.importRaw(pack(4), 'miniapp');
    await start(s); // единственное действие владельца
    await s.drive(120);

    const run = s.run()!;
    const items = Object.values(run.items);
    expect(items).toHaveLength(4);
    expect(items.map((i) => i.state)).toEqual(['ready', 'ready', 'ready', 'ready']);
    const byTitle = (t: string) => items.find((i) => i.title === t)!;
    expect(byTitle(T[0]!).reworks).toBe(0);
    expect(byTitle(T[1]!).reworks).toBe(1);
    expect(byTitle(T[2]!).reworks).toBe(1);
    expect(byTitle(T[3]!).reworks).toBe(0);

    // повторный QC после исправления: ролики 2 и 3 проверены дважды и допущены; ролик 1 — один раз
    expect(qcSeen[T[0]!]).toBe(1);
    expect(qcSeen[T[1]!]).toBe(2);
    expect(qcSeen[T[2]!]).toBe(2);
    expect(qcSeen[T[3]!]).toBe(1);
    const st = s.store.snapshot();
    for (const i of items) expect(st.projects[i.projectId]!.video!.qc).toMatchObject({ verdict: 'accept' });

    // рендеры: 4 + 2 исправленных + 1 повтор после сбоя; неизменённый рендер не повторялся
    expect(s.calls.renders).toHaveLength(7);
    expect(s.calls.renders.filter((t) => t === T[3])).toHaveLength(2);

    // доставлены все четыре; публикации нет
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(4);

    // оплаченное не оплачивается повторно: ни одной дублирующей оплаты озвучки (одинаковый ключ идемпотентности)
    const paid = entries(s.ledger.file).filter((e) => e.provider === 'speechkit' && e.status === 'ok' && e.estimatedCostRub > 0);
    const keys = paid.map((e) => e.idempotencyKey).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  }, 600_000);

  it('постоянный сбой: два автоповтора, затем конкретная причина; результат сохранён, остальные ролики доставлены', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '3' }, renderFail: (title) => title === T[1] });
    await s.queue.importRaw(pack(3), 'miniapp');
    await start(s);
    await s.drive(120);
    const items = Object.values(s.run()!.items);
    const bad = items.find((i) => i.title === T[1])!;
    expect(bad.state).toBe('failed');
    expect(bad.techRetries).toBe(2);
    expect(bad.note).toMatch(/автоповтор|не удался после 2/);
    expect(items.filter((i) => i.state === 'ready')).toHaveLength(2);
    expect(s.calls.renders.filter((t) => t === T[1]).length).toBe(3); // первая сборка + 2 автоповтора, не больше
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(2);
  }, 600_000);
});
