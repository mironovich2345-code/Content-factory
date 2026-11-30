import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { result } from '../src/adapters/types.js';
import { loadToken } from '../src/adapters/youtube/tokenStore.js';
import { type Env, parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { open, seal } from '../src/core/secretBox.js';
import { createApp, gracefulShutdown, tokenMatches } from '../src/server/app.js';
import { createAuthLink, handleCallback, OAuthStateStore, redirectUri, STATE_TTL_MS, type WebAuthDeps } from '../src/server/youtubeWebAuth.js';
import { tmpDir } from './helpers.js';

const ADMIN = 'a'.repeat(40); // фиктивный токен владельца
const KEY = Buffer.alloc(32, 7).toString('base64'); // фиктивный ключ шифрования
const TARGET = 'UCg2ZExnaILzh-tX7nOXObKw';

function railwayEnv(over: Record<string, string> = {}): Env {
  const vol = tmpDir();
  return parseEnv({
    RAILWAY_ENVIRONMENT_NAME: 'production',
    RAILWAY_SERVICE_NAME: 'content-factory',
    RAILWAY_VOLUME_MOUNT_PATH: vol,
    RAILWAY_PUBLIC_DOMAIN: 'cf-test.up.railway.app',
    ADMIN_TOKEN: ADMIN,
    TOKEN_ENCRYPTION_KEY: KEY,
    YOUTUBE_OAUTH_CLIENT_ID: 'web-client.apps.googleusercontent.com',
    YOUTUBE_OAUTH_CLIENT_SECRET: 'fake-web-secret',
    ...over,
  });
}

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(env: Env, opts: Parameters<typeof createApp>[1] = {}) {
  const server = createApp(env, { log: () => undefined, ...opts });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base };
}

const https = { 'x-forwarded-proto': 'https' };

describe('конфигурация Railway', () => {
  it('каталог данных по умолчанию — Volume, токен YouTube — на томе', () => {
    const env = railwayEnv();
    expect(env.IS_RAILWAY).toBe(true);
    expect(env.CF_DATA_DIR).toBe(env.RAILWAY_VOLUME_MOUNT_PATH);
    expect(env.DATA_ON_VOLUME).toBe(true);
    expect(env.YOUTUBE_TOKEN_FILE.startsWith(env.RAILWAY_VOLUME_MOUNT_PATH!)).toBe(true);
  });

  it('PORT читается из окружения, по умолчанию 8080', () => {
    expect(parseEnv({}).PORT).toBe(8080);
    expect(parseEnv({ PORT: '3000' }).PORT).toBe(3000);
  });

  it('Railway без Volume: платные операции заблокированы, журнал не сохранился бы', async () => {
    const env = parseEnv({ RAILWAY_ENVIRONMENT_NAME: 'production', CF_DATA_DIR: tmpDir(), PAID_OPERATIONS_ALLOWED: 'true' });
    expect(env.DATA_ON_VOLUME).toBe(false);
    const guard = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(env.CF_DATA_DIR));
    await expect(guard.reserve({ provider: 'openai', operation: 'x', estimatedCostRub: 0.1, explicitApproval: true })).rejects.toThrow(/Volume/);
  });

  it('журнал бюджета на томе переживает «передеплой» (новый экземпляр процесса)', async () => {
    const env = railwayEnv({ PAID_OPERATIONS_ALLOWED: 'true', BUDGET_DAILY_RUB: '1' });
    const g1 = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(env.CF_DATA_DIR));
    (await g1.reserve({ provider: 'yandex-speechkit', operation: 't', estimatedCostRub: 0.75, explicitApproval: true })).settle(0.75);
    const g2 = new BudgetGuard(limitsFromEnv(env), Ledger.inDataDir(env.CF_DATA_DIR));
    await expect(g2.reserve({ provider: 'yandex-speechkit', operation: 't', estimatedCostRub: 0.5, explicitApproval: true })).rejects.toThrow(/дневной/);
  });

  it('на Railway Desktop-файл не используется: нужен Web-клиент', async () => {
    const { resolveOAuthClient } = await import('../src/adapters/youtube/oauthClient.js');
    const env = railwayEnv({ YOUTUBE_OAUTH_CLIENT_ID: '', YOUTUBE_OAUTH_CLIENT_SECRET: '' });
    expect(() => resolveOAuthClient(env, (p) => p)).toThrow(/YOUTUBE_OAUTH_CLIENT_ID/);
  });
});

