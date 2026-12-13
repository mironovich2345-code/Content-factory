import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dockerArgs, runOnce } from '../src/gptnative/agent.js';
import { measureLoudness, muxNormalized } from '../src/gptnative/audio.js';
import { ExecExchange, handleExec } from '../src/gptnative/exchange.js';
import { UniversePackSchema, svgProblems } from '../src/gptnative/library.js';
import { planProblems, subtitleBand } from '../src/gptnative/planlint.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow, summarize, type RemoteState } from '../src/gptnative/remote.js';
import { universeOf } from '../src/gptnative/universe.js';
import { validateComponent } from '../src/gptnative/validate.js';
import { writeWorkspace } from '../src/gptnative/workspace.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const tmpd = (p = 'cf09c-') => mkdtempSync(path.join(os.tmpdir(), p));
const flowDir = () => { const d = path.join(tmpd(), 'p34-luna'); mkdirSync(d, { recursive: true }); return d; };
const sc0 = MOCK_PACKAGE.scenes[0]!;

function fake(cost: number, script: Record<string, (n: number) => string>) {
  const calls: LlmCall[] = []; const counts: Record<string, number> = {};
  const llm: Llm = { async generate(c) { calls.push(c); const k = c.operation.replace(/\.(stills|final)$/, '').replace(/\d+$/, ''); counts[k] = (counts[k] ?? 0) + 1; const f = script[k]; if (!f) throw new Error(`нет ответа ${c.operation}`); return { text: f(counts[k]!), costRub: cost }; } };
  return { llm, calls };
}
const okScript = { 'cf09.plan': () => JSON.stringify(mockPlanFor(MOCK_MATERIALS)), 'cf09.director': () => JSON.stringify(MOCK_PACKAGE), 'cf09.plancheck': () => JSON.stringify({ score: 90, mismatches: [] }), 'cf09.critic': () => JSON.stringify({ score: 95, verdict: 'accept', defects: [], summary: '' }), 'cf09.fix': () => JSON.stringify({ scenes: [MOCK_PACKAGE.scenes[0]] }) };

