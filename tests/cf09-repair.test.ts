import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExecExchange } from '../src/gptnative/exchange.js';
import { AttemptQuota, afterStep } from '../src/gptnative/loop.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow, resumeBlocker } from '../src/gptnative/remote.js';
import { coverageProblems, inspectScenes } from '../src/gptnative/repair.js';
import { SCENE_PACKAGE_JSON_SCHEMA, SCENE_COMPONENT_MIN } from '../src/gptnative/types.js';
import { DIRECTOR_INSTRUCTIONS } from '../src/gptnative/prompts.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const m = MOCK_MATERIALS;
const [A, B] = MOCK_PACKAGE.scenes as [(typeof MOCK_PACKAGE.scenes)[0], (typeof MOCK_PACKAGE.scenes)[0]];
const pkg = (...s: object[]) => JSON.stringify({ scenes: s });

interface Script { director: string[]; repair: string[]; cost?: number }
function rig(script: Script, tier: 'standard' | 'pro' = 'standard') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cf09rep-'));
  const dir = path.join(root, 'p29-luna');
  const ops: string[] = []; const inputs: string[] = [];
  const dq = [...script.director]; const rq = [...script.repair];
  const llm: Llm = { async generate(c: LlmCall) {
    ops.push(c.operation); inputs.push(String(c.input));
    if (c.operation === 'cf09.plan') return { text: JSON.stringify(mockPlanFor(m)), costRub: 0.2 };
    if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 };
    if (c.operation === 'cf09.director') return { text: dq.shift()!, costRub: script.cost ?? 0.03 };
    if (/repair/.test(c.operation)) { const t = rq.shift(); if (t === undefined) throw new Error('нет подготовленного ответа'); return { text: t, costRub: script.cost ?? 0.03 }; }
    throw new Error(`неожиданная операция ${c.operation}`);
  } };
  const flow = (l: Llm = llm) => new RemoteFlow({ env, llm: l, dir, materials: m, materialsDir: dir, tier, director: 'native_aux' });
  return { root, dir, ops, inputs, flow, llm, done: () => rmSync(root, { recursive: true, force: true }) };
}

describe('CF-09.8: единые ограничения', () => {
  it('JSON-схема и инструкции режиссёра называют те же пределы, что и Zod', () => {
    const c = JSON.stringify(SCENE_PACKAGE_JSON_SCHEMA);
    expect(c).toContain(String(SCENE_COMPONENT_MIN)); expect(c).toContain('24000');
    expect(DIRECTOR_INSTRUCTIONS).toContain(`от ${SCENE_COMPONENT_MIN} до 24000`);
  });
  it('разбор: пустой и короткий компонент, битый JSON, отсутствующая сцена', () => {
    const empty = inspectScenes(m, pkg(A, { ...B, component: '' }));
    expect(empty.valid.map((s) => s.id)).toEqual([A.id]); expect(empty.badIds).toEqual([B.id]); expect(empty.problems.join()).toMatch(/component/);
    const short = inspectScenes(m, pkg(A, { ...B, component: 'export default () => null' }));
    expect(short.badIds).toEqual([B.id]);
    expect(inspectScenes(m, '{"scenes":[{"id":"a"').fatal).toMatch(/JSON/);
    expect(inspectScenes(m, '{"x":1}').fatal).toMatch(/scenes/);
    const mid = { ...A, id: 'mid', startSec: 4, durationSec: 2 };
    const gap = inspectScenes(m, pkg({ ...A, durationSec: 2 }, mid));
    expect(gap.problems.join()).toMatch(/отсутствует сцена на отрезке 2\.00–4\.00/);
    expect(coverageProblems(m, [A, B])).toEqual([]);
    const ok = inspectScenes(m, pkg(A, B)); expect(ok.problems).toEqual([]); expect(ok.valid).toHaveLength(2);
  });
});