describe('HTTP: healthcheck и защита', () => {
  it('/healthz без секретов и внешних вызовов', async () => {
    const { base } = await start(railwayEnv());
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(JSON.parse(body)).toMatchObject({ status: 'ok', stage: 'CF-01' });
    expect(body).not.toContain(ADMIN);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('публичной панели нет: неизвестные пути — 404', async () => {
    const { base } = await start(railwayEnv());
    expect((await fetch(`${base}/admin`)).status).toBe(404);
    expect((await fetch(`${base}/dashboard`)).status).toBe(404);
  });

  it('админ-эндпоинты выключены без ADMIN_TOKEN или с коротким токеном', async () => {
    for (const t of ['', 'short-token']) {
      const { base } = await start(railwayEnv({ ADMIN_TOKEN: t }));
      expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: { ...https, authorization: `Bearer ${t}` } })).status).toBe(503);
    }
  });

  it('без токена или с неверным — 401; по HTTP на Railway — 403', async () => {
    let called = 0;
    const { base } = await start(railwayEnv(), { runChecks: async () => (called++, []) });
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: https })).status).toBe(401);
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: { ...https, authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}` } })).status).toBe(403);
    expect(called).toBe(0);
  });

  it('после 10 неудачных попыток — 429 даже с верным токеном', async () => {
    const { base } = await start(railwayEnv(), { runChecks: async () => [] });
    for (let i = 0; i < 10; i++) await fetch(`${base}/admin/checks`, { method: 'POST', headers: { ...https, authorization: 'Bearer nope' } });
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: { ...https, authorization: `Bearer ${ADMIN}` } })).status).toBe(429);
  });

  it('владелец запускает только бесплатные проверки; ответ без секретов', async () => {
    let only: readonly string[] = [];
    const { base } = await start(railwayEnv({ TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x' }), { // cf-allow-fake-secret
      runChecks: async (o) => {
        only = o;
        return [result('Telegram', 'FAIL', 'real', 'ошибка с токеном 1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x')]; // cf-allow-fake-secret
      },
    });
    const r = await fetch(`${base}/admin/checks`, {
      method: 'POST',
      headers: { ...https, authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ only: ['telegram', 'ffmpeg'] }),
    });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(only).toEqual(['telegram', 'ffmpeg']);
    expect(JSON.parse(text).paidRequests).toBe(0);
    expect(text).not.toContain('AAFakeFake');
  });

  it('неизвестная проверка и слишком большое тело отклоняются', async () => {
    const { base } = await start(railwayEnv(), { runChecks: async () => [] });
    const h = { ...https, authorization: `Bearer ${ADMIN}` };
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: h, body: JSON.stringify({ only: ['speechkit-paid'] }) })).status).toBe(400);
    expect((await fetch(`${base}/admin/checks`, { method: 'POST', headers: h, body: 'x'.repeat(20_000) })).status).toBe(413);
  });

  it('сравнение токена за постоянное время', () => {
    expect(tokenMatches(ADMIN, ADMIN)).toBe(true);
    expect(tokenMatches(ADMIN, ADMIN + 'x')).toBe(false);
  });

  it('корректная остановка дожидается текущего запроса', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { server, base } = await start(railwayEnv(), { runChecks: async () => (await gate, []) });
    const inflight = fetch(`${base}/admin/checks`, { method: 'POST', headers: { ...https, authorization: `Bearer ${ADMIN}` } });
    await new Promise((r) => setTimeout(r, 50));
    const stopping = gracefulShutdown(server, { timeoutMs: 5000, log: () => undefined });
    release();
    expect((await inflight).status).toBe(200);
    await stopping;
    expect(server.listening).toBe(false);
  });
});

describe('YouTube OAuth (Web application)', () => {
  const okDeps = (channelId = TARGET, refresh: string | null = 'fake-refresh-token-web-0000'): WebAuthDeps & { calls: number } => {
    const d = {
      calls: 0,
      async exchange() {
        d.calls++;
        return { refresh_token: refresh, access_token: 'fake-access-token-web-0000', scope: 'youtube.readonly' };
      },
      async listChannels() {
        return [{ id: channelId, title: 'Gena' }];
      },
    };
    return d;
  };

  it('точный Redirect URI по домену Railway; только HTTPS', () => {
    expect(redirectUri(railwayEnv())).toBe('https://cf-test.up.railway.app/oauth/youtube/callback');
    expect(redirectUri(railwayEnv({ PUBLIC_BASE_URL: 'https://cf.example.com/' }))).toBe('https://cf.example.com/oauth/youtube/callback');
    expect(() => redirectUri(railwayEnv({ PUBLIC_BASE_URL: 'http://cf.example.com' }))).toThrow(/HTTPS/);
    expect(() => redirectUri(railwayEnv({ RAILWAY_PUBLIC_DOMAIN: '' }))).toThrow(/домен/);
  });

  it('ссылка содержит PKCE S256, offline, одноразовый state; на диске хранится только хеш', () => {
    const env = railwayEnv();
    const store = OAuthStateStore.forEnv(env);
    const link = createAuthLink(env, store);
    const u = new URL(link.url);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('redirect_uri')).toBe('https://cf-test.up.railway.app/oauth/youtube/callback');
    const state = u.searchParams.get('state')!;
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(readFileSync(store.file, 'utf8')).not.toContain(state);
  });

  it('без TOKEN_ENCRYPTION_KEY ссылка не выдаётся', () => {
    expect(() => createAuthLink(railwayEnv({ TOKEN_ENCRYPTION_KEY: '' }))).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('успех: канал совпал → refresh token сохранён ЗАШИФРОВАННЫМ, в ответе токена нет', async () => {
    const env = railwayEnv();
    const store = OAuthStateStore.forEnv(env);
    const state = new URL(createAuthLink(env, store).url).searchParams.get('state')!;
    const out = await handleCallback(env, new URLSearchParams({ code: 'c', state }), okDeps(), store);
    expect(out.status).toBe(200);
    expect(JSON.stringify(out)).not.toContain('fake-refresh-token-web');
    const raw = readFileSync(env.YOUTUBE_TOKEN_FILE, 'utf8');
    expect(raw).not.toContain('fake-refresh-token-web');
    expect(raw).toContain('aes-256-gcm');
    const tok = loadToken(env.YOUTUBE_TOKEN_FILE, { encryptionKey: KEY, requireEncryption: true });
    expect(tok).toMatchObject({ channelId: TARGET, oauthMode: 'web' });
  });

  it('state одноразовый: повторный callback отклоняется без обмена кода', async () => {
    const env = railwayEnv();
    const store = OAuthStateStore.forEnv(env);
    const state = new URL(createAuthLink(env, store).url).searchParams.get('state')!;
    const deps = okDeps();
    expect((await handleCallback(env, new URLSearchParams({ code: 'c', state }), deps, store)).status).toBe(200);
    expect((await handleCallback(env, new URLSearchParams({ code: 'c', state }), deps, store)).logCode).toBe('OAUTH_BAD_STATE');
    expect(deps.calls).toBe(1);
  });

  it('поддельный и просроченный state отклоняются', async () => {
    const env = railwayEnv();
    let now = Date.now();
    const store = new OAuthStateStore(path.join(env.CF_DATA_DIR, 'oauth', 'p.json'), () => now);
    const { state } = store.create();
    const deps = okDeps();
    expect((await handleCallback(env, new URLSearchParams({ code: 'c', state: 'forged' }), deps, store)).status).toBe(400);
    now += STATE_TTL_MS + 1;
    expect((await handleCallback(env, new URLSearchParams({ code: 'c', state }), deps, store)).logCode).toBe('OAUTH_BAD_STATE');
    expect(deps.calls).toBe(0);
  });

  it('чужой канал → 403, токен НЕ сохранён', async () => {
    const env = railwayEnv();
    const store = OAuthStateStore.forEnv(env);
    const state = new URL(createAuthLink(env, store).url).searchParams.get('state')!;
    const out = await handleCallback(env, new URLSearchParams({ code: 'c', state }), okDeps('UCxxxxxxxxxxxxxxxxxxxxxx'), store);
    expect(out.status).toBe(403);
    expect(loadToken(env.YOUTUBE_TOKEN_FILE, { encryptionKey: KEY })).toBeUndefined();
  });

  it('нет refresh token / отказ пользователя', async () => {
    const env = railwayEnv();
    const store = OAuthStateStore.forEnv(env);
    let state = new URL(createAuthLink(env, store).url).searchParams.get('state')!;
    expect((await handleCallback(env, new URLSearchParams({ code: 'c', state }), okDeps(TARGET, null), store)).logCode).toBe('OAUTH_NO_REFRESH');
    state = new URL(createAuthLink(env, store).url).searchParams.get('state')!;
    expect((await handleCallback(env, new URLSearchParams({ error: 'access_denied', state }), okDeps(), store)).status).toBe(400);
    expect(store.pendingCount()).toBe(0);
  });

  it('HTTP-маршрут callback: только HTTPS, страница без токенов', async () => {
    const env = railwayEnv();
    const { base } = await start(env, { oauthDeps: okDeps() });
    expect((await fetch(`${base}/oauth/youtube/callback?code=c&state=s`)).status).toBe(403);
    const state = new URL(createAuthLink(env).url).searchParams.get('state')!;
    const r = await fetch(`${base}/oauth/youtube/callback?code=c&state=${state}`, { headers: https });
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('Канал подтверждён');
    expect(html).not.toContain('fake-refresh-token-web');
    expect(html).not.toContain('fake-access-token-web');
  });

  it('ссылка через POST /admin/youtube/auth-link только для владельца', async () => {
    const { base } = await start(railwayEnv());
    expect((await fetch(`${base}/admin/youtube/auth-link`, { method: 'POST', headers: https })).status).toBe(401);
    const r = await fetch(`${base}/admin/youtube/auth-link`, { method: 'POST', headers: { ...https, authorization: `Bearer ${ADMIN}` } });
    expect(r.status).toBe(200);
    expect((await r.json()).url).toContain('accounts.google.com');
  });
});

describe('шифрование токена на томе', () => {
  it('seal/open; неверный ключ и незашифрованный файл на сервере отклоняются', async () => {
    const box = seal('secret-value', KEY);
    expect(JSON.stringify(box)).not.toContain('secret-value');
    expect(open(box, KEY)).toBe('secret-value');
    expect(() => open(box, Buffer.alloc(32, 1).toString('base64'))).toThrow(/расшифровать/);
    expect(() => seal('x', 'short')).toThrow(/32 байта/);
    const dir = tmpDir();
    const f = path.join(dir, 't.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(f, JSON.stringify({ refresh_token: 'plain-token-0000', scope: '', channelId: TARGET, obtainedAt: new Date().toISOString(), testingMode: true }));
    expect(() => loadToken(f, { encryptionKey: KEY, requireEncryption: true })).toThrow(/не зашифрован/);
  });
});

describe('OAuth prompt', () => {
  it('серверная ссылка содержит prompt=select_account consent', () => {
    const env = railwayEnv();
    const u = new URL(createAuthLink(env).url);
    expect(u.searchParams.get('prompt')).toBe('select_account consent');
  });

  it('создание ссылки не трогает действующий refresh token', async () => {
    const env = railwayEnv();
    const { saveToken } = await import('../src/adapters/youtube/tokenStore.js');
    saveToken(env.YOUTUBE_TOKEN_FILE, { refresh_token: 'existing-refresh-0000', scope: '', channelId: TARGET, obtainedAt: new Date().toISOString(), testingMode: true, oauthMode: 'web' }, { encryptionKey: KEY, requireEncryption: true });
    const before = readFileSync(env.YOUTUBE_TOKEN_FILE, 'utf8');
    createAuthLink(env);
    // неудачный callback (поддельный state) тоже не должен трогать токен
    await handleCallback(env, new URLSearchParams({ code: 'c', state: 'forged' }));
    expect(readFileSync(env.YOUTUBE_TOKEN_FILE, 'utf8')).toBe(before);
  });
});

describe('Character Gallery (защищённый предпросмотр)', () => {
  async function setupGallery(over: Record<string, string> = {}) {
    const env = railwayEnv(over);
    const { galleryDir, galleryLink } = await import('../src/server/gallery.js');
    const dir = galleryDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>g</title>');
    writeFileSync(path.join(dir, 'a.png'), Buffer.from('PNGDATA'));
    writeFileSync(path.join(dir, 'v.mp4'), Buffer.alloc(1000, 7));
    writeFileSync(path.join(dir, 'secret.txt'), 'nope');
    const { base } = await start(env);
    return { env, base, link: () => new URL(galleryLink(env, base).url) };
  }

  it('без сессии — 401; по одноразовой ссылке — cookie и доступ; повтор ссылки — 401', async () => {
    const { base, link } = await setupGallery();
    expect((await fetch(`${base}/gallery/`, { headers: https })).status).toBe(401);
    const u = link();
    const login = await fetch(`${base}${u.pathname}${u.search}`, { headers: https, redirect: 'manual' });
    expect(login.status).toBe(302);
    const cookie = login.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/Path=\/gallery/);
    const session = cookie.split(';')[0]!;
    const page = await fetch(`${base}/gallery/`, { headers: { ...https, cookie: session } });
    expect(page.status).toBe(200);
    expect(page.headers.get('x-robots-tag')).toMatch(/noindex/);
    expect((await fetch(`${base}${u.pathname}${u.search}`, { headers: https, redirect: 'manual' })).status).toBe(401);
  });

  it('поддельная/просроченная cookie, обход пути и чужие расширения отклоняются', async () => {
    const { env, base, link } = await setupGallery();
    const { signSession, verifySession } = await import('../src/server/gallery.js');
    expect((await fetch(`${base}/gallery/a.png`, { headers: { ...https, cookie: 'cf_gallery=9999999999.forged' } })).status).toBe(401);
    expect(verifySession(env, signSession(env, 1000), 1000 + 13 * 3600)).toBe(false);
    const u = link();
    const session = (await fetch(`${base}${u.pathname}${u.search}`, { headers: https, redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
    const h = { ...https, cookie: session };
    expect((await fetch(`${base}/gallery/a.png`, { headers: h })).status).toBe(200);
    expect((await fetch(`${base}/gallery/secret.txt`, { headers: h })).status).toBe(404);
    expect((await fetch(`${base}/gallery/..%2F..%2Fetc%2Fpasswd`, { headers: h })).status).toBe(404);
    expect((await fetch(`${base}/gallery/.hidden`, { headers: h })).status).toBe(404);
  });

  it('видео отдаётся частями (Range) для плеера', async () => {
    const { base, link } = await setupGallery();
    const u = link();
    const session = (await fetch(`${base}${u.pathname}${u.search}`, { headers: https, redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
    const r = await fetch(`${base}/gallery/v.mp4`, { headers: { ...https, cookie: session, range: 'bytes=100-199' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect((await r.arrayBuffer()).byteLength).toBe(100);
  });

  it('по HTTP на Railway — 403; без ADMIN_TOKEN галерея выключена', async () => {
    const { base } = await setupGallery();
    expect((await fetch(`${base}/gallery/`)).status).toBe(403);
    const off = await setupGallery({ ADMIN_TOKEN: '' });
    expect((await fetch(`${off.base}/gallery/`, { headers: https })).status).toBe(503);
  });

  it('ссылку выдаёт только владелец (POST /admin/gallery/link)', async () => {
    const { base } = await setupGallery();
    expect((await fetch(`${base}/admin/gallery/link`, { method: 'POST', headers: https })).status).toBe(401);
    const r = await fetch(`${base}/admin/gallery/link`, { method: 'POST', headers: { ...https, authorization: `Bearer ${ADMIN}` } });
    expect(r.status).toBe(200);
    expect((await r.json()).url).toMatch(/\/gallery\/login\?token=/);
  });
});
