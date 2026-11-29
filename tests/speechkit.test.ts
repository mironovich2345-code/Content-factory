import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import type { SpeechKitTransport, SynthesisParams } from '../src/adapters/speechkit/transport.js';
import { BudgetError, MissingConfigError } from '../src/core/errors.js';
import { ctxFor, FAKE, testEnv } from './helpers.js';

class MockTransport implements SpeechKitTransport {
  readonly name = 'mock';
  calls: SynthesisParams[] = [];
  async selftest() {
    return { ok: true, sdkVersion: 'mock', python: 'mock' };
  }
  async synthesize(p: SynthesisParams) {
    this.calls.push(p);
    writeFileSync(p.outPath, Buffer.from('ID3-fake-mp3'));
    return { bytes: 12, lengthMs: 1000 };
  }
}

const paid = {
  YANDEX_SPEECHKIT_API_KEY: FAKE.yandex,
  YANDEX_FOLDER_ID: 'b1gfakefolder',
  YANDEX_TTS_PRICE_RUB_PER_1M_CHARS: '1000',
  PAID_OPERATIONS_ALLOWED: 'true',
};

function make(over: Record<string, string> = paid) {
  const env = testEnv(over);
  const { ledger, guard } = ctxFor(env);
  const t = new MockTransport();
  return { sk: new SpeechKitAdapter(env, ledger, guard, t), t, ledger };
}

describe('SpeechKit (mock-транспорт)', () => {
  it('утверждённые параметры передаются в транспорт', async () => {
    const { sk, t } = make();
    await sk.synthesize({ text: 'Привет', allowPaid: true });
    expect(t.calls[0]).toMatchObject({ voice: 'vasily', role: 'sales', speed: 1 });
  });

  it('одинаковый запрос берётся из кеша и не оплачивается повторно', async () => {
    const { sk, t, ledger } = make();
    const a = await sk.synthesize({ text: 'Геннадий на связи', allowPaid: true });
    const b = await sk.synthesize({ text: '  Геннадий на связи ', allowPaid: true });
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(b.costRub).toBe(0);
    expect(t.calls.length).toBe(1);
    expect(ledger.readAll().map((e) => e.status)).toEqual(['ok', 'cache-hit']);
    // 17 символов * 1000 ₽ / 1e6
    expect(a.costRub).toBeCloseTo(0.017);
  });

  it('другие параметры → другой ключ кеша', () => {
    const { sk } = make();
    expect(sk.cacheKeyFor({ text: 'a' })).not.toBe(sk.cacheKeyFor({ text: 'a', speed: 1.1 }));
  });

  it('без ключей → MissingConfigError', async () => {
    const { sk, t } = make({ PAID_OPERATIONS_ALLOWED: 'true' });
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toBeInstanceOf(MissingConfigError);
    expect(t.calls.length).toBe(0);
  });

  it('без разрешения на платные операции → BudgetError', async () => {
    const { sk, t } = make({ ...paid, PAID_OPERATIONS_ALLOWED: 'false' });
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toBeInstanceOf(BudgetError);
    expect(t.calls.length).toBe(0);
  });

  it('без тарифа → блок', async () => {
    const { sk } = make({ ...paid, YANDEX_TTS_PRICE_RUB_PER_1M_CHARS: '' });
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toThrow(/тарифы/);
  });

  it('слишком длинный и пустой текст отклоняются', async () => {
    const { sk } = make();
    await expect(sk.synthesize({ text: 'а'.repeat(2001), allowPaid: true })).rejects.toThrow(/длиннее/);
    await expect(sk.synthesize({ text: '   ', allowPaid: true })).rejects.toThrow(/пустой/);
  });

  it('check без --paid-test не тратит деньги и не выдаёт OK', async () => {
    const { sk, t } = make();
    const r = await sk.check();
    expect(r.status).toBe('NOT_VERIFIED');
    expect(t.calls.length).toBe(0);
  });

  it('check без ключей → NOT_CONFIGURED', async () => {
    const { sk } = make({});
    expect((await sk.check()).status).toBe('NOT_CONFIGURED');
  });
});
