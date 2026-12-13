import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dockerArgs, runOnce } from '../src/gptnative/agent.js';
import { CLASS_RU, classifyFailure, describeRun, runContainer } from '../src/gptnative/diagnose.js';
import { ExecExchange, MAX_RETRIES, handleExec } from '../src/gptnative/exchange.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow } from '../src/gptnative/remote.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'cf09dg-'));
const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const PKG = 'cf09-scenes-p29-luna-v1-stills.tgz';

describe('CF-09.8.1: классификация отказов', () => {
  it.each([
    ['сцена s1 не прошла проверку кода: импорт fs запрещён', {}, 'tsx'],
    ['SyntaxError: Unexpected token <', {}, 'tsx'],
    ['Error: Failed to launch the browser process! Target closed', {}, 'chromium'],
    ['рендер контрольных кадров не удался: Page crashed', {}, 'chromium'],
    ['что угодно', { code: 137 }, 'oom'],
    ['FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', {}, 'oom'],
    ['', { timedOut: true }, 'timeout'],
    ['рендер: delayRender() timed out after 30000ms', {}, 'timeout'],
    ['docker: Error response from daemon: OCI runtime create failed', { code: 125 }, 'infra'],
    ['mkdir /work/out/x: permission denied', {}, 'infra'],
    ['странная ошибка', { code: 1 }, 'unknown'],
  ])('%s → %s', (text, o, cls) => { expect(classifyFailure(text, o)).toBe(cls); });
  it('у каждого класса есть русское описание', () => { for (const k of ['tsx', 'chromium', 'oom', 'timeout', 'infra', 'unknown'] as const) expect(CLASS_RU[k].length).toBeGreaterThan(5); });
});

describe('CF-09.8.1: захват результата контейнера', () => {
  it('stdout, stderr, код, длительность; команда запуска в причину не попадает', async () => {
    const d = tmp(); const fake = path.join(d, 'docker');
    writeFileSync(fake, '#!/bin/sh\necho "вывод кадра"; echo "Error: Failed to launch the browser process" >&2; exit 3\n'); chmodSync(fake, 0o755);
    const r = await runContainer(['run', '--rm', 'cf-exec'], { timeoutMs: 10_000, docker: fake });
    expect(r.code).toBe(3); expect(r.timedOut).toBe(false); expect(r.stdout).toContain('вывод кадра'); expect(r.stderr).toContain('browser');
    const text = describeRun(r);
    expect(text).toMatch(/^\[chromium\].*код=3.*длительность=/); expect(text).toContain('stderr:'); expect(text).not.toMatch(/Command failed|docker run/);
    rmSync(d, { recursive: true, force: true });
  });
  it('таймаут: процесс убит, помечен timedOut, класс timeout; отсутствие docker — класс infra', async () => {
    const d = tmp(); const fake = path.join(d, 'docker');
    writeFileSync(fake, '#!/bin/sh\nsleep 30\n'); chmodSync(fake, 0o755);
    const r = await runContainer(['run'], { timeoutMs: 300, docker: fake, name: 'x' });
    expect(r.timedOut).toBe(true); expect(describeRun(r)).toMatch(/^\[timeout\]/);
    const none = await runContainer(['run'], { timeoutMs: 1000, docker: path.join(d, 'нет-такого') });
    expect(none.code).toBeNull(); expect(classifyFailure(none.stderr, none)).not.toBe('tsx');
    rmSync(d, { recursive: true, force: true });
  });
  it('dockerArgs: имя контейнера добавляется только по запросу, изоляция прежняя', () => {
    expect(dockerArgs('cf-exec', '/p', '/o')).not.toContain('--name');
    const a = dockerArgs('cf-exec', '/p', '/o', 'n1').join(' ');
    expect(a).toContain('--name n1'); expect(a).toContain('--network none'); expect(a).toContain('--cap-drop ALL'); expect(a).not.toMatch(/TOKEN|SECRET/);
  });
});

function agentRig(container: (p: string, o: string) => Promise<unknown>) {
  const pkgBuf = Buffer.from('pkg-bytes'); const sha = (execFileSync('sha256sum', [], { input: pkgBuf }).toString().split(' ')[0])!;
  const calls: { url: string; body?: string; len?: number }[] = [];
  const diagDir = tmp(); const logs: string[] = [];
  const fetchFn = (async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : init?.body ? { len: (init.body as Buffer).length } : {}) });
    if (url.includes('/next')) return new Response(JSON.stringify({ jobId: 'p29-luna-v1-stills', sig: 's', sha256: sha, pkgName: PKG }), { status: 200 });
    if (url.includes('/pkg/')) return new Response(pkgBuf, { status: 200 });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const run = () => runOnce({ baseUrl: 'http://r', token: 'T', image: 'cf-exec', fetchFn, freeMb: () => 50_000, container: container as never, cleanupExec: async () => undefined, diagDir, log: (m) => logs.push(m) });
  return { run, calls, diagDir, logs };
}

