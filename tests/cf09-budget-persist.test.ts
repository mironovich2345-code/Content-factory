import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Llm } from '../src/gptnative/pipeline.js';
import { RemoteFlow, summarize } from '../src/gptnative/remote.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, MOCK_PLAN_CHECK_OK, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const mk = (llm: Llm, dir: string, director?: 'native' | 'native_aux') => new RemoteFlow({ env, llm, dir, materials: MOCK_MATERIALS, materialsDir: dir, ...(director ? { director } : {}) });
const tmp = () => { const d = path.join(mkdtempSync(path.join(os.tmpdir(), 'cf09b-')), 'p34'); mkdirSync(d, { recursive: true }); return d; };

describe('CF-09.4: расходы не теряются при сбоях и перезапусках', () => {
  it('процесс прервался во время платного запроса: после перезапуска засчитан худший случай, повторная генерация запрещена', async () => {
    const dir = tmp();
    let started!: () => void;
    const inFlight = new Promise<void>((r) => (started = r));
    const hang: Llm = { generate: () => { started(); return new Promise(() => {}); } }; // «процесс упал»: ответа не будет
    void mk(hang, dir).generate();
    await inFlight;
    const raw = JSON.parse(readFileSync(path.join(dir, 'remote', 'state.json'), 'utf8')) as { inflight?: { worstRub: number } };
    expect(raw.inflight?.worstRub).toBeGreaterThan(0.01); // намерение записано на диск ДО отправки
    const calls: string[] = [];
    const after: Llm = { generate: async (c) => { calls.push(c.operation); return { text: JSON.stringify(MOCK_PACKAGE), costRub: 1 }; } };
    const f2 = mk(after, dir); // «новый процесс»
    const st = f2.load()!;
    expect(st.spentRub).toBeCloseTo(raw.inflight!.worstRub, 5);
    expect(st.status).toBe('stopped');
    expect(st.calls.at(-1)!.op).toMatch(/прерван/);
    await expect(f2.generate()).rejects.toThrow(/уже начат/);
    expect(calls).toHaveLength(0); // повторной оплаты нет
    expect(summarize(f2.load()!)).toMatch(/Итого API: \d/);
  });

  it('запрос завершился ошибкой без известной стоимости: засчитывается худший случай, бесплатного повтора нет', async () => {
    const dir = tmp();
    const boom: Llm = { generate: async () => { throw new Error('обрыв сети'); } };
    const r = await mk(boom, dir).generate();
    expect(r.state.status).toBe('stopped');
    expect(r.state.spentRub).toBeGreaterThan(0.01);
    const again = mk(boom, dir);
    expect(again.load()!.spentRub).toBeCloseTo(r.state.spentRub, 5);
    await expect(again.generate()).rejects.toThrow(/уже начат/);
  });

  it('Luna — режиссёр по умолчанию; Astra только по явному параметру; метрики этапов', async () => {
    const seen: string[] = [];
    const llm: Llm = { generate: async (c) => { seen.push(`${c.operation}:${c.task}`); return { text: JSON.stringify(c.operation === 'cf09.plan' ? mockPlanFor(MOCK_MATERIALS) : c.operation === 'cf09.plancheck' ? MOCK_PLAN_CHECK_OK : MOCK_PACKAGE), costRub: 0.5 }; } };
    const a = await mk(llm, tmp()).generate();
    const x = await mk(llm, tmp(), 'native').generate();
    expect(seen.filter((v) => v.startsWith('cf09.director'))).toEqual(['cf09.director:native_aux', 'cf09.director:native']);
    expect(a.state.director).toBe('native_aux');
    expect(x.state.director).toBe('native');
    expect(summarize(x.state)).toMatch(/Astra \(явный выбор владельца\)/);
    expect(summarize(a.state)).toMatch(/cf09\.director \[gpt-6-luna\]: 0\.50 ₽/);
  });
});