describe('CF-09.8: исправление некорректного ответа режиссёра', () => {
  it.each([
    ['пустой компонент', pkg(A, { ...B, component: '' })],
    ['короткий компонент', pkg(A, { ...B, component: 'x'.repeat(10) })],
    ['отсутствующая сцена', pkg({ ...A, durationSec: 2 }, { ...B, id: 'tail', startSec: 4, durationSec: 2 })],
  ])('%s: принятые сцены не генерируются повторно, исправляется только недостающая; план сохранён', async (_n, bad) => {
    const r = rig({ director: [bad], repair: [pkg(B)] });
    const res = await r.flow().generate();
    expect(r.ops).toEqual(['cf09.plan', 'cf09.director', 'cf09.repair1', 'cf09.plancheck']);
    expect(res.state.scenes.map((s) => s.id).sort()).toEqual(_n === 'отсутствующая сцена' ? [A.id, 'parts', 'tail'].sort() : [A.id, B.id].sort());
    expect(res.state.plan).toBeTruthy(); expect(res.state.status).toBe('awaiting_render');
    expect(r.inputs[2]).toMatch(/Уже приняты/); expect(r.inputs[2]).toMatch(/component|отсутствует/);
    expect(r.inputs[2]).not.toContain(A.component.slice(40, 120)); // принятый код не пересылается
    expect(res.state.spentRub).toBeCloseTo(0.2 + 0.03 + 0.03 + 0.1, 5); // расходы суммируются
    expect(res.packagePath).toBeTruthy();
    r.done();
  });
  it('повреждённый JSON → полный повтор по тому же плану (одна дополнительная попытка)', async () => {
    const r = rig({ director: ['{"scenes":[{"id":"hook",'], repair: [pkg(A, B)] });
    const res = await r.flow().generate();
    expect(r.ops).toEqual(['cf09.plan', 'cf09.director', 'cf09.repair1', 'cf09.plancheck']);
    expect(r.inputs[2]).toMatch(/корректным JSON/); expect(r.inputs[2]).toMatch(/полный пакет/);
    expect(res.state.scenes).toHaveLength(2);
    r.done();
  });
  it('не более двух дополнительных попыток; затем остановка с сохранённым планом и принятыми сценами', async () => {
    const r = rig({ director: [pkg({ ...A, durationSec: 2 }, { ...B, id: 'tail', startSec: 4, durationSec: 2 })], repair: [pkg(A), pkg(A)] });
    const res = await r.flow().generate();
    expect(r.ops.filter((o) => o.includes('repair'))).toEqual(['cf09.repair1', 'cf09.repair2']);
    expect(res.state.status).toBe('stopped'); expect(res.state.plan).toBeTruthy();
    expect(res.state.draft?.valid.map((s) => s.id)).toEqual([A.id, 'tail']);
    expect(resumeBlocker(res.state)).toBeUndefined();
    r.done();
  });
  it('исчерпание бюджета: исправляющий запрос не отправляется, расход не растёт, резерв не тронут', async () => {
    const r = rig({ director: [pkg({ ...A, durationSec: 2 }, { ...B, id: 'tail', startSec: 4, durationSec: 2 })], repair: [], cost: 8.6 }); // 0.2 + 8.6 → остаток меньше стоимости худшего случая плюс резерв
    const res = await r.flow().generate();
    expect(res.state.status).toBe('stopped');
    expect(res.state.stoppedBecause).toMatch(/бюджет/);
    expect(r.ops.filter((o) => o.includes('repair'))).toEqual([]);
    expect(res.state.spentRub).toBeCloseTo(8.8, 5); // расход не вырос сверх оплаченного
    expect(res.state.spentRub).toBeLessThan(9);
    expect(resumeBlocker(res.state)).toBeDefined(); // бюджетная остановка не считается восстановимой
    r.done();
  });
});