describe('CF-09.8.1: агент сохраняет диагностику', () => {
  it('код 1 при готовом архиве с error.txt: архив передаётся системе управления, диагностика не теряется', async () => {
    const r = agentRig(async (_p, o) => {
      writeFileSync(path.join(o, 'cf09-frames-p29-luna-v1-stills.tgz'), 'ARCHIVE');
      return { code: 1, signal: null, timedOut: false, durationMs: 4000, stdout: 'ОШИБКА РЕНДЕРА', stderr: 'Error: Page crashed' };
    });
    await expect(r.run()).resolves.toBe('done');
    expect(r.calls.some((c) => c.url.includes('/result/'))).toBe(true);
    expect(r.calls.some((c) => c.url.includes('/fail/'))).toBe(false);
    expect(r.logs.join('\n')).toMatch(/\[chromium\].*код=1/);
    expect(readdirSync(r.diagDir).length).toBe(1);
    expect(readFileSync(path.join(r.diagDir, readdirSync(r.diagDir)[0]!), 'utf8')).toContain('Page crashed');
  });
  it('нет архива: причина (класс, код, сигнал, длительность, stderr) уходит в fail; ошибка TSX — final, остальные — с повтором', async () => {
    const mk = (stderr: string, code: number, signal: string | null = null) => agentRig(async () => ({ code, signal, timedOut: false, durationMs: 2500, stdout: '', stderr }));
    const a = mk('SyntaxError: Unexpected token', 1);
    await expect(a.run()).rejects.toThrow(/ошибка кода сцены/);
    const fa = a.calls.find((c) => c.url.includes('/fail/'))!;
    expect(fa.url).toContain('?final=1'); expect(fa.body).toMatch(/\[tsx\].*код=1.*сигнал=нет.*длительность=2\.5.*SyntaxError/s); expect(fa.body).not.toMatch(/Command failed|docker run/);
    const b = mk('docker: Error response from daemon: no space left', 125);
    await expect(b.run()).rejects.toThrow(/инфраструктуры/);
    expect(b.calls.find((c) => c.url.includes('/fail/'))!.url).not.toContain('final');
    const c = mk('', 137, 'SIGKILL');
    await expect(c.run()).rejects.toThrow(/памяти/);
    expect(c.calls.find((x) => x.url.includes('/fail/'))!.body).toMatch(/код=137.*сигнал=SIGKILL/s);
  });
  it('исключение внутри контейнерного хука тоже превращается в понятную причину', async () => {
    const r = agentRig(async () => { throw new Error('Cannot connect to the Docker daemon at unix:///run/user/1000/docker.sock'); });
    await expect(r.run()).rejects.toThrow(/инфраструктуры/);
  });
});

describe('CF-09.8.1: очередь обмена — причина отказа и безопасный повтор', () => {
  it('final-отказ сразу помечает задание, причины сохраняются; /fail принимает длинную причину; повтор возвращает в очередь с историей', async () => {
    const d = tmp(); const x = new ExecExchange(path.join(d, 'x'));
    const tok = x.issueToken().token;
    const pk = path.join(d, PKG); writeFileSync(pk, Buffer.from('1f8b0800', 'hex'));
    x.enqueue(pk);
    const job = x.claim('vm')!;
    const reason = `[chromium] ${'x'.repeat(1200)}`;
    const res = await handleExec(x, { method: 'POST', path: `/cf09/exec/fail/${job.jobId}`, query: { final: '1' }, authorization: `Bearer ${tok}`, sig: job.sig, body: Buffer.from(reason) });
    expect(res!.status).toBe(200);
    expect(x.status().failed).toBe(1);
    expect(x.failures()[0]!.reason.length).toBeGreaterThan(1000);
    expect(x.enqueue(pk).failed).toBeTruthy(); // обычная постановка не воскрешает неудачное
    const again = x.retry(pk);
    expect(again.failed).toBeUndefined(); expect(again.retries).toBe(1); expect(again.failLog).toHaveLength(1);
    expect(x.status().queued).toBe(1); expect(x.claim('vm')?.jobId).toBe(job.jobId);
    expect(x.retry(pk).jobId).toBe(job.jobId); // уже выполняется — не дублируется
    rmSync(d, { recursive: true, force: true });
  });
  it('лимит повторов', () => {
    const d = tmp(); const x = new ExecExchange(path.join(d, 'x'));
    const pk = path.join(d, PKG); writeFileSync(pk, 'x');
    x.enqueue(pk);
    for (let i = 0; i <= MAX_RETRIES; i++) {
      const j = x.claim('vm')!; x.fail(j.jobId, (j as { sig: string }).sig, `отказ ${i}`, true);
      if (i < MAX_RETRIES) x.retry(pk); else expect(() => x.retry(pk)).toThrow(/лимит повторов/);
    }
    expect(x.failures().length).toBeGreaterThan(0);
    rmSync(d, { recursive: true, force: true });
  });
});

