import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { startHarness } from '../scripts/lib/cf07-harness.js';

let h: Awaited<ReturnType<typeof startHarness>>;
beforeAll(async () => {
  h = await startHarness();
}, 60_000);
afterAll(async () => {
  await h?.close();
});

const call = async (method: string, path: string, body?: unknown, auth = true) => {
  const r = await fetch(`${h.base}/app/api/${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { 'x-telegram-init-data': h.init() } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

describe('CF-07: Mini App — очередь сценариев (API)', () => {
  it('главная показывает очередь, запас дней, произведено, следующий запуск; раздел контента — сценарии, заблокированные, причины', async () => {
    const home = await call('GET', 'home');
    expect(home.status).toBe(200);
    expect(home.json.scripts).toMatchObject({ mode: 'queue', inQueue: 2, blocked: 1, perDay: 4, daysOfContent: 0, produced: 0 });
    const content = await call('GET', 'content');
    const s = content.json.scripts;
    expect(s.items).toHaveLength(4);
    expect(s.counts).toMatchObject({ blocked: 1, removed: 1 }); // заблокированный и снятый с очереди — раздельно
    const blocked = s.items.find((i: any) => i.status === 'blocked' && !i.removed); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(blocked.blockedReason).toMatch(/гарантированного результата/);
  });

  it('импорт через API: принятые, отклонённые и повторы; повторный файл не импортируется; без initData — 401', async () => {
    const pack = { schema: 'cf-script-package-1', scripts: [{ format: 'text', title: 'Короткий', text: 'Мало слов.' }, { ...structuredClone(EXPERT_PLAN_FIXTURES[0]!), id: 'ex-1' }] };
    const r = await call('POST', 'scripts/import', { text: JSON.stringify(pack), fileName: 'p.json' });
    expect(r.status).toBe(200);
    expect(r.json.total).toBe(2);
    expect(r.json.rejected).toHaveLength(1);
    expect(r.json.duplicates).toHaveLength(1); // id ex-1 уже в очереди
    const again = await call('POST', 'scripts/import', { text: JSON.stringify(pack) });
    expect(again.json.fatal).toMatch(/уже импортирован/);
    expect((await call('POST', 'scripts/import', { text: '{}' }, false)).status).toBe(401);
    expect((await call('POST', 'scripts/import', {})).status).toBe(400);
  });

  it('управление: порядок, предпросмотр, переименование, снять/вернуть; запуск выбранных даёт смету только по ним', async () => {
    const c = await call('GET', 'content');
    const ready = c.json.scripts.items.filter((i: any) => i.status === 'ready_to_produce'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ready.length).toBeGreaterThanOrEqual(2);
    const [a, b] = [ready[0].id, ready[1].id];
    expect((await call('POST', 'scripts/action', { id: b, op: 'top' })).status).toBe(200);
    expect((await call('POST', 'scripts/action', { id: a, op: 'title', title: 'Переименован' })).status).toBe(200);
    expect((await call('POST', 'scripts/action', { id: a, op: 'title', title: 'я' })).status).toBe(400);
    const pv = await call('GET', `scripts/preview?id=${a}`);
    expect(pv.json.title).toBe('Переименован');
    expect(pv.json.narration.length).toBeGreaterThanOrEqual(6);
    const offer = await call('POST', 'offer', { count: 1, ids: [b] });
    expect(offer.json.kind).toBe('ok');
    expect(offer.json.videos).toBe(1);
    expect(offer.json.lines.some((l: { label: string }) => /Озвучка ×1/.test(l.label))).toBe(true);
    expect(offer.json.lines.some((l: { label: string }) => /Tavily|Trendsee|Новости|Сценарии ×/.test(l.label))).toBe(false);
    await call('POST', 'confirm', { runId: offer.json.runId, token: offer.json.token, op: 'no' });
    expect((await call('POST', 'scripts/action', { id: a, op: 'remove' })).status).toBe(200);
    expect((await call('POST', 'scripts/action', { id: a, op: 'restore' })).status).toBe(200);
    expect((await call('POST', 'scripts/action', { id: 'нет', op: 'up' })).status).toBe(400);
  });
});
