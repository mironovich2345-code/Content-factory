import { afterEach, describe, expect, it } from 'vitest';
import { HttpError, TimeoutError } from '../src/core/errors.js';
import { httpJson, MAX_RETRIES, setFetch } from '../src/core/http.js';
import { mockFetch } from './helpers.js';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe('HTTP-клиент', () => {
  it('GET повторяется при 5xx не более ограниченного числа раз', async () => {
    const m = mockFetch(() => [503, { error: 'x' }]);
    restore = m.restore;
    await expect(httpJson({ url: 'https://e/x', label: 't', retries: 100 })).rejects.toBeInstanceOf(HttpError);
    expect(m.calls.length).toBe(MAX_RETRIES + 1);
  });

  it('POST по умолчанию не повторяется (защита от двойной оплаты)', async () => {
    const m = mockFetch(() => [500, {}]);
    restore = m.restore;
    await expect(httpJson({ url: 'https://e/x', method: 'POST', body: {}, label: 't' })).rejects.toBeInstanceOf(HttpError);
    expect(m.calls.length).toBe(1);
  });

  it('4xx не повторяется', async () => {
    const m = mockFetch(() => [401, { error: 'unauthorized' }]);
    restore = m.restore;
    await expect(httpJson({ url: 'https://e/x', label: 't' })).rejects.toMatchObject({ status: 401 });
    expect(m.calls.length).toBe(1);
  });

  it('таймаут прерывает запрос', async () => {
    restore = setFetch(
      (_u, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }),
    );
    await expect(httpJson({ url: 'https://e/x', label: 't', timeoutMs: 50, retries: 0 })).rejects.toBeInstanceOf(TimeoutError);
  });
});
