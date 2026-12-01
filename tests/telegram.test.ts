import { afterEach, describe, expect, it } from 'vitest';
import { isOwner, isValidBotTokenFormat, TelegramAdapter } from '../src/adapters/telegram.js';
import { PublishingDisabledError } from '../src/core/errors.js';
import { redact } from '../src/core/redact.js';
import { FAKE, mockFetch, testEnv } from './helpers.js';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe('Telegram (mock)', () => {
  it('нет токена → NOT_CONFIGURED без сетевого запроса', async () => {
    const m = mockFetch(() => [200, {}]);
    restore = m.restore;
    const r = await new TelegramAdapter(testEnv()).check();
    expect(r.status).toBe('NOT_CONFIGURED');
    expect(m.calls.length).toBe(0);
  });

  it('формат токена', () => {
    expect(isValidBotTokenFormat(FAKE.telegram)).toBe(true);
    expect(isValidBotTokenFormat('123:abc')).toBe(false);
  });

  it('getMe на mock-ответе', async () => {
    const m = mockFetch((url) =>
      url.endsWith('/getMe')
        ? [200, { ok: true, result: { id: 42, is_bot: true, first_name: 'Gena', username: 'gena_bot' } }]
        : [200, { ok: true, result: { url: '', pending_update_count: 0 } }],
    );
    restore = m.restore;
    const r = await new TelegramAdapter(testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '555' })).check();
    expect(r.status).toBe('OK');
    expect(r.details?.join(' ')).toContain('@gena_bot');
  });

  it('allowlist владельца — строгое совпадение', () => {
    const env = testEnv({ TELEGRAM_OWNER_ID: '555' });
    expect(isOwner(env, 555)).toBe(true);
    expect(isOwner(env, '5555')).toBe(false);
    expect(isOwner(testEnv(), 555)).toBe(false);
  });

  it('отправка сообщений выключена по умолчанию и только владельцу', async () => {
    const m = mockFetch(() => [200, { ok: true, result: {} }]);
    restore = m.restore;
    const off = new TelegramAdapter(testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '555' }));
    await expect(off.sendToOwner('hi', 555)).rejects.toBeInstanceOf(PublishingDisabledError);
    const on = new TelegramAdapter(testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '555', TELEGRAM_SEND_ENABLED: 'true' }));
    await expect(on.sendToOwner('hi', 777)).rejects.toBeInstanceOf(PublishingDisabledError);
    expect(m.calls.length).toBe(0);
  });

  it('токен не попадает в текст ошибки', async () => {
    const m = mockFetch(() => [401, { ok: false, description: 'Unauthorized' }]);
    restore = m.restore;
    const r = await new TelegramAdapter(testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram })).check();
    expect(r.status).toBe('FAIL');
    expect(redact(JSON.stringify(r))).not.toContain(FAKE.telegram);
    expect(JSON.stringify(r)).not.toContain(FAKE.telegram);
  });
});
