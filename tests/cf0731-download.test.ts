import { mockQcConfig, passedReview } from './visualQaFixture.js';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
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
import { createApp } from '../src/server/app.js';
import { MockTelegram } from '../src/bot/mockTransport.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

const OWNER = 4242;
const TOKEN = FAKE.telegram;
const NOW = Date.parse('2026-12-02T10:00:00Z');
const sign = (user: object): string => {
  const p: Record<string, string> = { auth_date: String(Math.floor(NOW / 1000)), query_id: 'AAH', user: JSON.stringify(user) };
  const check = Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...p, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
};
const sha = (b: string) => createHash('sha256').update(b).digest('hex');

/** CF-07.3.1: скачивание MP4 в Mini App — авторизация, подпись, срок, хеш файла, границы каталога данных. */
describe('CF-07.3.1: скачивание MP4', () => {
  const servers: { close: () => void }[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function boot() {
    const dir = tmpDir();
    const env = testEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, CF_DATA_DIR: dir, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008' });
    const store = new BotStore(env.CF_DATA_DIR, () => new Date(NOW));
    const ledger = Ledger.inDataDir(dir);
    const kb = new KnowledgeBase(dir, () => new Date(NOW));
    const messenger = new Messenger(env, new MockTelegram());
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
    const autopilot = new AutopilotController({ env, store, messenger, ledger, kb, ownerChatId: OWNER, speechkit, now: () => new Date(NOW) });
    const svc = new MiniAppService({ env, store, ledger, kb, autopilot, now: () => new Date(NOW) });
    const app = createApp(env, { log: () => {}, miniApp: () => svc, now: () => NOW });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    servers.push({ close: () => app.close() });
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const link = (init?: string, id = 'p1') => fetch(`${base}/app/api/video-link?id=${id}`, { headers: init ? { 'x-telegram-init-data': init } : {} });
    const put = async (file: string, content: string, over: { sha256?: string; blocked?: boolean } = {}) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
      await store.tx((s) => {
        s.projects.p1 = { id: 'p1', title: 'Ролик', status: 'rendered', versions: [], currentVersion: 1, feedback: [], history: [], token: 't', createdAt: '', updatedAt: '2026-12-01', video: { ...passedReview('x'), file, sha256: over.sha256 ?? sha(content), bytes: content.length, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 1, durationSec: 5, ...(over.blocked ? { gate: undefined } : {}) } } as never;
      });
    };
    return { dir, svc, base, link, put };
  }

  it('ссылку выдаёт только владелец: без подписи 401, подделка 401, чужой пользователь 403; файл отдаётся вложением', async () => {
    const t = await boot();
    await t.put(path.join(t.dir, 'videos', 'p1.mp4'), 'MP4DATA');
    expect((await t.link()).status).toBe(401);
    expect((await t.link('user=%7B%22id%22%3A4242%7D&hash=' + 'a'.repeat(64))).status).toBe(401);
    expect((await t.link(sign({ id: 999 }))).status).toBe(403);
    const ok = await t.link(sign({ id: OWNER }));
    expect(ok.status).toBe(200);
    const { url, name } = (await ok.json()) as { url: string; name: string };
    expect(name).toBe('p1.mp4');
    const r = await fetch(t.base + url);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toMatch(/attachment; filename="p1\.mp4"/);
    expect(await r.text()).toBe('MP4DATA');
    expect((await t.link(sign({ id: OWNER }), 'p404')).status).toBe(404);
  });

  it('подделанная, просроченная и «просмотровая» подписи отклоняются; идентификатор с «../» не работает', async () => {
    const t = await boot();
    await t.put(path.join(t.dir, 'videos', 'p1.mp4'), 'MP4DATA');
    const { url } = (await (await t.link(sign({ id: OWNER }))).json()) as { url: string };
    expect((await fetch(t.base + url.replace(/sig=[0-9a-f]/, 'sig=0'))).status).toBe(403);
    const past = Math.floor(NOW / 1000) - 10;
    expect((await fetch(`${t.base}/app/media/p1?exp=${past}&sig=${t.svc.mediaSig('p1:dl', past)}&dl=1`)).status).toBe(403);
    const exp = Math.floor(NOW / 1000) + 600;
    // подпись для просмотра не годится для скачивания и наоборот
    expect((await fetch(`${t.base}/app/media/p1?exp=${exp}&sig=${t.svc.mediaSig('p1', exp)}&dl=1`)).status).toBe(403);
    expect((await fetch(`${t.base}/app/media/${encodeURIComponent('../../etc/passwd')}?exp=${exp}&sig=${t.svc.mediaSig('../../etc/passwd:dl', exp)}&dl=1`)).status).toBe(404);
  });

  it('файл обязан совпадать с хешем видео: подмена содержимого → 409; нормальный файл → 200; не прошедшее QC видео тоже доступно владельцу', async () => {
    const t = await boot();
    const file = path.join(t.dir, 'videos', 'p1.mp4');
    await t.put(file, 'ORIGINAL', { sha256: sha('SOMETHING ELSE') });
    const exp = Math.floor(NOW / 1000) + 600;
    const url = `${t.base}/app/media/p1?exp=${exp}&sig=${t.svc.mediaSig('p1:dl', exp)}&dl=1`;
    expect((await fetch(url)).status).toBe(409);
    await t.put(file, 'ORIGINAL', { blocked: true });
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('ORIGINAL');
  });

  it('защита от выхода из каталога данных: путь вне каталога и симлинк наружу → 403', async () => {
    const t = await boot();
    const outside = path.join(tmpDir(), 'secret.mp4');
    await t.put(outside, 'OUTSIDE');
    const exp = Math.floor(NOW / 1000) + 600;
    const url = `${t.base}/app/media/p1?exp=${exp}&sig=${t.svc.mediaSig('p1:dl', exp)}&dl=1`;
    expect((await fetch(url)).status).toBe(403);
    const inside = path.join(t.dir, 'videos', 'link.mp4');
    mkdirSync(path.dirname(inside), { recursive: true });
    symlinkSync(outside, inside);
    await t.put(inside, 'OUTSIDE').catch(() => {});
    expect((await fetch(url)).status).toBe(403);
  });
});