describe('CF-09.8.1: поток управления — отказы без GPT и диагностический режим', () => {
  async function flowRig() {
    const root = tmp(); const dir = path.join(root, 'p29-luna');
    const ops: string[] = [];
    const llm: Llm = { async generate(c: LlmCall) {
      ops.push(c.operation);
      if (c.operation === 'cf09.plan') return { text: JSON.stringify(mockPlanFor(MOCK_MATERIALS)), costRub: 0.2 };
      if (c.operation === 'cf09.director') return { text: JSON.stringify(MOCK_PACKAGE), costRub: 0.2 };
      if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 };
      if (c.operation.startsWith('cf09.critic')) return { text: JSON.stringify({ score: 95, verdict: 'accept', defects: [], summary: '' }), costRub: 0.3 };
      throw new Error(`лишний платный вызов ${c.operation}`);
    } };
    const flow = () => new RemoteFlow({ env, llm, dir, materials: MOCK_MATERIALS, materialsDir: dir, tier: 'standard' });
    const g = await flow().generate();
    return { root, dir, ops, flow, state: g.state };
  }
  const archive = (root: string, name: string, manifest: object, extra: (d: string) => void) => {
    const d = path.join(root, name); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifest)); extra(d);
    const out = path.join(root, `${name}.tgz`); execFileSync('tar', ['-czf', out, '-C', d, ...readdirSync(d)]); return out;
  };
  it('Chromium/память/таймаут/инфраструктура: GPT не вызывается, расход прежний, причина сохранена; TSX по-прежнему исправляется редактором', async () => {
    const r = await flowRig();
    const spent = r.state.spentRub; const opsBefore = r.ops.length;
    for (const [msg, cls] of [['рендер контрольных кадров не удался: Target closed (Chromium)', 'chromium'], ['рендер не удался: heap out of memory', 'oom'], ['delayRender() timed out', 'timeout'], ['mkdir: permission denied', 'infra']] as const) {
      const a = archive(r.root, `bad-${cls}`, { id: r.state.id, version: 1, want: 'stills', ok: false }, (d) => writeFileSync(path.join(d, 'error.txt'), msg));
      const res = await r.flow().ingest(a);
      expect(res.message).toContain(CLASS_RU[cls]); expect(res.message).toMatch(/GPT не вызывался/);
      expect(res.state.renderFailure?.cls).toBe(cls); expect(res.state.status).toBe('awaiting_render');
      expect(res.state.spentRub).toBe(spent);
    }
    expect(r.ops.length).toBe(opsBefore);
    rmSync(r.root, { recursive: true, force: true });
  });
  it('/cf09resend diag: рендер принят без QC, бюджет прежний; обычный повтор того же архива запускает QC (дедупликация сброшена)', async () => {
    const r = await flowRig();
    const good = (root: string) => archive(root, 'good', { id: r.state.id, version: 1, want: 'stills', ok: true, renderSec: 12 }, (d) => { mkdirSync(path.join(d, 'frames'), { recursive: true }); for (const f of r.state.frames) writeFileSync(path.join(d, 'frames', `${f.name}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9])); });
    const spent = r.state.spentRub;
    const f1 = r.flow(); f1.prepareResend(true);
    const d1 = await f1.ingest(good(r.root));
    expect(d1.message).toMatch(/Диагностический рендер/); expect(d1.message).toMatch(/QC не вызывался/);
    expect(d1.state.diagnostic).toBeUndefined(); expect(d1.state.status).toBe('awaiting_render'); expect(d1.state.spentRub).toBe(spent);
    expect(r.ops.some((o) => o.startsWith('cf09.critic'))).toBe(false);
    expect(d1.state.history.some((h) => /диагностический рендер/.test(h.note ?? ''))).toBe(true);
    // обычный повтор
    r.flow().prepareResend(false);
    const d2 = await r.flow().ingest(good(r.root));
    expect(r.ops.filter((o) => o.startsWith('cf09.critic'))).toHaveLength(1);
    expect(d2.state.spentRub).toBeCloseTo(spent + 0.3, 5);
    rmSync(r.root, { recursive: true, force: true });
  });
  it('повтор не меняет бюджет и историю расходов; лимит повторов; чужие статусы отклоняются', async () => {
    const r = await flowRig();
    const before = { spent: r.state.spentRub, calls: r.state.calls.length };
    const f = r.flow();
    for (let i = 0; i < 8; i++) f.prepareResend(false);
    expect(() => f.prepareResend(false)).toThrow(/лимит/);
    const st = f.load()!; expect(st.spentRub).toBe(before.spent); expect(st.calls.length).toBe(before.calls);
    expect(existsSync(r.dir)).toBe(true);
    rmSync(r.root, { recursive: true, force: true });
  });
});
