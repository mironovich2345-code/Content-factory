import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  estimateSpeechkitRequestRub,
  estimateSpeechkitRequestsRub,
  speechkitBillingUnits,
} from '../src/adapters/pricing.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { splitForSynthesis } from '../src/adapters/speechkit/splitText.js';
import type { SpeechKitTransport, SynthesisParams } from '../src/adapters/speechkit/transport.js';
import { BudgetError, CfError, MissingConfigError, TimeoutError } from '../src/core/errors.js';
import { ctxFor, FAKE, testEnv, tmpDir } from './helpers.js';

class MockTransport implements SpeechKitTransport {
  readonly name = 'mock';
  calls: SynthesisParams[] = [];
  constructor(private readonly behaviour: (p: SynthesisParams, n: number) => void = (p) => writeFileSync(p.outPath, Buffer.from('ID3-fake-mp3'))) {}
  async selftest() {
    return { ok: true, sdkVersion: 'mock', python: 'mock' };
  }
  async synthesize(p: SynthesisParams) {
    this.calls.push(p);
    this.behaviour(p, this.calls.length);
    return { bytes: 12, lengthMs: 1000 };
  }
}

const paid = {
  YANDEX_SPEECHKIT_API_KEY: FAKE.yandex,
  YANDEX_FOLDER_ID: 'b1gfakefolder',
  PAID_OPERATIONS_ALLOWED: 'true',
};

function make(over: Record<string, string> = paid, transport = new MockTransport()) {
  const env = testEnv(over);
  const { ledger, guard } = ctxFor(env);
  return { sk: new SpeechKitAdapter(env, ledger, guard, transport), t: transport, ledger, env };
}

const text = (n: number) => 'а'.repeat(n);

describe('тарификация SpeechKit (livetts, API v3)', () => {
  const env = testEnv();

  it('тариф по умолчанию: 0,25 ₽ за блок 250 символов', () => {
    expect(env.YANDEX_TTS_PRICE_RUB_PER_UNIT).toBe(0.25);
    expect(env.YANDEX_TTS_UNIT_CHARS).toBe(250);
  });

  it('блоки по 250 символов с округлением вверх, минимум 1 блок', () => {
    expect(speechkitBillingUnits(env, '')).toBe(0);
    expect(speechkitBillingUnits(env, 'а')).toBe(1);
    expect(speechkitBillingUnits(env, text(250))).toBe(1);
    expect(speechkitBillingUnits(env, text(251))).toBe(2);
    expect(speechkitBillingUnits(env, text(500))).toBe(2);
    expect(speechkitBillingUnits(env, text(501))).toBe(3);
  });

  it('стоимость запроса — не пропорционально символам', () => {
    expect(estimateSpeechkitRequestRub(env, 'а')).toBe(0.25);
    expect(estimateSpeechkitRequestRub(env, text(250))).toBe(0.25);
    expect(estimateSpeechkitRequestRub(env, text(251))).toBe(0.5);
  });

  it('каждый запрос тарифицируется отдельно: 3 коротких запроса = 3 блока', () => {
    expect(estimateSpeechkitRequestsRub(env, ['да', 'нет', 'может'])).toBe(0.75);
    expect(estimateSpeechkitRequestsRub(env, ['да нет может'])).toBe(0.25);
  });

  it('пробелы и знаки препинания считаются, эмодзи — одна кодовая точка', () => {
    expect(speechkitBillingUnits(env, `${text(249)} `)).toBe(1);
    expect(speechkitBillingUnits(env, `${text(249)}!!`)).toBe(2);
    expect(speechkitBillingUnits(env, `${text(249)}🙂`)).toBe(1);
  });
});

