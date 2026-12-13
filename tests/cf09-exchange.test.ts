import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExecExchange } from '../src/gptnative/exchange.js';
import { DirUniverseProvider, attachLibrary } from '../src/gptnative/library.js';
import { afterStep } from '../src/gptnative/loop.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow, assertPublishable, type RemoteState } from '../src/gptnative/remote.js';
import { universeOf } from '../src/gptnative/universe.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { PILOT_LIBRARY } from './fixtures/cf09Pilot.js';
import { testEnv } from './helpers.js';

const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'cf09x-'));
const flowDir = () => { const d = path.join(tmp(), 'p88-luna'); mkdirSync(d, { recursive: true }); return d; };

function llmOf(critic: () => string): { llm: Llm; calls: LlmCall[] } {
  const calls: LlmCall[] = [];
  return { calls, llm: { async generate(c) {
    calls.push(c);
    const text = c.operation === 'cf09.plan' ? JSON.stringify(mockPlanFor(MOCK_MATERIALS)) : c.operation === 'cf09.director' ? JSON.stringify(MOCK_PACKAGE) : c.operation === 'cf09.plancheck' ? JSON.stringify({ score: 90, mismatches: [] }) : c.operation.startsWith('cf09.critic') ? critic() : JSON.stringify({ scenes: [MOCK_PACKAGE.scenes[0]] });
    return { text, costRub: 0.2 };
  } } };
}
/** Результат исполнителя: кадры (+ видео) с манифестом, как возвращает executor. */
function result(dir: string, s: RemoteState, o: { video?: Buffer; sha?: string } = {}) {
  const d = path.join(dir, `res-${s.version}-${s.want}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(path.join(d, 'frames'), { recursive: true });
  for (const f of s.frames) writeFileSync(path.join(d, 'frames', `${f.name}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const entries = ['manifest.json', 'frames'];
  if (o.video) { writeFileSync(path.join(d, 'video.mp4'), o.video); entries.push('video.mp4'); }
  writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: s.id, version: s.version, want: s.want, ok: true, renderSec: 60, ...(o.video ? { videoSha256: o.sha ?? createHash('sha256').update(o.video).digest('hex'), videoBytes: o.video.length } : {}) }));
  const out = `${d}.tgz`;
  execFileSync('tar', ['-czf', out, '-C', d, ...entries]);
  return out;
}
const accept = () => JSON.stringify({ score: 95, verdict: 'accept', defects: [], summary: '' });
const mk = (llm: Llm, dir: string) => new RemoteFlow({ env, llm, dir, materials: MOCK_MATERIALS, materialsDir: dir, tier: 'standard' });