describe('CF-09.6: коммерческие потолки попытки', () => {
  it('Standard 15 ₽ (GPT 9 + прочее 6) и Pro 25 ₽ (GPT 18 + прочее 7), запросы за потолок не отправляются', async () => {
    const f = fake(4.5, okScript);
    const r = await new RemoteFlow({ env, llm: f.llm, dir: flowDir(), materials: MOCK_MATERIALS, materialsDir: '.', tier: 'standard' }).generate();
    expect(r.state.tier).toBe('standard');
    expect(f.calls.map((c) => c.operation)).toEqual(['cf09.plan', 'cf09.director']); // проверка плана (≥ резерва) не отправлена
    expect(r.state.spentRub).toBe(9);
    expect(r.message).toMatch(/из 9 ₽/);
    const g = fake(0.1, okScript);
    const p = await new RemoteFlow({ env, llm: g.llm, dir: flowDir(), materials: MOCK_MATERIALS, materialsDir: '.', tier: 'pro' }).generate();
    expect(p.message).toMatch(/из 18 ₽/);
    expect(summarize(p.state)).toMatch(/Pro \(18 ₽; всего 25/);
  });
});

describe('CF-09.6: разнообразие кадров, камера, субтитры', () => {
  const item = (i: number, o: object = {}) => ({ lineId: `l${i}`, action: 'a', objects: [], example: 'e', composition: 'c', startSec: i, endSec: i + 1, ...o });
  it('локальная проверка плана ловит одинаковую крупность, статичную камеру, отсутствие взаимодействия и пересечение с субтитрами', () => {
    const bad = { items: [1, 2, 3, 4, 5, 6].map((i) => item(i, { shot: 'medium', camera: 'static', interaction: '', focusY: 1500, subtitlePos: 'bottom' })) };
    const t = planProblems(bad).map((x) => x.problem).join('|');
    expect(t).toMatch(/вид\(а\) крупности/); expect(t).toMatch(/три кадра подряд/); expect(t).toMatch(/камеры/); expect(t).toMatch(/взаимодействует/); expect(t).toMatch(/зоной субтитров/);
    const shots = ['wide', 'medium', 'close', 'medium', 'wide', 'close'] as const;
    const good = { items: [1, 2, 3, 4, 5, 6].map((i) => item(i, { shot: shots[i - 1], camera: i % 2 ? 'push' : 'static', interaction: 'берёт письмо', focusY: 800, subtitlePos: 'bottom' })) };
    expect(planProblems(good)).toEqual([]);
    expect(subtitleBand('bottom').y1).toBeGreaterThan(1500);
    expect(subtitleBand('top').y0).toBeLessThan(300);
  });
  it('нарушение найдено бесплатно до рендера и уходит в правку сцены', async () => {
    const conflict = { items: mockPlanFor(MOCK_MATERIALS).items.map((i) => ({ ...i, shot: 'wide', camera: 'static', interaction: 'берёт', focusY: 1500, subtitlePos: 'bottom' })) };
    const f = fake(0.1, { ...okScript, 'cf09.plan': () => JSON.stringify(conflict) });
    const r = await new RemoteFlow({ env, llm: f.llm, dir: flowDir(), materials: MOCK_MATERIALS, materialsDir: '.', tier: 'standard' }).generate();
    expect(f.calls.map((c) => c.operation)).toContain('cf09.fix1');
    expect(f.calls.find((c) => c.operation === 'cf09.fix1')!.input).toMatch(/пересекается с зоной субтитров/);
    expect(r.state.iterations).toBe(1);
  });
  it('камера и собственная графика разрешены валидатору; код по-прежнему проверяется', () => {
    const code = "import React from 'react';\nimport { Stage, Camera, Asset, Gennady } from '@cf/kit';\nexport default function Scene() { return (<Stage><Camera zoom0={1} zoom1={1.4} x1={600}><Gennady /><Asset id=\"box\" x={10} y={20} /></Camera></Stage>); }";
    expect(validateComponent(code)).toEqual({ ok: true, errors: [] });
    expect(validateComponent(code.replace('<Asset', '<img src="x"/><Asset')).ok).toBe(false);
  });
});

describe('CF-09.6: откат — оценка принадлежит версии сцен', () => {
  it('дефекты худшей версии не применяются к лучшей; запись отката не получает чужую оценку; сводка показывает лучшую', async () => {
    const dir = flowDir();
    const d1 = { sceneId: sc0.id, at: 1, severity: 'major', problem: 'ДЕФЕКТ-ЛУЧШЕЙ-ВЕРСИИ', fix: 'x' };
    const d2 = { sceneId: sc0.id, at: 1, severity: 'major', problem: 'ДЕФЕКТ-ХУДШЕЙ-ВЕРСИИ', fix: 'y' };
    const f = fake(0.1, { ...okScript, 'cf09.critic': (n) => JSON.stringify(n === 1 ? { score: 80, verdict: 'rework', defects: [d1], summary: '' } : { score: 70, verdict: 'rework', defects: [d2], summary: '' }) });
    const flow = new RemoteFlow({ env, llm: f.llm, dir, materials: MOCK_MATERIALS, materialsDir: '.', tier: 'standard' });
    const framesFor = (s: RemoteState) => { const d = path.join(dir, `fr${s.version}`); mkdirSync(path.join(d, 'frames'), { recursive: true }); writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: s.id, version: s.version, want: s.want, ok: true })); for (const x of s.frames) writeFileSync(path.join(d, 'frames', `${x.name}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9])); execFileSync('tar', ['-czf', `${d}.tgz`, '-C', d, 'manifest.json', 'frames']); return `${d}.tgz`; };
    const g = await flow.generate();
    const i1 = await flow.ingest(framesFor(g.state));
    const i2 = await flow.ingest(framesFor(i1.state));
    const fix2 = f.calls.filter((c) => c.operation.startsWith('cf09.fix')).at(-1)!;
    expect(fix2.input).toContain('ДЕФЕКТ-ЛУЧШЕЙ-ВЕРСИИ');
    expect(fix2.input).not.toContain('ДЕФЕКТ-ХУДШЕЙ-ВЕРСИИ');
    const rb = i2.state.history.find((h) => h.restoredFrom === 1)!;
    expect(rb).toMatchObject({ restoredFrom: 1, sceneOf: 1 });
    expect(rb.score).toBeUndefined();
    expect(i2.state.history.find((h) => h.v === 2 && h.score !== undefined)).toMatchObject({ score: 70, sceneOf: 2 });
    expect(summarize(i2.state)).toMatch(/ЛУЧШЕЙ версии сцен: 80 \(сцены v1/);
  });
});

describe('CF-09.6: нормализация громкости −14 LUFS с ограничением пиков', () => {
  const mk = (vol: string) => {
    const d = tmpd('cf09a-');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=10:r=30', '-pix_fmt', 'yuv420p', path.join(d, 'v.mp4')]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=10:sample_rate=24000', '-f', 'lavfi', '-i', 'sine=f=330:d=10:sample_rate=24000', '-filter_complex', `amix=inputs=2,volume=${vol}`, path.join(d, 'a.wav')]);
    return d;
  };
  it('реальная речь (пиковый сигнал) тоже приходит к −14 LUFS, пик ниже −1 дБ', async () => {
    const d = tmpd('cf09a-');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=12:r=30', '-pix_fmt', 'yuv420p', path.join(d, 'v.mp4')]);
    execFileSync('espeak-ng', ['-v', 'ru', '-s', '140', '-w', path.join(d, 'r.wav'), 'Пришло письмо: срочно подтвердите пароль. Сначала посмотрите на адрес отправителя. Если домен странный, это почти всегда обман.']);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(d, 'r.wav'), '-af', 'volume=0.4', '-ar', '48000', '-ac', '1', path.join(d, 'a.wav')]);
    await muxNormalized(path.join(d, 'v.mp4'), path.join(d, 'a.wav'), path.join(d, 'o.mp4'));
    const m = await measureLoudness(path.join(d, 'o.mp4'));
    expect(Math.abs(m.lufs - -14)).toBeLessThan(1);
    expect(m.truePeakDb).toBeLessThanOrEqual(-1);
  }, 60_000);
  for (const vol of ['0.05', '4.0']) {
    it(`громкость близка к −14 LUFS, пик ниже −1 дБ (исходная дорожка ×${vol})`, async () => {
      const d = mk(vol);
      await muxNormalized(path.join(d, 'v.mp4'), path.join(d, 'a.wav'), path.join(d, 'o.mp4'));
      const m = await measureLoudness(path.join(d, 'o.mp4'));
      expect(Math.abs(m.lufs - -14)).toBeLessThan(1.2);
      expect(m.truePeakDb).toBeLessThanOrEqual(-1);
    }, 60_000);
  }
});

describe('CF-09.6: автоматический обмен Railway ↔ изолированный исполнитель', () => {
  const TOKEN = 'x'.repeat(40);
  const pkg = () => { const d = tmpd('cf09x-'); const f = path.join(d, 'cf09-scenes-p34-luna-v1-stills.tgz'); writeFileSync(f, Buffer.from('пакет')); return f; };
  const res = (name: string) => { const d = tmpd('cf09r-'); writeFileSync(path.join(d, 'a'), 'frames'); const f = path.join(d, name); execFileSync('tar', ['-czf', f, '-C', d, 'a']); return f; };

  it('без токена обмен выключен; чужой токен отклоняется; результат привязан к заданию и принимается один раз', async () => {
    const off = new ExecExchange(tmpd(), undefined);
    expect(await handleExec(off, { method: 'GET', path: '/cf09/exec/next', authorization: 'Bearer anything' })).toMatchObject({ status: 401 });
    const x = new ExecExchange(tmpd(), TOKEN);
    const got: string[] = [];
    x.onResult(({ id }) => { got.push(id); });
    x.enqueue(pkg());
    expect(await handleExec(x, { method: 'GET', path: '/cf09/exec/next', authorization: 'Bearer wrong' })).toMatchObject({ status: 401 });
    const auth = `Bearer ${TOKEN}`;
    const job = (await handleExec(x, { method: 'GET', path: '/cf09/exec/next', authorization: auth }))!.json as { jobId: string; sig: string };
    expect((await handleExec(x, { method: 'GET', path: '/cf09/exec/next', authorization: auth }))!.status).toBe(204); // аренда
    const file = res('cf09-frames-p34-luna-v1-stills.tgz');
    const body = readFileSync(file);
    expect((await handleExec(x, { method: 'POST', path: `/cf09/exec/result/${job.jobId}`, authorization: auth, sig: 'bad', filename: 'cf09-frames-p34-luna-v1-stills.tgz', body }))!.status).toBe(400);
    expect((await handleExec(x, { method: 'POST', path: `/cf09/exec/result/${job.jobId}`, authorization: auth, sig: job.sig, filename: 'cf09-frames-p34-luna-v2-stills.tgz', body }))!.status).toBe(400);
    expect((await handleExec(x, { method: 'POST', path: `/cf09/exec/result/${job.jobId}`, authorization: auth, sig: job.sig, filename: 'cf09-frames-p34-luna-v1-stills.tgz', body: Buffer.from('не gzip, но длинный текст') }))!.status).toBe(400);
    expect((await handleExec(x, { method: 'POST', path: `/cf09/exec/result/${job.jobId}`, authorization: auth, sig: job.sig, filename: 'cf09-frames-p34-luna-v1-stills.tgz', body }))!.status).toBe(200);
    expect(got).toEqual(['p34-luna']);
    expect((await handleExec(x, { method: 'POST', path: `/cf09/exec/result/${job.jobId}`, authorization: auth, sig: job.sig, filename: 'cf09-frames-p34-luna-v1-stills.tgz', body }))!.status).toBe(400); // повтор
  });

  it('агент: забирает пакет, проверяет контрольную сумму, запускает контейнер без сети и секретов, возвращает кадры', async () => {
    const x = new ExecExchange(tmpd(), TOKEN);
    const got: string[] = [];
    x.onResult(({ resultFile }) => { got.push(resultFile); });
    x.enqueue(pkg());
    const fetchFn = (async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: Buffer }) => {
      const u = new URL(url);
      const r = await handleExec(x, { method: init?.method ?? 'GET', path: u.pathname, authorization: init?.headers?.authorization, sig: init?.headers?.['x-job-sig'], filename: init?.headers?.['x-filename'], body: init?.body });
      if (!r) return new Response('', { status: 404 });
      if (r.file) return new Response(readFileSync(r.file), { status: 200 });
      return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status });
    }) as unknown as typeof fetch;
    let ran = 0;
    const out = await runOnce({ baseUrl: 'http://x', token: TOKEN, image: 'cf-exec', fetchFn, container: async (_p, o) => { ran++; writeFileSync(path.join(o, 'cf09-frames-p34-luna-v1-stills.tgz'), readFileSync(res('cf09-frames-p34-luna-v1-stills.tgz'))); } });
    expect(out).toBe('done'); expect(ran).toBe(1); expect(got).toHaveLength(1);
    expect(await runOnce({ baseUrl: 'http://x', token: TOKEN, image: 'cf-exec', fetchFn })).toBe('idle');
    const a = dockerArgs('cf-exec', '/p.tgz', '/o').join(' ');
    expect(a).toMatch(/--network none/); expect(a).toMatch(/--read-only/); expect(a).toMatch(/--cap-drop ALL/); expect(a).not.toMatch(/TOKEN|CF09_EXEC_/);
  });
});

describe('CF-09.6: универсальная библиотека вселенной (данные вместо кода)', () => {
  const pack = { schema: 'cf-universe/1', id: 'acme', brief: 'вертикальных мультфильмов с роботом Риком для клиентов Acme', criticBrief: 'мультфильмов с роботом Риком', hero: 'rick',
    characters: [{ id: 'rick', label: 'Рик', kind: 'builtin', builtin: 'gennady', description: 'робот-консультант' }],
    props: [{ id: 'box', label: 'Коробка', kind: 'svg', svg: '<g><rect x="0" y="0" width="100" height="80" fill="#c96"/><text x="10" y="40" font-size="20">ACME</text></g>', width: 100, height: 80 }, { id: 'pc', label: 'Ноутбук', kind: 'builtin', builtin: 'laptop' }],
    locations: [{ id: 'hall', label: 'Холл', kind: 'builtin', builtin: 'openOffice' }] };
  it('новая вселенная добавляется одним JSON: документация, рендер-ресурсы и инструкции строятся из данных', () => {
    const p = UniversePackSchema.parse(pack);
    const m = { ...MOCK_MATERIALS, universe: 'acme', library: pack };
    const u = universeOf(m);
    expect(u.id).toBe('acme'); expect(u.kitDocs).toMatch(/Рик/); expect(u.kitDocs).toMatch(/<Asset id="box"/); expect(u.kitDocs).toMatch(/Camera/);
    const wd = tmpd('cf09w-');
    writeWorkspace(wd, m as never, MOCK_PACKAGE.scenes as never);
    expect(readFileSync(path.join(wd, 'scenes.tsx'), 'utf8')).toContain('"box":{"svg":"<g><rect');
    expect(p.props).toHaveLength(2);
  });
  it('небезопасная или неверная библиотека отклоняется', () => {
    const bad = (svg: string) => UniversePackSchema.safeParse({ ...pack, props: [{ id: 'x', label: 'x', kind: 'svg', svg, width: 10, height: 10 }] }).success;
    expect(bad('<g><rect width="1" height="1"/></g>')).toBe(true);
    for (const s of ['<script>alert(1)</script>', '<g onclick="x()"><rect/></g>', '<image href="http://a/b.png"/>', '<rect style="fill:red"/>', '<rect fill="url(http://x)"/>', '<g><a href="x"/></g>', '<!-- c --><g/>', '<foreignObject/>']) expect(bad(s), s).toBe(false);
    expect(svgProblems('<use href="#a"/>')).toBeTruthy();
    expect(UniversePackSchema.safeParse({ ...pack, hero: 'nobody' }).success).toBe(false);
    expect(UniversePackSchema.safeParse({ ...pack, characters: [{ ...pack.characters[0], builtin: 'неизвестный' }] }).success).toBe(false);
    expect(UniversePackSchema.safeParse({ ...pack, props: [{ ...pack.props[1]!, id: 'rick' }] }).success).toBe(false);
  });
});
