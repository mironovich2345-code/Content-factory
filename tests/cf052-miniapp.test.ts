import { mockQcConfig, passedReview } from './visualQaFixture.js';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { Ledger } from '../src/core/ledger.js';
import { MiniAppService } from '../src/miniapp/service.js';
import { miniAppUrl, verifyInitData } from '../src/miniapp/auth.js';
import { renderPage } from '../src/miniapp/page.js';
import { createApp } from '../src/server/app.js';
import { MockTelegram } from '../src/bot/mockTransport.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

const OWNER = 4242;
const TOKEN = FAKE.telegram;
const NOW = Date.parse('2026-12-02T10:00:00Z');

/** Подпись initData ровно по документации Telegram (независимая от кода реализация). */
function sign(user: object, o: { token?: string; authDate?: number; extra?: Record<string, string> } = {}): string {
  const p: Record<string, string> = { auth_date: String(o.authDate ?? Math.floor(NOW / 1000)), query_id: 'AAH', user: JSON.stringify(user), ...(o.extra ?? {}) };
  const check = Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(o.token ?? TOKEN).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...p, hash }).toString();
}

describe('CF-05.2: проверка подписи Telegram initData', () => {
  it('верная подпись принимается и даёт идентификатор из подписанных данных', () => {
    const r = verifyInitData(sign({ id: OWNER }), TOKEN, NOW);
    expect(r).toMatchObject({ ok: true, userId: OWNER });
  });
  it('поддельная подпись, чужой токен, подмена user.id, пустые и устаревшие данные отклоняются', () => {
    const good = sign({ id: OWNER });
    expect(verifyInitData(good, 'other-token', NOW)).toMatchObject({ ok: false, reason: 'bad_signature' });
    const forged = good.replace(encodeURIComponent(JSON.stringify({ id: OWNER })), encodeURIComponent(JSON.stringify({ id: 1 })));
    expect(forged).not.toBe(good);
    expect(verifyInitData(forged, TOKEN, NOW)).toMatchObject({ ok: false, reason: 'bad_signature' });
    expect(verifyInitData(`${good}&user_id=1`, TOKEN, NOW).ok).toBe(false);
    expect(verifyInitData('', TOKEN, NOW)).toMatchObject({ ok: false, reason: 'missing' });
    expect(verifyInitData('auth_date=1&user=%7B%7D', TOKEN, NOW)).toMatchObject({ ok: false, reason: 'no_hash' });
    expect(verifyInitData(sign({ id: OWNER }, { authDate: Math.floor(NOW / 1000) - 3 * 86400 }), TOKEN, NOW)).toMatchObject({ ok: false, reason: 'expired' });
    expect(verifyInitData(sign({ id: 'x' }), TOKEN, NOW)).toMatchObject({ ok: false, reason: 'bad_user' });
  });
  it('кнопка Mini App готова только при включении, публичном https-адресе и токене бота', () => {
    expect(miniAppUrl(testEnv({ TELEGRAM_BOT_TOKEN: TOKEN }))).toBeUndefined();
    expect(miniAppUrl(testEnv({ TELEGRAM_BOT_TOKEN: TOKEN, PUBLIC_BASE_URL: 'http://x.example' }))).toBeUndefined();
    expect(miniAppUrl(testEnv({ TELEGRAM_BOT_TOKEN: TOKEN, PUBLIC_BASE_URL: 'https://cf.example/' }))).toBe('https://cf.example/app');
    expect(miniAppUrl(testEnv({ TELEGRAM_BOT_TOKEN: TOKEN, PUBLIC_BASE_URL: 'https://cf.example', MINIAPP_ENABLED: 'false' }))).toBeUndefined();
    expect(miniAppUrl(testEnv({ PUBLIC_BASE_URL: 'https://cf.example' }))).toBeUndefined();
  });
  it('страница не содержит секретов и вставляет данные только через textContent', () => {
    const html = renderPage('n0nce');
    expect(html).not.toContain(TOKEN);
    expect(html).not.toMatch(/innerHTML/);
    expect(html).toContain('nonce="n0nce"');
  });
});

