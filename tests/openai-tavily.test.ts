import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiAdapter } from '../src/adapters/openai.js';
import { TavilyAdapter } from '../src/adapters/tavily.js';
import { BudgetError } from '../src/core/errors.js';
import { ctxFor, FAKE, mockFetch, testEnv } from './helpers.js';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

const paidEnv = {
  OPENAI_API_KEY: FAKE.openai,
  OPENAI_MODEL: 'test-model',
  OPENAI_PRICE_INPUT_USD_PER_1M: '1',
  OPENAI_PRICE_OUTPUT_USD_PER_1M: '2',
  USD_RUB_RATE: '100',
  PAID_OPERATIONS_ALLOWED: 'true',
};

describe('OpenAI (mock)', () => {
  it('нет ключа → NOT_CONFIGURED', async () => {
    const env = testEnv();
    const { ledger, guard } = ctxFor(env);
    expect((await new OpenAiAdapter(env, ledger, guard).check()).status).toBe('NOT_CONFIGURED');
  });

  it('check использует бесплатный GET /v1/models', async () => {
    const m = mockFetch(() => [200, { data: [{ id: 'test-model' }] }]);
    restore = m.restore;
    const env = testEnv(paidEnv);
    const { ledger, guard } = ctxFor(env);
    const r = await new OpenAiAdapter(env, ledger, guard).check();
    expect(r.status).toBe('OK');
    expect(m.calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(m.calls[0]?.init?.method).toBe('GET');
  });

  it('генерация без разрешения не отправляет запрос', async () => {
    const m = mockFetch(() => [200, {}]);
    restore = m.restore;
    const env = testEnv({ ...paidEnv, PAID_OPERATIONS_ALLOWED: 'false' });
    const { ledger, guard } = ctxFor(env);
    await expect(new OpenAiAdapter(env, ledger, guard).generate({ instructions: 'i', input: 'x', allowPaid: true })).rejects.toBeInstanceOf(BudgetError);
    expect(m.calls.length).toBe(0);
  });

  it('генерация без тарифов блокируется', async () => {
    const m = mockFetch(() => [200, {}]);
    restore = m.restore;
    const env = testEnv({ ...paidEnv, OPENAI_PRICE_INPUT_USD_PER_1M: '' });
    const { ledger, guard } = ctxFor(env);
    await expect(new OpenAiAdapter(env, ledger, guard).generate({ instructions: 'i', input: 'x', allowPaid: true })).rejects.toThrow(/тарифы/);
    expect(m.calls.length).toBe(0);
  });

  it('разрешённая генерация: учёт стоимости, без повторов при 500', async () => {
    const m = mockFetch(() => [200, { id: 'r1', output_text: 'сценарий', usage: { input_tokens: 1000, output_tokens: 500 } }]);
    restore = m.restore;
    const env = testEnv(paidEnv);
    const { ledger, guard } = ctxFor(env);
    const ai = new OpenAiAdapter(env, ledger, guard);
    const r = await ai.generate({ instructions: 'i', input: 'x', allowPaid: true, videoId: 'v1' });
    expect(r.text).toBe('сценарий');
    // (1000*1 + 500*2)/1e6 $ * 100 = 0.2 ₽
    expect(r.costRub).toBeCloseTo(0.2);
    expect(ledger.spentRub({ videoId: 'v1' })).toBeCloseTo(0.2);
    m.restore();
    const fail = mockFetch(() => [500, {}]);
    restore = fail.restore;
    await expect(ai.generate({ instructions: 'i', input: 'x', allowPaid: true })).rejects.toThrow();
    expect(fail.calls.length).toBe(1);
  });
});

describe('Tavily (mock)', () => {
  it('check через /usage; 404 → NOT_VERIFIED; 401 → FAIL', async () => {
    const env = testEnv({ TAVILY_API_KEY: FAKE.tavily });
    const { ledger, guard } = ctxFor(env);
    const t = new TavilyAdapter(env, ledger, guard);
    let m = mockFetch(() => [200, { key: { usage: 0 } }]);
    expect((await t.check()).status).toBe('OK');
    m.restore();
    m = mockFetch(() => [404, {}]);
    expect((await t.check()).status).toBe('NOT_VERIFIED');
    m.restore();
    m = mockFetch(() => [401, {}]);
    restore = m.restore;
    expect((await t.check()).status).toBe('FAIL');
  });

  it('поиск расходует кредиты → блокируется по умолчанию', async () => {
    const m = mockFetch(() => [200, { results: [] }]);
    restore = m.restore;
    const env = testEnv({ TAVILY_API_KEY: FAKE.tavily });
    const { ledger, guard } = ctxFor(env);
    await expect(new TavilyAdapter(env, ledger, guard).search({ query: 'тренды', allowPaid: true })).rejects.toBeInstanceOf(BudgetError);
    expect(m.calls.length).toBe(0);
  });
});
