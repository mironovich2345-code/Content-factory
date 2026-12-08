import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Env, parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { type FetchLike, setFetch } from '../src/core/http.js';
import { Ledger } from '../src/core/ledger.js';

/** Фейковые значения секретов для mock-тестов. Это НЕ реальные ключи. */
export const FAKE = {
  telegram: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  openai: 'sk-test-fake-0000000000000000', // cf-allow-fake-secret
  tavily: 'tvly-fake-000000', // cf-allow-fake-secret
  meta: 'EAAFAKEFAKEFAKEFAKEFAKEFAKE00', // cf-allow-fake-secret
  yandex: 'fake-yandex-api-key-000', // cf-allow-fake-secret
};

export function tmpDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'cf-test-'));
}

export function testEnv(overrides: Record<string, string> = {}): Env {
  // CF-07: прежние тесты редакции работают в режиме editorial; режим очереди включается явно
  return parseEnv({ CF_DATA_DIR: tmpDir(), CONTENT_SOURCE: 'editorial', ...overrides });
}

export function ctxFor(env: Env) {
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const guard = new BudgetGuard(limitsFromEnv(env), ledger);
  return { ledger, guard };
}

export interface MockCall {
  url: string;
  init?: RequestInit;
}

/** Подменяет fetch; handler возвращает [status, body]. */
export function mockFetch(handler: (url: string, init?: RequestInit) => [number, unknown] | Promise<[number, unknown]>) {
  const calls: MockCall[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const [status, body] = await handler(url, init);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  const restore = setFetch(fn);
  return { calls, restore };
}