describe('CF-05.2: HTTP API Mini App', () => {
  const servers: { close: () => void }[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function boot(over: Record<string, string> = {}, withService = true) {
    const dir = tmpDir();
    const env = testEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, CF_DATA_DIR: dir, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_ID: `${OWNER},777`, TELEGRAM_SEND_ENABLED: 'true', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008', ...over });
    const store = new BotStore(env.CF_DATA_DIR, () => new Date(NOW));
    const ledger = Ledger.inDataDir(dir);
    const kb = new KnowledgeBase(dir, () => new Date(NOW));
    const messenger = new Messenger(env, new MockTelegram());
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
    const autopilot = new AutopilotController({ env, store, messenger, ledger, kb, ownerChatId: OWNER, speechkit, now: () => new Date(NOW) });
    const svc = new MiniAppService({ env, store, ledger, kb, autopilot, now: () => new Date(NOW) });
    const app = createApp(env, { log: () => {}, miniApp: () => (withService ? svc : undefined), now: () => NOW });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    servers.push({ close: () => app.close() });
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const call = (method: string, p: string, init?: string, body?: unknown) =>
      fetch(base + p, { method, headers: { ...(init ? { 'x-telegram-init-data': init } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { env, store, svc, call, base, dir, autopilot };
  }
  const ownerInit = () => sign({ id: OWNER });

  it('без подписи и с поддельной подписью — 401; валидная подпись постороннего — 403; владелец из списка — 200', async () => {
    const t = await boot();
    expect((await t.call('GET', '/app/api/home')).status).toBe(401);
    expect((await t.call('GET', '/app/api/home', 'user=%7B%22id%22%3A4242%7D&hash=' + 'a'.repeat(64))).status).toBe(401);
    expect((await t.call('GET', '/app/api/home', sign({ id: 999 }))).status).toBe(403);
    // подпись другим токеном (злоумышленник знает идентификатор владельца, но не токен бота)
    expect((await t.call('GET', '/app/api/home', sign({ id: OWNER }, { token: 'attacker-token' }))).status).toBe(401);
    for (const route of ['home', 'content', 'analytics', 'settings']) {
      const r = await t.call('GET', `/app/api/${route}`, ownerInit());
      expect(r.status, route).toBe(200);
    }
    expect((await t.call('GET', '/app/api/home', sign({ id: 777 }))).status).toBe(200); // второй разрешённый владелец
  });

  it('страница отдаётся без данных, с CSP и nonce; Mini App выключается флагом; без бота — 503', async () => {
    const t = await boot();
    const r = await t.call('GET', '/app');
    expect(r.status).toBe(200);
    const csp = r.headers.get('content-security-policy')!;
    const nonce = /nonce-([^']+)'/.exec(csp)![1]!;
    expect(await r.text()).toContain(`nonce="${nonce}"`);
    expect(csp).toMatch(/frame-ancestors https:\/\/web\.telegram\.org/);
    const off = await boot({ MINIAPP_ENABLED: 'false' });
    expect((await off.call('GET', '/app')).status).toBe(404);
    const nobot = await boot({}, false);
    expect((await nobot.call('GET', '/app/api/home', ownerInit())).status).toBe(503);
  });

  it('главная: статус, расходы с лимитами 5/20/300, готовые и опубликованные; лимиты не изменяются', async () => {
    const t = await boot();
    const h = (await (await t.call('GET', '/app/api/home', ownerInit())).json()) as { spend: Record<string, number>; totals: Record<string, number>; run?: unknown };
    expect(h.spend).toMatchObject({ todayRub: 0, monthRub: 0, perOperationLimitRub: 5, dailyLimitRub: 20, monthlyLimitRub: 300 });
    expect(h.totals).toEqual({ ready: 0, published: 0 });
    expect(h.run).toBeUndefined();
    const s = (await (await t.call('GET', '/app/api/settings', ownerInit())).json()) as { limits: { editable: boolean }; integrations: { name: string; on: boolean }[]; publishing: { enabled: boolean; approval: string } };
    expect(s.limits.editable).toBe(false);
    expect(s.publishing).toMatchObject({ enabled: false, approval: 'manual' });
    expect(s.integrations.find((i) => i.name.startsWith('Trendsee'))!.on).toBe(false);
    expect(JSON.stringify(s)).not.toContain(TOKEN);
  });

  it('настройки: проверка значений, сохранение в состояние, лимиты бюджета через API не меняются', async () => {
    const t = await boot();
    const bad = await t.call('POST', '/app/api/settings', ownerInit(), { videosPerRun: 50 });
    expect(bad.status).toBe(400);
    expect((await t.call('POST', '/app/api/settings', ownerInit(), { scheduleTime: '25:99' })).status).toBe(400);
    expect((await t.call('POST', '/app/api/settings', ownerInit(), { look: 'nope' })).status).toBe(400);
    const ok = await t.call('POST', '/app/api/settings', ownerInit(), { videosPerRun: 3, scheduleTime: '10:30', look: 'chibi', BUDGET_DAILY_RUB: 999 });
    expect(ok.status).toBe(200);
    const s = (await (await t.call('GET', '/app/api/settings', ownerInit())).json()) as { videosPerRun: number; scheduleTime: string; look: { id: string }; limits: { dailyRub: number } };
    expect(s).toMatchObject({ videosPerRun: 3, scheduleTime: '10:30', look: { id: 'chibi' }, limits: { dailyRub: 20 } });
    expect(t.autopilot.videosPerRun()).toBe(3);
    expect(t.env.BUDGET_DAILY_RUB).toBe(20);
  });

  it('запуск: смета делится на ожидаемую стоимость, резерв на исправления и максимум; резерв из 50 тем создаётся бесплатно; отмена не тратит деньги', async () => {
    const t = await boot({ PAID_OPERATIONS_ALLOWED: 'true', OPENAI_API_KEY: FAKE.openai, TAVILY_API_KEY: FAKE.tavily, YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'fake-folder', YANDEX_TTS_PRICE_RUB_PER_UNIT: '0.25' });
    const r = (await (await t.call('POST', '/app/api/offer', ownerInit())).json()) as { kind: string; expectedRub: number; reworkReserveRub: number; ceilingRub: number; runId: string; token: string; videos: number; lines: { label: string; rub: number }[] };
    expect(r.kind).toBe('ok');
    expect(r.videos).toBe(4);
    expect(r.expectedRub + r.reworkReserveRub).toBeCloseTo(r.ceilingRub, 1);
    expect(r.lines.find((l) => /Пополнение резерва/.test(l.label))!.rub).toBe(0);
    const content = (await (await t.call('GET', '/app/api/content', ownerInit())).json()) as { reserve: { total: number; unused: number } };
    expect(content.reserve).toMatchObject({ total: 50, unused: 50 });
    const no = await t.call('POST', '/app/api/confirm', ownerInit(), { runId: r.runId, token: r.token, op: 'no' });
    expect(no.status).toBe(200);
    expect((await t.call('POST', '/app/api/confirm', ownerInit(), { runId: r.runId, token: r.token, op: 'no' })).status).toBe(409); // повтор безвреден
    expect(t.autopilot.currentRun(t.store.snapshot())!.status).toBe('declined');
    expect((await t.call('POST', '/app/api/confirm', ownerInit(), { runId: r.runId, token: 'wrong', op: 'go' })).status).toBe(409);
  });

  it('CF-06.6: автономность включается один раз с согласием на лимиты, аварийная остановка выключает, расходы и секреты', async () => {
    const t = await boot({ PAID_OPERATIONS_ALLOWED: 'true' });
    const noAck = await t.call('POST', '/app/api/autonomy', ownerInit(), { mode: 'auto_produce', videos: 4, maxRunRub: 20 });
    expect(noAck.status).toBe(400);
    expect(t.autopilot.autonomyEnabled()).toBe(false);
    expect((await t.call('POST', '/app/api/autonomy', ownerInit(), { mode: 'bogus', videos: 4, maxRunRub: 20, ack: true })).status).toBe(400);
    const ok = await t.call('POST', '/app/api/autonomy', ownerInit(), { mode: 'auto_produce', videos: 4, maxRunRub: 20, ack: true });
    expect(ok.status).toBe(200);
    expect(t.autopilot.autonomyEnabled()).toBe(true);
    const home = await (await t.call('GET', '/app/api/home', ownerInit())).text();
    expect(home).toMatch(/09:00/);
    expect(home).not.toContain(TOKEN);
    expect(home).not.toContain(FAKE.openai);
    const stop = await t.call('POST', '/app/api/emergency-stop', ownerInit());
    expect(stop.status).toBe(200);
    expect(t.autopilot.autonomyEnabled()).toBe(false);
    const costs = await t.call('GET', '/app/api/costs', ownerInit());
    expect(costs.status).toBe(200);
    expect(await costs.text()).not.toContain(FAKE.openai);
    // без сервиса публикации политика недоступна и ничего не включает
    expect((await t.call('POST', '/app/api/publish-policy', ownerInit(), { platforms: ['youtube'], ack: true })).status).toBe(400);
    // посторонний не может управлять автономностью
    expect((await t.call('POST', '/app/api/autonomy', sign({ id: 999 }), { mode: 'auto_produce', videos: 4, maxRunRub: 20, ack: true })).status).toBe(403);
  });

  it('видео: только по подписанной ссылке с сроком, поддержка Range; чужие файлы недоступны', async () => {
    const t = await boot();
    const file = path.join(t.dir, 'v.mp4');
    mkdirSync(t.dir, { recursive: true });
    writeFileSync(file, Buffer.from('0123456789'));
    await t.store.tx((s) => {
      s.projects.p1 = { id: 'p1', title: 'Ролик', status: 'rendered', versions: [], currentVersion: 1, feedback: [], history: [], token: 't', createdAt: '', updatedAt: '2026-12-01', video: { ...passedReview('x'), file, sha256: 'x', bytes: 10, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 1, durationSec: 5 }, autopilot: { runId: 'ap1', topicId: 'kt1', slot: 'proven', traits: {} as never, captions: { youtube: { title: 't', caption: 'c', tags: [], cta: '' }, instagram: { title: 't', caption: 'c', tags: [], cta: '' } }, reworks: 0 } } as never;
    });
    const c = (await (await t.call('GET', '/app/api/content', ownerInit())).json()) as { videos: { media: string }[] };
    const media = c.videos[0]!.media;
    expect(media).toMatch(/^\/app\/media\/p1\?exp=\d+&sig=[0-9a-f]{64}$/);
    const full = await fetch(t.base + media);
    expect(full.status).toBe(200);
    expect(await full.text()).toBe('0123456789');
    const part = await fetch(t.base + media, { headers: { range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('234');
    expect((await fetch(t.base + media.replace(/sig=[0-9a-f]/, 'sig=0'))).status).toBe(403);
    expect((await fetch(t.base + '/app/media/p1?exp=1&sig=' + 'a'.repeat(64))).status).toBe(403);
    expect((await fetch(t.base + media.replace('/p1?', '/p2?'))).status).toBe(403);
    await t.store.tx((s) => { delete s.projects.p1!.video!.gate; });
    const blocked = await (await t.call('GET', '/app/api/content', ownerInit())).json();
    expect(blocked.videos[0]).toMatchObject({ approvalStatus: 'pending_qc', blocked: expect.stringMatching(/не завершены/) });
    expect(blocked.videos[0].media).toBeUndefined();
    expect((await fetch(t.base + media)).status).toBe(404);
  });
});
