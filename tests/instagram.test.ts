import { afterEach, describe, expect, it } from 'vitest';
import { InstagramAdapter } from '../src/adapters/instagram.js';
import { FAKE, mockFetch, testEnv } from './helpers.js';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe('Instagram (mock)', () => {
  it('нет токена → NOT_CONFIGURED', async () => {
    expect((await new InstagramAdapter(testEnv()).check()).status).toBe('NOT_CONFIGURED');
  });

  it('читает профиль, токен только в заголовке, только GET', async () => {
    const m = mockFetch((url) =>
      url.includes('content_publishing_limit')
        ? [200, { data: [{ quota_usage: 0, config: { quota_total: 100 } }] }]
        : [200, { id: '17841432601024963', username: 'gena_ponyl', followers_count: 10, media_count: 1 }],
    );
    restore = m.restore;
    const r = await new InstagramAdapter(testEnv({ INSTAGRAM_ACCESS_TOKEN: FAKE.meta })).check();
    expect(r.status).toBe('OK');
    expect(r.details?.join(' ')).toContain('0 из 100');
    for (const c of m.calls) {
      expect(c.url).not.toContain(FAKE.meta);
      expect(c.url).toContain('graph.facebook.com/v27.0/');
      expect(c.init?.method).toBe('GET');
      expect((c.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${FAKE.meta}`);
    }
  });

  it('чужой аккаунт → FAIL', async () => {
    const m = mockFetch(() => [200, { id: '17841432601024963', username: 'someone_else' }]);
    restore = m.restore;
    const r = await new InstagramAdapter(testEnv({ INSTAGRAM_ACCESS_TOKEN: FAKE.meta })).check();
    expect(r.status).toBe('FAIL');
  });
});
