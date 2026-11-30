import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertChannelMatch, isValidChannelId } from '../src/adapters/youtube/channelGuard.js';
import { readOAuthClientFile } from '../src/adapters/youtube/oauthClient.js';
import { loadToken, saveToken, tokenAgeDays } from '../src/adapters/youtube/tokenStore.js';
import { YouTubeAdapter } from '../src/adapters/youtube/youtube.js';
import { ChannelMismatchError, PublishingDisabledError } from '../src/core/errors.js';
import { mockFetch, testEnv, tmpDir } from './helpers.js';

const TARGET = 'UCg2ZExnaILzh-tX7nOXObKw';
const OTHER = 'UCxxxxxxxxxxxxxxxxxxxxxx';
let restore: (() => void) | undefined;
afterEach(() => restore?.());

const channelsResponse = (id: string) => [200, { items: [{ id, snippet: { title: 'Канал' } }] }] as [number, unknown];

describe('защита YouTube Channel ID', () => {
  it('формат Channel ID', () => {
    expect(isValidChannelId(TARGET)).toBe(true);
    expect(isValidChannelId('UC123')).toBe(false);
  });

  it('несовпадение канала → ChannelMismatchError', () => {
    expect(() => assertChannelMatch(TARGET, OTHER)).toThrow(ChannelMismatchError);
    expect(() => assertChannelMatch(TARGET, undefined)).toThrow(ChannelMismatchError);
    expect(() => assertChannelMatch(TARGET, TARGET.toLowerCase())).toThrow(ChannelMismatchError);
    expect(() => assertChannelMatch(TARGET, TARGET)).not.toThrow();
  });

  it('mock: чужой канал → запись запрещена', async () => {
    const m = mockFetch(() => channelsResponse(OTHER));
    restore = m.restore;
    const yt = new YouTubeAdapter(testEnv(), undefined, async () => 'fake-access');
    await expect(yt.verifyChannel()).rejects.toBeInstanceOf(ChannelMismatchError);
    await expect(yt.uploadVideo({ videoId: 'v', fileSha256: 'a'.repeat(64), containsAdvertising: false })).rejects.toBeInstanceOf(ChannelMismatchError);
  });

  it('mock: без verifyChannel запись запрещена', () => {
    const yt = new YouTubeAdapter(testEnv(), undefined, async () => 'fake-access');
    expect(() => yt.assertWriteAllowed({ videoId: 'v', fileSha256: 'a'.repeat(64), containsAdvertising: false })).toThrow(ChannelMismatchError);
  });

  it('mock: верный канал, но публикация на CF-01 запрещена', async () => {
    const m = mockFetch(() => channelsResponse(TARGET));
    restore = m.restore;
    const yt = new YouTubeAdapter(testEnv({ PUBLISHING_ENABLED: 'true', YOUTUBE_UPLOAD_ENABLED: 'true' }), undefined, async () => 'fake-access');
    await expect(yt.uploadVideo({ videoId: 'v', fileSha256: 'a'.repeat(64), containsAdvertising: false })).rejects.toBeInstanceOf(PublishingDisabledError);
    expect(m.calls[0]?.url).toContain('mine=true');
  });

  it('check без OAuth JSON → NOT_CONFIGURED (не ошибка API)', async () => {
    const r = await new YouTubeAdapter(testEnv({ YOUTUBE_OAUTH_CLIENT_FILE: path.join(tmpDir(), 'none.json') })).check();
    expect(r.status).toBe('NOT_CONFIGURED');
    expect(r.mode).toBe('offline');
  });
});

describe('OAuth JSON и хранилище токена', () => {
  it('отклоняет клиент типа Web', () => {
    const f = path.join(tmpDir(), 'c.json');
    writeFileSync(f, JSON.stringify({ web: { client_id: 'a', client_secret: 'b' } }));
    expect(() => readOAuthClientFile(f)).toThrow(/Desktop/);
  });

  it('принимает клиент Desktop (installed)', () => {
    const f = path.join(tmpDir(), 'c.json');
    writeFileSync(f, JSON.stringify({ installed: { client_id: 'id.apps.googleusercontent.com', client_secret: 'fake-secret-x' } }));
    expect(readOAuthClientFile(f).clientId).toContain('apps.googleusercontent.com');
  });

  it('сохраняет и читает токен, права 0600 (POSIX)', () => {
    const f = path.join(tmpDir(), 'secrets', 't.json');
    const tok = {
      refresh_token: 'fake-refresh-token-000',
      scope: 's',
      channelId: TARGET,
      obtainedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      testingMode: true,
    };
    saveToken(f, tok);
    expect(loadToken(f)?.channelId).toBe(TARGET);
    expect(tokenAgeDays(loadToken(f)!)).toBeGreaterThan(1.9);
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readFileSync(f, 'utf8')).toContain('channelId');
  });
});

describe('уведомление об истечении авторизации YouTube', () => {
  const base = { refresh_token: 'fake-refresh-token-000', scope: 's', channelId: TARGET, testingMode: true };
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

  it('свежий токен: осталось ~7 дней', async () => {
    const { tokenExpiryInfo } = await import('../src/adapters/youtube/tokenStore.js');
    const i = tokenExpiryInfo({ ...base, obtainedAt: at(0.1) });
    expect(i.expired).toBe(false);
    expect(i.renewSoon).toBe(false);
    expect(i.message).toMatch(/ещё ~6 дн\./);
  });

  it('меньше суток — предупреждение', async () => {
    const { tokenExpiryInfo } = await import('../src/adapters/youtube/tokenStore.js');
    const i = tokenExpiryInfo({ ...base, obtainedAt: at(6.5) });
    expect(i.renewSoon).toBe(true);
    expect(i.message).toMatch(/youtube:auth/);
  });

  it('истёк — понятное сообщение и check = FAIL без сетевого запроса', async () => {
    const { tokenExpiryInfo } = await import('../src/adapters/youtube/tokenStore.js');
    const i = tokenExpiryInfo({ ...base, obtainedAt: at(8) });
    expect(i.expired).toBe(true);
    expect(i.message).toMatch(/истекла.*npm run youtube:auth/);

    const dir = tmpDir();
    const clientFile = path.join(dir, 'client.json');
    writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'id.apps.googleusercontent.com', client_secret: 'fake-secret-x' } }));
    const tokenFile = path.join(dir, 'token.json');
    saveToken(tokenFile, { ...base, obtainedAt: at(8) });
    const m = mockFetch(() => [200, {}]);
    restore = m.restore;
    const r = await new YouTubeAdapter(testEnv({ YOUTUBE_OAUTH_CLIENT_FILE: clientFile, YOUTUBE_TOKEN_FILE: tokenFile })).check();
    expect(r.status).toBe('FAIL');
    expect(r.summary).toMatch(/истекла/);
    expect(m.calls).toHaveLength(0);
  });

  it('Production — без ограничения 7 дней', async () => {
    const { tokenExpiryInfo } = await import('../src/adapters/youtube/tokenStore.js');
    expect(tokenExpiryInfo({ ...base, testingMode: false, obtainedAt: at(30) }).expired).toBe(false);
  });
});
