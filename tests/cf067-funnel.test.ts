import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildUtm, emptyFunnel, funnelReport, parseEvent, recordEvent, signBody, verifySignature, withUtm } from '../src/funnel/funnel.js';
import { handleFunnel } from '../src/funnel/http.js';
import type { FunnelService } from '../src/funnel/service.js';

const NOW = new Date('2026-12-02T10:00:00Z');
const labels = { video: (id: string) => id, rubric: (id: string) => id };
const ev = (o: Record<string, unknown>) => {
  const p = parseEvent({ platform: 'youtube', projectId: 'v1', rubric: 'ai', ...o }, NOW);
  if ('error' in p) throw new Error(p.error);
  return p.event;
};

describe('CF-06.7: воронка без выдуманных метрик', () => {
  it('без подключённых источников нет ни чисел, ни конверсий — только пометка «не подключён»', () => {
    const r = funnelReport(undefined, labels);
    expect(r.totals).toEqual({});
    expect(r.rates).toEqual({});
    expect(r.sources.every((s) => s.status === 'not_connected')).toBe(true);
    expect(r.notes).toHaveLength(3);
  });

  it('события дедуплицируются по источнику/типу/ref; конверсия только при обеих ступенях', () => {
    const f = emptyFunnel();
    expect(recordEvent(f, ev({ type: 'click', ref: 'c1' }), NOW)).toBe('added');
    expect(recordEvent(f, ev({ type: 'click', ref: 'c1' }), NOW)).toBe('duplicate');
    recordEvent(f, ev({ type: 'click', ref: 'c2' }), NOW);
    recordEvent(f, ev({ type: 'lead', ref: 'l1' }), NOW);
    const r = funnelReport(f, labels);
    expect(r.totals).toMatchObject({ clicks: 2, leads: 1 });
    expect(r.totals.payments).toBeUndefined(); // оплата не подключена → не «0 продаж»
    expect(r.rates.clickToLeadPct).toBe(50);
    expect(r.rates.leadToPaymentPct).toBeUndefined();
    expect(r.sources.find((s) => s.id === 'site')).toMatchObject({ received: 2, duplicates: 1 });
  });

  it('оплата требует положительную сумму; неполные события отклоняются', () => {
    expect(parseEvent({ type: 'payment', ref: 'p1', projectId: 'v1', platform: 'youtube' }, NOW)).toHaveProperty('error');
    expect(parseEvent({ type: 'payment', ref: 'p1', projectId: 'v1', platform: 'youtube', amountRub: -5 }, NOW)).toHaveProperty('error');
    expect(parseEvent({ type: 'lead', ref: 'l1', projectId: 'v1', platform: 'tiktok' }, NOW)).toHaveProperty('error');
    expect(parseEvent({ type: 'lead', projectId: 'v1', platform: 'youtube' }, NOW)).toHaveProperty('error');
    const f = emptyFunnel();
    recordEvent(f, ev({ type: 'payment', ref: 'p1', amountRub: 1000.456 }), NOW);
    expect(funnelReport(f, labels).totals).toMatchObject({ payments: 1, revenueRub: 1000.46 });
  });

  it('UTM-метки: источник/формат/рубрика/ролик', () => {
    const u = buildUtm({ projectId: 'Ролик 7', platform: 'instagram', rubric: 'AI & Career' });
    expect(u).toMatchObject({ utm_source: 'instagram', utm_medium: 'reels' });
    expect(withUtm('https://mironovich.pro/', u)).toContain('utm_source=instagram');
  });

  it('подпись HMAC: верная принимается, чужая/пустая — нет', () => {
    const raw = '{"a":1}';
    const sig = signBody('s3cret', raw);
    expect(verifySignature('s3cret', raw, sig)).toBe(true);
    expect(verifySignature('other', raw, sig)).toBe(false);
    expect(verifySignature('s3cret', raw + ' ', sig)).toBe(false);
    expect(verifySignature('s3cret', raw, undefined)).toBe(false);
    expect(verifySignature('', raw, sig)).toBe(false);
  });

  async function call(secret: string | undefined, body: string, sig?: string, method = 'POST') {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method, headers: sig ? { 'x-cf-signature': sig } : {} });
    let status = 0;
    let out = '';
    const res = { writeHead: (s: number) => void (status = s), end: (t: string) => void (out = t) };
    const got: unknown[] = [];
    const service = { ingest: async (b: Record<string, unknown>) => (got.push(b), { ok: true as const, result: 'added' as const }) } as unknown as FunnelService;
    const handled = await handleFunnel({ env: { FUNNEL_WEBHOOK_SECRET: secret } as never, service: () => service }, req as never, res as never, new URL('http://x/funnel/events'));
    return { handled, status, out, got };
  }

  it('эндпоинт: без секрета 404, неверная подпись 401, плохой JSON 400, верный запрос принимается', async () => {
    const body = JSON.stringify({ type: 'lead', ref: 'l1' });
    expect((await call(undefined, body)).status).toBe(404);
    expect((await call('k', body, 'f'.repeat(64))).status).toBe(401);
    expect((await call('k', body)).status).toBe(401);
    const bad = '{oops';
    expect((await call('k', bad, signBody('k', bad))).status).toBe(400);
    const ok = await call('k', body, signBody('k', body));
    expect(ok.status).toBe(200);
    expect(ok.got).toHaveLength(1);
    expect((await call('k', body, signBody('k', body), 'GET')).status).toBe(405);
  });
});