describe('деление текста на смысловые фрагменты', () => {
  const longText =
    'Геннадий пришёл в офис. Он открыл ноутбук и увидел сорок писем. ' +
    'Половина из них — отчёты о других отчётах, а остальные — приглашения на совещания о совещаниях. ' +
    'Он налил кофе, вздохнул и начал с самого важного: с клиента. '.repeat(4);

  it('ни один фрагмент не длиннее лимита, текст сохраняется полностью', () => {
    const chunks = splitForSynthesis(longText, 250);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect([...c].length).toBeLessThanOrEqual(250);
    expect(chunks.join(' ')).toBe(longText.replace(/\s+/g, ' ').trim());
  });

  it('граница проходит по концу предложения, когда это возможно', () => {
    for (const c of splitForSynthesis(longText, 250).slice(0, -1)) expect(c).toMatch(/[.!?…]$/);
  });

  it('длинное предложение режется по запятым, затем по словам', () => {
    const sentence = Array.from({ length: 30 }, (_, i) => `часть номер ${i}`).join(', ') + '.';
    const chunks = splitForSynthesis(sentence, 60);
    for (const c of chunks) expect([...c].length).toBeLessThanOrEqual(60);
    expect(chunks.slice(0, -1).every((c) => c.endsWith(','))).toBe(true);
  });

  it('жадная упаковка: короткие предложения объединяются в один запрос', () => {
    expect(splitForSynthesis('Да. Нет. Может быть.', 250)).toEqual(['Да. Нет. Может быть.']);
  });

  it('сверхдлинное «слово» режется жёстко', () => {
    const chunks = splitForSynthesis(text(130), 50);
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 30]);
  });
});

describe('SpeechKit адаптер (mock-транспорт)', () => {
  it('утверждённые параметры передаются в транспорт', async () => {
    const { sk, t } = make();
    await sk.synthesize({ text: 'Привет', allowPaid: true });
    expect(t.calls[0]).toMatchObject({ voice: 'vasily', role: 'sales', speed: 1 });
  });

  it('стоимость запроса фиксируется блоками: 17 символов = 0,25 ₽', async () => {
    const { sk, ledger } = make();
    const r = await sk.synthesize({ text: 'Геннадий на связи', allowPaid: true });
    expect(r.costRub).toBe(0.25);
    expect(r.billingUnits).toBe(1);
    expect(ledger.spentRub()).toBe(0.25);
  });

  it('одинаковый запрос берётся из кеша и не оплачивается повторно', async () => {
    const { sk, t, ledger } = make();
    const a = await sk.synthesize({ text: 'Геннадий на связи', allowPaid: true });
    const b = await sk.synthesize({ text: '  Геннадий   на связи ', allowPaid: true });
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(b.costRub).toBe(0);
    expect(t.calls.length).toBe(1);
    expect(ledger.readAll().map((e) => e.status)).toEqual(['reserved', 'ok', 'cache-hit']);
  });

  it('кеш удалён — повторная оплата того же текста блокируется без allowDuplicate', async () => {
    const { sk, t } = make();
    const a = await sk.synthesize({ text: 'Повтор', allowPaid: true });
    const { rmSync } = await import('node:fs');
    rmSync(a.file);
    await expect(sk.synthesize({ text: 'Повтор', allowPaid: true })).rejects.toThrow(/уже был оплачен/);
    await sk.synthesize({ text: 'Повтор', allowPaid: true, allowDuplicate: true });
    expect(t.calls.length).toBe(2);
  });

  it('другие параметры → другой ключ кеша', () => {
    const { sk } = make();
    expect(sk.cacheKeyFor({ text: 'a' })).not.toBe(sk.cacheKeyFor({ text: 'a', speed: 1.1 }));
  });

  it('запрос длиннее 250 символов отклоняется до резерва', async () => {
    const { sk, t, ledger } = make();
    await expect(sk.synthesize({ text: text(251), allowPaid: true })).rejects.toThrow(/synthesizeLong/);
    expect(t.calls.length).toBe(0);
    expect(ledger.readAll()).toHaveLength(0);
  });

  it('проверка продолжительности запроса', async () => {
    const { sk } = make({ ...paid, YANDEX_TTS_MAX_SECONDS_PER_REQUEST: '5' });
    await expect(sk.synthesize({ text: text(100), allowPaid: true })).rejects.toThrow(/длительность/);
  });

  it('пустой текст отклоняется', async () => {
    const { sk } = make();
    await expect(sk.synthesize({ text: '   ', allowPaid: true })).rejects.toThrow(/пустой/);
  });

  it('без ключей → MissingConfigError, без резерва', async () => {
    const { sk, t, ledger } = make({ PAID_OPERATIONS_ALLOWED: 'true' });
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toBeInstanceOf(MissingConfigError);
    expect(t.calls.length).toBe(0);
    expect(ledger.readAll()).toHaveLength(0);
  });

  it('без разрешения на платные операции → BudgetError', async () => {
    const { sk, t } = make({ ...paid, PAID_OPERATIONS_ALLOWED: 'false' });
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toBeInstanceOf(BudgetError);
    expect(t.calls.length).toBe(0);
  });

  it('таймаут SDK → резерв «неопределённо», сумма занята', async () => {
    const t = new MockTransport(() => {
      throw new TimeoutError('SpeechKit', 1000);
    });
    const { sk, ledger } = make(paid, t);
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toBeInstanceOf(TimeoutError);
    expect(ledger.needsReconciliation()).toHaveLength(1);
    expect(ledger.spentRub()).toBe(0.25);
  });

  it('ошибка авторизации SDK → резерв освобождён', async () => {
    const t = new MockTransport(() => {
      throw new CfError('SpeechKit: AioRpcError: StatusCode.UNAUTHENTICATED', 'SPEECHKIT_ERROR');
    });
    const { sk, ledger } = make(paid, t);
    await expect(sk.synthesize({ text: 'x', allowPaid: true })).rejects.toThrow();
    expect(ledger.spentRub()).toBe(0);
  });

  it('check без --paid-test: «требуется платный тест», а не «подключено»', async () => {
    const { sk, t } = make();
    const r = await sk.check();
    expect(r.status).toBe('PAID_TEST_REQUIRED');
    expect(r.status).not.toBe('OK');
    expect(t.calls.length).toBe(0);
  });

  it('check без ключей → NOT_CONFIGURED', async () => {
    const { sk } = make({});
    expect((await sk.check()).status).toBe('NOT_CONFIGURED');
  });
});