describe('CF-09.8: /cf09resume — продолжение без сброса бюджета', () => {
  it('p29: остановка после ошибки → продолжение сохраняет 0,23 ₽, историю, тариф; не новая попытка; квота учитывает только прирост', async () => {
    // имитируем p29: план создан, ответ режиссёра не разобран, оплачено 0,23 ₽
    const r = rig({ director: ['не json'], repair: ['тоже не json', 'и это не json'], cost: 0.015 });
    const first = await r.flow().generate();
    expect(first.state.status).toBe('stopped');
    const spent0 = first.state.spentRub;
    const tier0 = first.state.tier;
    expect(tier0).toBe('standard');
    const quota = new AttemptQuota(path.join(r.root, 'q'), 'owner');
    quota.recordStart('p29-luna');
    const sent: string[] = []; const notes: string[] = [];
    const deps = { autoExperimental: true, quota, sendPackage: async (_i: string, f: string) => { sent.push(f); }, notify: async (t: string) => { notes.push(t); }, deliver: async () => undefined };
    await afterStep(deps, 'p29-luna', r.flow(), first);
    const attempts0 = quota.usage().attempts;
    // перезапуск процесса: новый экземпляр читает state.json
    const rq = [pkg(A, B)];
    const llm2: Llm = { async generate(c) { r.ops.push(c.operation); if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 }; return { text: rq.shift()!, costRub: 0.015 }; } };
    const f2 = r.flow(llm2);
    const res = await f2.resume();
    expect(r.ops.slice(-2)).toEqual(['cf09.resume1.repair1', 'cf09.plancheck']);
    expect(res.state.spentRub).toBeCloseTo(spent0 + 0.015 + 0.1, 5); // прежние траты не сброшены
    expect(res.state.calls.length).toBeGreaterThan(first.state.calls.length);
    expect(res.state.tier).toBe('standard'); expect(res.state.plan).toEqual(first.state.plan);
    expect(res.state.history.some((h) => /продолжение #1/.test(h.note ?? ''))).toBe(true);
    expect(res.state.status).toBe('awaiting_render'); expect(res.state.scenes).toHaveLength(2);
    // передача исполнителю (автоматически)
    const ex = new ExecExchange(path.join(r.root, 'ex'));
    await afterStep({ ...deps, sendPackage: async (_i, f) => { ex.enqueue(f); } }, 'p29-luna', f2, res);
    expect(ex.status().queued).toBeGreaterThanOrEqual(1);
    expect(quota.usage().attempts).toBe(attempts0); // продолжение не новая попытка
    expect(existsRaw(r.dir)).toBe(true);
    // повторное продолжение невозможно: сцены уже есть
    await expect(f2.resume()).rejects.toThrow(/сцены уже созданы|статус/);
    r.done();
  });
  it('перезапуск во время запроса: худший случай засчитан, продолжение возможно и бюджет не сбрасывается', async () => {
    const r = rig({ director: ['x'], repair: [] });
    // имитация падения процесса внутри платного запроса исправления: в state.json остался inflight и принятая часть
    const first = await r.flow().generate(); // два исправления не подготовлены → остановка
    expect(first.state.status).toBe('stopped');
    const f = path.join(r.dir, 'remote', 'state.json');
    const raw = JSON.parse(readFileSync(f, 'utf8'));
    raw.inflight = { op: 'cf09.repair1', worstRub: 0.5, at: new Date().toISOString() }; raw.status = 'awaiting_render'; delete raw.stoppedBecause; raw.resumable = false;
    (await import('node:fs')).writeFileSync(f, JSON.stringify(raw));
    const loaded = r.flow().load()!;
    expect(loaded.spentRub).toBeCloseTo(first.state.spentRub + 0.5, 5);
    expect(loaded.inflight).toBeUndefined();
    expect(loaded.status).toBe('stopped'); expect(loaded.stoppedBecause).toMatch(/прервана/);
    expect(resumeBlocker(loaded)).toBeUndefined();
    const llm2: Llm = { async generate(c) { return c.operation.includes('repair') ? { text: pkg(A, B), costRub: 0.02 } : { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 }; } };
    const res = await r.flow(llm2).resume();
    expect(res.state.scenes).toHaveLength(2);
    expect(res.state.spentRub).toBeCloseTo(loaded.spentRub + 0.02 + 0.1, 5);
    r.done();
  });
  it('нельзя продолжить успешный или несвязанный эксперимент', async () => {
    const r = rig({ director: [pkg(A, B)], repair: [] });
    const ok = await r.flow().generate();
    await expect(r.flow().resume()).rejects.toThrow(/продолжение невозможно/);
    expect(resumeBlocker({ ...ok.state, status: 'stopped', scenes: [], stoppedBecause: 'рендер не удался' })).toMatch(/не связана/);
    r.done();
  });
});

function existsRaw(p: string): boolean { try { readFileSync(path.join(p, 'remote', 'state.json')); return true; } catch { return false; } }

describe('CF-09.8: исправление кода сцен (AST) с некорректным ответом редактора', () => {
  it('ошибка кода → редактор вернул короткий компонент → исправляющий запрос с конкретной ошибкой → сцена принята; AST-проверка не ослаблена', async () => {
    const evil = { ...B, component: `import fs from 'fs';\n${B.component}` };
    const ops: string[] = []; const inputs: string[] = [];
    const answers: Record<string, string> = { 'cf09.fix1': pkg({ ...evil, component: 'oops' }), 'cf09.fix1.repair1': pkg(B) };
    const llm: Llm = { async generate(c) {
      ops.push(c.operation); inputs.push(String(c.input));
      if (c.operation === 'cf09.plan') return { text: JSON.stringify(mockPlanFor(m)), costRub: 0.2 };
      if (c.operation === 'cf09.director') return { text: pkg(A, evil), costRub: 0.05 };
      if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 };
      return { text: answers[c.operation]!, costRub: 0.05 };
    } };
    const root = mkdtempSync(path.join(os.tmpdir(), 'cf09rep-'));
    const dir = path.join(root, 'p29-luna');
    const res = await new RemoteFlow({ env, llm, dir, materials: m, materialsDir: dir, tier: 'standard', director: 'native_aux' }).generate();
    expect(ops).toEqual(['cf09.plan', 'cf09.director', 'cf09.fix1', 'cf09.fix1.repair1', 'cf09.plancheck']);
    expect(inputs[3]).toMatch(/структуры/);
    expect(res.state.scenes.find((s) => s.id === B.id)!.component).not.toContain("from 'fs'");
    expect(res.state.iterations).toBe(1); // исправление кода — одна итерация редактора
    rmSync(root, { recursive: true, force: true });
  });
});