describe('CF-09.7: итоговое видео, дедупликация и защита от повторной оплаты', () => {
  it('контрольная сумма MP4 привязана к результату QC; повторный результат не оплачивается второй раз; прочие расходы считаются', async () => {
    const dir = flowDir(); const f = llmOf(accept); const flow = mk(f.llm, dir);
    const g = await flow.generate();
    const i1 = await flow.ingest(result(dir, g.state)); // кадры допущены → итоговый рендер
    expect(i1.state.want).toBe('final');
    const video = Buffer.from('MP4-ДАННЫЕ-ТЕСТ');
    const r = result(dir, i1.state, { video });
    const i2 = await flow.ingest(r);
    expect(i2.state.status).toBe('accepted');
    expect(i2.state.video).toMatchObject({ sha256: createHash('sha256').update(video).digest('hex'), qcScore: 95, experimental: false });
    expect(i2.state.video!.qcSha256).toBe(i2.state.video!.sha256);
    expect(readFileSync(i2.state.video!.file).equals(video)).toBe(true);
    expect(i2.state.infraRub).toBeCloseTo(0.2, 5); // 2 × 60 с × 0,1 ₽/мин
    const n = f.calls.length;
    const again = await flow.ingest(r); // тот же результат ещё раз (повторная сдача/сбой Railway)
    expect(again.message).toMatch(/уже обработан/);
    expect(f.calls.length).toBe(n);
    expect(again.state.spentRub).toBe(i2.state.spentRub);
  });

  it('подмена видео (сумма не совпала) отвергается без оплаты QC; видео обязательно на итоговом этапе', async () => {
    const dir = flowDir(); const f = llmOf(accept); const flow = mk(f.llm, dir);
    const g = await flow.generate();
    const i1 = await flow.ingest(result(dir, g.state));
    const n = f.calls.length;
    const bad = await flow.ingest(result(dir, i1.state, { video: Buffer.from('X'), sha: 'a'.repeat(64) }));
    expect(bad.state.status).toBe('stopped'); expect(bad.message).toMatch(/контрольная сумма/);
    expect(f.calls.length).toBe(n);
    const dir2 = flowDir(); const f2 = llmOf(accept); const flow2 = mk(f2.llm, dir2);
    const i = await flow2.ingest(result(dir2, (await flow2.generate()).state));
    const none = await flow2.ingest(result(dir2, i.state));
    expect(none.message).toMatch(/не вернул итоговый MP4/);
  });

  it('недопуск QC → автоматически бесплатный экспериментальный MP4 лучшей версии → доставка с пометкой; публикация запрещена; расход не растёт', async () => {
    const dir = flowDir();
    const defect = { sceneId: MOCK_PACKAGE.scenes[0]!.id, at: 1, severity: 'major', problem: 'пример не раскрыт', fix: 'x' };
    const f = llmOf(() => JSON.stringify({ score: 60, verdict: 'rework', defects: [defect], summary: '' }));
    const flow = mk(f.llm, dir);
    const delivered: string[] = []; const queued: string[] = [];
    const loop = { autoExperimental: true, sendPackage: async (_i: string, p: string) => { queued.push(p); }, notify: async () => {}, deliver: async (_f: string, c: string) => { delivered.push(c); } };
    let r = await flow.generate();
    await afterStep(loop, 'p88-luna', flow, r);
    for (let k = 0; k < 4 && flow.load()!.status === 'awaiting_render'; k++) { r = await flow.ingest(result(dir, flow.load()!)); await afterStep(loop, 'p88-luna', flow, r); }
    let st = flow.load()!;
    expect(st.status).toBe('experimental'); // две доработки исчерпаны → бесплатный экспериментальный итог в очереди
    expect(st.iterations).toBe(2);
    const spent = st.spentRub;
    r = await flow.ingest(result(dir, st, { video: Buffer.from('EXP') }));
    await afterStep(loop, 'p88-luna', flow, r);
    st = flow.load()!;
    expect(st).toMatchObject({ status: 'experimental_ready', publishable: false, spentRub: spent });
    expect(delivered.join()).toMatch(/ЭКСПЕРИМЕНТАЛЬНЫЙ.*Публикация запрещена/);
    expect(() => assertPublishable(st)).toThrow(/запрещена/);
    expect(st.spentRub).toBeLessThanOrEqual(9);
  });
});

