import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dockerArgs, runOnce } from '../src/gptnative/agent.js';
import { ExecExchange, handleExec } from '../src/gptnative/exchange.js';
import { executePackage } from '../src/gptnative/executor.js';
import { AttemptQuota, afterStep } from '../src/gptnative/loop.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow, assertPublishable } from '../src/gptnative/remote.js';
import { MOCK_PACKAGE } from './fixtures/cf09Mock.js';
import { S1_FIXED, buildPilotMaterials, pilotPackage, pilotPlan } from './fixtures/cf09Pilot.js';
import { testEnv } from './helpers.js';

/**
 * Приёмка CF-09.7: ОДИН сквозной автоматический цикл «Railway ↔ агент ↔ изолированный исполнитель» на новом сценарии (не p34):
 * ответы GPT — подставные, рендер — настоящий (Chromium + FFmpeg), озвучка — настоящая речь. Ручной пересылки архивов нет.
 */
const BROWSER = process.env.REMOTION_BROWSER_EXECUTABLE ?? '/opt/pw-browsers/chromium';
const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const TOKEN_NOTE = 'pilot';

describe('CF-09.7: автоматизированное производство (сквозной цикл)', () => {
  it('сценарий → план → анимация → кадры → QC → исправление → MP4 → финальный QC → доставка; сбои, перезапуск, очистка, безопасность', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cf09pilot-'));
    const dir = path.join(root, 'p77-luna');
    const materials = buildPilotMaterials(dir);
    const pkg = pilotPackage(materials);
    let clock = Date.now();
    const exDir = path.join(root, 'exchange');
    const mkEx = () => new ExecExchange(exDir, undefined, () => clock);
    let ex = mkEx();
    const { id: tokId, token } = ex.issueToken(TOKEN_NOTE);
    const tmpBefore = readdirSync(os.tmpdir()).filter((x) => x.startsWith('cf09-agent-')).length;

    // ---- подставной GPT (стоимость каждого вызова фиксирована; платных запросов нет)
    const ops: string[] = [];
    let critics = 0;
    const llm: Llm = { async generate(c: LlmCall) {
      ops.push(c.operation);
      if (c.operation === 'cf09.plan') return { text: JSON.stringify(pilotPlan(materials)), costRub: 0.2 };
      if (c.operation === 'cf09.director') return { text: JSON.stringify(pkg), costRub: 1.5 };
      if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 };
      if (c.operation.startsWith('cf09.fix')) return { text: JSON.stringify({ scenes: [{ ...pkg.scenes[0]!, component: S1_FIXED }] }), costRub: 0.8 };
      critics++;
      const defect = { sceneId: 's1', at: 0.5, severity: 'major', problem: 'знак тревоги перекрывает письмо', fix: 'разнести объекты' };
      return { text: JSON.stringify(critics === 1 ? { score: 70, verdict: 'rework', defects: [defect], summary: '' } : { score: 95, verdict: 'accept', defects: [], summary: '' }), costRub: 0.3 };
    } };
    const mkFlow = () => new RemoteFlow({ env, llm, dir, materials, materialsDir: dir, tier: 'standard' });
    const delivered: { file: string; caption: string }[] = [];
    const notes: string[] = [];
    let deliverFailures = 1; // сбой Railway после оплаченного QC: доставка падает один раз
    const quota = new AttemptQuota(path.join(root, 'quota'), 'client1');
    const loop = (e: ExecExchange) => ({
      autoExperimental: true, quota,
      sendPackage: async (_i: string, f: string) => { e.enqueue(f); },
      notify: async (t: string) => { notes.push(t); },
      deliver: async (file: string, caption: string) => { if (deliverFailures-- > 0) throw new Error('сбой Telegram при доставке'); delivered.push({ file, caption }); },
    });
    // обработка результата — как в Cf09Desk: ingest → afterStep; ошибка пробрасывается, чтобы результат не считался выполненным
    const wire = (e: ExecExchange) => e.onResult(async ({ resultFile }) => { const f = mkFlow(); const r = await f.ingest(resultFile); await afterStep(loop(e), 'p77-luna', f, r); });
    wire(ex);

    // ---- 1–5: генерация на Railway и постановка в очередь (без участия человека)
    quota.recordStart('p77-luna');
    const g = await mkFlow().generate();
    await afterStep(loop(ex), 'p77-luna', mkFlow(), g);
    expect(ops).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck']);
    expect(ex.status().queued).toBe(1);
    expect(() => ex.enqueue(g.packagePath!)).not.toThrow(); // дедупликация: тот же пакет — то же задание
    expect(ex.status().queued).toBe(1);

    // ---- агент: HTTP-мост к обработчику маршрутов (маршруты на сервере выключены по умолчанию; здесь вызываются напрямую)
    const route = (e: ExecExchange) => (async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: Buffer | string }) => {
      const u = new URL(url);
      const r = await handleExec(e, { method: init?.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), authorization: init?.headers?.authorization, sig: init?.headers?.['x-job-sig'], filename: init?.headers?.['x-filename'], body: init?.body === undefined ? undefined : Buffer.from(init.body) });
      if (!r) return new Response('', { status: 404 });
      if (r.file) return new Response(readFileSync(r.file), { status: 200 });
      return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status });
    }) as unknown as typeof fetch;
    let containerRuns = 0;
    let crashOnce = true;
    const agent = (e: ExecExchange, over: object = {}) => runOnce({ baseUrl: 'http://railway', token, image: 'cf-exec', worker: 'vm-1', fetchFn: route(e), freeMb: () => 50_000,
      container: async (p, o) => {
        containerRuns++;
        if (crashOnce) { crashOnce = false; throw new Error('контейнер убит OOM (имитация сбоя)'); }
        const r = await executePackage(p, o, { browser: BROWSER });
        if (!r.ok) throw new Error(r.error);
      }, ...over });

    // сбой исполнителя: задание вернётся в очередь, расходов нет
    await expect(agent(ex)).rejects.toThrow(/OOM/);
    expect(ex.status().queued).toBe(1);
    expect(ops).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck']);

    // ---- кадры → QC (дефект) → автоматическая правка → кадры → QC → итоговый рендер → MP4 → финальный QC
    expect(await agent(ex)).toBe('done'); // кадры v1 → критик 70 → правка сцены → пакет v2 в очереди
    expect(ops.at(-1)).toBe('cf09.fix1');
    const spentAfterV1 = mkFlow().load()!.spentRub;

    // перезапуск Railway: новые экземпляры обмена и потока читают состояние с диска, бюджет сохранён
    ex = mkEx(); wire(ex);
    expect(mkFlow().load()!.spentRub).toBe(spentAfterV1);
    expect(ex.status().queued).toBe(1);

    expect(await agent(ex)).toBe('done'); // кадры v2 → критик 95 → пакет финала v2 в очереди
    expect(await agent(ex)).toBe('done'); // MP4 → финальный QC → допуск → доставка падает (имитация), результат остаётся к обработке
    expect(ex.status().awaitingProcessing).toBe(1);
    const criticsBefore = critics;
    const sw = await ex.sweep(); // восстановление: повторная обработка без повторной оплаты QC
    expect(sw.reprocessed).toBe(1);
    expect(critics).toBe(criticsBefore);
    expect(ex.status().awaitingProcessing).toBe(0);

    // ---- итог
    const st = mkFlow().load()!;
    expect(st.status).toBe('accepted');
    expect(ops.filter((o) => o.startsWith('cf09.critic')).length).toBe(3); // кадры v1, кадры v2, итоговое видео
    expect(containerRuns).toBe(4); // сбой + кадры v1 + кадры v2 + итоговый рендер
    expect(st.iterations).toBe(1);
    expect(st.spentRub).toBeLessThanOrEqual(9); // GPT-потолок Standard
    expect(st.spentRub + (st.infraRub ?? 0)).toBeLessThanOrEqual(15);
    expect(st.history.filter((h) => h.score !== undefined).map((h) => h.score)).toEqual([70, 95, 95]);

    // MP4 получен автоматически, доставлен, контрольная сумма привязана к QC
    expect(delivered).toHaveLength(1);
    const v = st.video!;
    expect(delivered[0]!.file).toBe(v.file);
    const bytes = readFileSync(v.file);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(v.sha256);
    expect(v.qcSha256).toBe(v.sha256);
    expect(v.qcScore).toBe(95);
    expect(delivered[0]!.caption).toMatch(/допущен QC/);
    expect(() => assertPublishable(st)).not.toThrow();
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', v.file]).toString()) as { streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string; sample_rate?: string; duration?: string }[] };
    const vs = probe.streams.find((s) => s.codec_type === 'video')!;
    const as = probe.streams.find((s) => s.codec_type === 'audio')!;
    expect([vs.width, vs.height, vs.r_frame_rate]).toEqual([1080, 1920, '30/1']);
    expect(as.sample_rate).toBe('48000');
    expect(Math.abs(Number(vs.duration) - materials.totalSec)).toBeLessThan(0.5);
    expect(Math.abs((v.lufs ?? -99) - -14)).toBeLessThan(1.2);
    expect(v.truePeakDb ?? 0).toBeLessThanOrEqual(-1);
    expect(quota.usage()).toMatchObject({ attempts: 1, ready: 1 });
    expect(notes.some((n) => /ЭКСПЕРИМЕНТАЛЬН/.test(n))).toBe(false);

    // ---- безопасность: пакет без секретов, контейнер без сети и секретов, токен не передаётся
    const unp = path.join(root, 'unp');
    mkdirSync(unp);
    execFileSync('tar', ['-xzf', path.join(dir, 'remote', 'cf09-scenes-p77-luna-v2-final.tgz'), '-C', unp]);
    for (const f of ['manifest.json', 'materials.json', 'scenes.json', 'scenes/s1.tsx']) expect(readFileSync(path.join(unp, f), 'utf8')).not.toMatch(/sk-|OPENAI|TOKEN|cf9\./);
    const da = dockerArgs('cf-exec', '/p.tgz', '/o').join(' ');
    expect(da).toMatch(/--network none/); expect(da).toMatch(/--cap-drop ALL/); expect(da).not.toContain(token);
    expect(da.match(/ -e /g)).toHaveLength(3); // только три безобидных переменных

    // ---- токен: отзыв мгновенный; чужой запрос отклоняется
    expect((await handleExec(ex, { method: 'GET', path: '/cf09/exec/status', authorization: `Bearer ${token}` }))!.status).toBe(200);
    ex.revokeToken(tokId);
    expect((await handleExec(ex, { method: 'GET', path: '/cf09/exec/status', authorization: `Bearer ${token}` }))!.status).toBe(401);
    expect(ex.enabled).toBe(false);

    // ---- очистка временных файлов: агент не оставил каталогов, обмен через 6+ часов чист
    expect(readdirSync(os.tmpdir()).filter((x) => x.startsWith('cf09-agent-')).length).toBe(tmpBefore);
    expect(readdirSync(path.join(exDir, 'jobs')).length).toBeGreaterThan(0);
    clock += 7 * 3600_000;
    expect((await ex.sweep()).removed).toBeGreaterThan(0);
    expect(readdirSync(path.join(exDir, 'jobs')).filter((f) => f.endsWith('.tgz') || f.endsWith('.json')).length).toBe(0);
    expect(readdirSync(path.join(exDir, 'results')).length).toBe(0);
    expect(existsSync(path.join(dir, 'remote', 'state.json'))).toBe(true); // состояние попытки не удаляется
  }, 600_000);

  it('нехватка диска у агента, переполнение очереди и устаревший исполнитель видны мониторингу', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cf09mon-'));
    let clock = Date.now();
    const ex = new ExecExchange(path.join(root, 'x'), undefined, () => clock, 2 * 1024 * 1024);
    const { token } = ex.issueToken();
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'src', 'a.txt'), 'x');
    const f = path.join(root, 'cf09-scenes-p9-luna-v1-stills.tgz');
    execFileSync('tar', ['-czf', f, '-C', path.join(root, 'src'), 'a.txt']);
    ex.enqueue(f);
    const fetchFn = (async (url: string, init?: { headers?: Record<string, string> }) => { const u = new URL(url); const r = await handleExec(ex, { method: 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), authorization: init?.headers?.authorization }); return new Response(r!.status === 204 ? null : JSON.stringify(r!.json ?? {}), { status: r!.status }); }) as unknown as typeof fetch;
    expect(await runOnce({ baseUrl: 'http://x', token, image: 'i', worker: 'vm-2', fetchFn, freeMb: () => 300 })).toBe('no-disk');
    expect(ex.status().alerts.join(' ')).toMatch(/мало места/);
    clock += 10 * 60_000;
    expect(ex.status().executorOnline).toBe(false);
    expect(ex.status().alerts.join(' ')).toMatch(/не выходит на связь/);
    const big = path.join(root, 'cf09-scenes-p9-luna-v2-stills.tgz');
    execFileSync('dd', ['if=/dev/urandom', `of=${big}`, 'bs=1M', 'count=3', 'status=none']);
    expect(() => ex.enqueue(big)).toThrow(/переполнена/);
    // три неудачные аренды → задание неудачно, владелец уведомляется
    const failed: string[] = [];
    ex.onFailed(({ id }) => { failed.push(id); });
    for (let i = 0; i < 4; i++) { ex.claim('vm-2'); clock += 21 * 60_000; }
    expect(failed).toEqual(['p9-luna']);
    expect(ex.status().failed).toBe(1);
    void MOCK_PACKAGE;
  });
});