describe('озвучка длинного текста', () => {
  // Настоящие MP3 через ffmpeg: проверяем реальную склейку (локально, бесплатно).
  const fixtures = tmpDir();
  const tone = (name: string, freq: number) => {
    const f = path.join(fixtures, name);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=0.5`, '-c:a', 'libmp3lame', '-b:a', '64k', f]);
    return f;
  };
  const a = tone('a.mp3', 440);
  const b = tone('b.mp3', 660);
  const realMp3 = () => new MockTransport((p, n) => copyFileSync(n % 2 ? a : b, p.outPath));
  const long = Array.from({ length: 12 }, (_, i) => `Предложение номер ${i + 1} про офис и отчёты.`).join(' '); // ~500 симв.

  it('план: число запросов и стоимость каждого запроса', () => {
    const { sk } = make();
    const plan = sk.planLong(long);
    expect(plan.requests).toBe(plan.chunks.length);
    expect(plan.requests).toBeGreaterThanOrEqual(2);
    expect(plan.costRub).toBe(plan.requests * 0.25);
  });

  it('фрагменты синтезируются отдельно, каждый со своим резервом, затем склеиваются', async () => {
    const { sk, t, ledger } = make(paid, realMp3());
    const r = await sk.synthesizeLong({ text: long, allowPaid: true, videoId: 'v-long' });
    expect(t.calls.length).toBe(r.requests);
    expect(t.calls.every((c) => [...c.text].length <= 250)).toBe(true);
    expect(ledger.readAll().filter((e) => e.status === 'reserved')).toHaveLength(r.requests);
    expect(r.paidRub).toBe(r.requests * 0.25);
    expect(ledger.spentRub({ videoId: 'v-long' })).toBe(r.requests * 0.25);
    expect(r.durationSec).toBeGreaterThan(0.5 * r.requests - 0.2);
    // повтор — полностью из кеша, без оплаты
    const again = await sk.synthesizeLong({ text: long, allowPaid: true });
    expect(again.paidRub).toBe(0);
    expect(t.calls.length).toBe(r.requests);
  });

  it('общий лимит длины и продолжительности', () => {
    const { sk } = make({ ...paid, YANDEX_TTS_MAX_TOTAL_CHARS: '300' });
    expect(() => sk.planLong(long)).toThrow(/общего лимита/);
    const { sk: sk2 } = make({ ...paid, YANDEX_TTS_MAX_TOTAL_SECONDS: '10' });
    expect(() => sk2.planLong(long)).toThrow(/длительность/);
  });

  it('если вся озвучка не помещается в дневной лимит — ни один запрос не отправляется', async () => {
    const { sk, t } = make({ ...paid, BUDGET_DAILY_RUB: '0.3' });
    await expect(sk.synthesizeLong({ text: long, allowPaid: true })).rejects.toThrow(/дневной/);
    expect(t.calls.length).toBe(0);
  });
});