describe('CF-09.7: надёжность очереди обмена', () => {
  const pkg = () => { const d = tmp(); mkdirSync(path.join(d, 's')); writeFileSync(path.join(d, 's', 'a'), 'x'); const f = path.join(d, 'cf09-scenes-p5-luna-v1-stills.tgz'); execFileSync('tar', ['-czf', f, '-C', path.join(d, 's'), 'a']); return f; };
  const res = (n = 'cf09-frames-p5-luna-v1-stills.tgz') => { const d = tmp(); writeFileSync(path.join(d, 'a'), 'frames'); const f = path.join(d, n); execFileSync('tar', ['-czf', f, '-C', d, 'a']); return readFileSync(f); };

  it('не отмечается выполненным до успешной обработки; сбой → повтор после перезапуска; повторная сдача не обрабатывается дважды', async () => {
    const dir = path.join(tmp(), 'x');
    let ex = new ExecExchange(dir); const { token } = ex.issueToken();
    expect(ex.authorize(`Bearer ${token}`)).toBe(true);
    ex.enqueue(pkg());
    const j = ex.claim('w')!;
    let fail = true; const done: string[] = [];
    ex.onResult(async ({ id }) => { if (fail) throw new Error('Railway упал'); done.push(id); });
    expect((await ex.complete(j.jobId, j.sig, 'cf09-frames-p5-luna-v1-stills.tgz', res())).ok).toBe(true);
    expect(ex.status().awaitingProcessing).toBe(1); expect(ex.status().done).toBe(0);
    expect((await ex.complete(j.jobId, j.sig, 'cf09-frames-p5-luna-v1-stills.tgz', res())).ok).toBe(true); // дубль не запускает обработку заново
    // «перезапуск»: новый экземпляр читает диск, токен действует, результат обработан после восстановления
    ex = new ExecExchange(dir); expect(ex.authorize(`Bearer ${token}`)).toBe(true);
    ex.onResult(async ({ id }) => { if (fail) throw new Error('ещё сбой'); done.push(id); });
    fail = false;
    expect((await ex.sweep()).reprocessed).toBe(1);
    expect(done).toEqual(['p5-luna']); expect(ex.status().done).toBe(1);
    expect((await ex.sweep()).reprocessed).toBe(0);
  });

  it('постоянный сбой обработки: после 5 попыток задание неудачно и владелец уведомлён; токен отзывается', async () => {
    const ex = new ExecExchange(path.join(tmp(), 'x')); ex.issueToken();
    ex.enqueue(pkg()); const j = ex.claim('w')!;
    const failed: string[] = [];
    ex.onFailed(({ reason }) => { failed.push(reason); });
    ex.onResult(async () => { throw new Error('вечный сбой'); });
    await ex.complete(j.jobId, j.sig, 'cf09-frames-p5-luna-v1-stills.tgz', res());
    for (let i = 0; i < 5; i++) await ex.sweep();
    expect(failed[0]).toMatch(/не обработан за 5 попыток/);
    const t = ex.issueToken('второй'); expect(ex.revokeToken(t.id)).toBe(true); expect(ex.authorize(`Bearer ${t.token}`)).toBe(false);
  });
});

describe('CF-09.7: версионированные библиотеки вселенных (интерфейс для CF-10)', () => {
  it('провайдер отдаёт версии; материалы привязываются к версии; несоответствие каталога и файла отвергается; поза и эмоция — в документации', () => {
    const root = tmp();
    for (const v of [1, 2]) { mkdirSync(path.join(root, 'mailguard', `v${v}`), { recursive: true }); writeFileSync(path.join(root, 'mailguard', `v${v}`, 'universe.json'), JSON.stringify({ ...PILOT_LIBRARY, version: v })); }
    const prov = new DirUniverseProvider(root);
    expect(prov.versions('mailguard')).toEqual([1, 2]);
    const latest = attachLibrary({ ...MOCK_MATERIALS }, prov, 'mailguard');
    expect(latest).toMatchObject({ universe: 'mailguard', universeVersion: 2 });
    const pinned = attachLibrary({ ...MOCK_MATERIALS }, prov, 'mailguard', 1);
    expect(pinned.universeVersion).toBe(1);
    const u = universeOf(pinned as never);
    expect(u.version).toBe(1); expect(u.kitDocs).toMatch(/версия 1/); expect(u.kitDocs).toMatch(/Позы.*Показывает/); expect(u.kitDocs).toMatch(/Эмоции.*Тревога/);
    expect(() => attachLibrary({ ...MOCK_MATERIALS }, prov, 'nobody')).toThrow(/не найдена/);
    writeFileSync(path.join(root, 'mailguard', 'v1', 'universe.json'), JSON.stringify({ ...PILOT_LIBRARY, version: 5 }));
    expect(() => prov.get('mailguard', 1)).toThrow(/не совпадают/);
    expect(prov.get('../etc')).toBeUndefined();
  });
});
