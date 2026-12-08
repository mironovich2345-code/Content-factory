import { mockQcConfig, passedReview } from './visualQaFixture.js';
import { describe, expect, it } from 'vitest';
import { estimateVisionRub } from '../src/adapters/pricing.js';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { activeVersion, addRevision, claimRepair, MAX_REPAIR_ATTEMPTS, releaseRepair } from '../src/autopilot/revisions.js';
import { applyEdits, runVisualRework, type VisualEditor } from '../src/autopilot/visualEditor.js';
import { episodeHash, BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { MockTelegram } from '../src/bot/mockTransport.js';
import type { Project } from '../src/bot/types.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

const NOW = new Date('2026-12-02T10:00:00Z');
const episode = () => compileExpert(planToScript(P29_REPRO_PLAN, 'p29-repro'), undefined, { direct: true });
const speech = (e: ReturnType<typeof episode>) => JSON.stringify(e.scenes.map((s) => s.lines.map((l) => [l.text, l.t, l.d])));
const proj = (): Project => {
  const ep = episode();
  return { id: 'p1', title: 'p29', status: 'rendered', versions: [{ v: 1, hash: episodeHash(ep), episode: ep, source: 'owner', createdAt: 'x' }], currentVersion: 1, approvedVersion: 1, approvedHash: episodeHash(ep), feedback: [], history: [], token: 't', createdAt: '', updatedAt: '' } as unknown as Project;
};

describe('CF-07.3.1: версии раскадровки', () => {
  it('правка — новая версия: исходная не перезаписана, хеши и родитель корректны, история сохранена', () => {
    const p = proj();
    const v1 = structuredClone(p.versions[0]!);
    const ep2 = structuredClone(episode());
    ep2.scenes[1]!.actors[0]!.track.push({ t: 1.2, emotion: 'pleased' } as never);
    const v2 = addRevision(p, ep2, { kind: 'repair', edits: ['setReaction 02'], rejected: [], costRub: 0.4, at: 'now' });
    expect(p.versions).toHaveLength(2);
    expect(p.versions[0]).toEqual(v1); // исходная версия побайтно та же
    expect(v2.v).toBe(2);
    expect(v2.hash).toBe(episodeHash(ep2));
    expect(v2.hash).not.toBe(v1.hash);
    expect(v2.revision).toMatchObject({ parent: 1, parentHash: v1.hash, kind: 'repair', edits: ['setReaction 02'], costRub: 0.4 });
    expect(p.approvedVersion).toBe(2);
    expect(p.approvedHash).toBe(v2.hash);
    expect(activeVersion(p).v).toBe(2);
    // третья правка строится от активной версии; повтор той же раскадровки не плодит дубль
    expect(addRevision(p, ep2, { kind: 'repair', edits: [], rejected: [], costRub: 0, at: 'again' }).v).toBe(2);
    expect(p.versions).toHaveLength(2);
  });
});

describe('CF-07.3.1: ограничение попыток, двойной запуск, смета', () => {
  it('одновременный второй запуск отклоняется; после освобождения — снова можно; общий предел попыток', () => {
    const p = proj();
    expect(claimRepair(p, { kind: 'repair', approvedRub: 1, now: 'a' })).toEqual({ ok: true });
    expect(claimRepair(p, { kind: 'rework', approvedRub: 1, now: 'b' })).toMatchObject({ error: expect.stringMatching(/уже идёт/) });
    releaseRepair(p, { kind: 'repair', at: 'a', costRub: 0.5, applied: 1, version: 2 });
    expect(claimRepair(p, { kind: 'rework', approvedRub: 1, now: 'c' })).toEqual({ ok: true });
    releaseRepair(p, { kind: 'rework', at: 'c', costRub: 0.4, applied: 0 });
    expect(MAX_REPAIR_ATTEMPTS).toBe(2);
    expect(claimRepair(p, { kind: 'repair', approvedRub: 1, now: 'd' })).toMatchObject({ error: expect.stringMatching(/предел попыток/) });
    expect(p.repair).toMatchObject({ attempts: 2, approvedRub: 2, spentRub: 0.9 });
    expect(p.repair!.history).toHaveLength(2);
  });

  it('редактор: попытка, не укладывающаяся в смету, не начинается; аварийная остановка прерывает до и после запроса', async () => {
    const ep = episode();
    const target = ep.scenes.find((s) => s.blocks.some((b) => b.type === 'checklist'))!;
    const remarks = [{ sceneId: target.id, at: 20, problem: 'p', fix: 'f' }];
    let calls = 0;
    const editor: VisualEditor = { propose: async () => ((calls += 1), { edits: [], costRub: 0.6 }) };
    const r = await runVisualRework({ episode: ep, remarks, editor, budgetRub: 1, attemptRub: 0.6 });
    expect(calls).toBe(1); // вторая попытка 0.6+0.6 > 1 — не началась
    expect(r.stopped).toMatch(/не укладывается в согласованную смету/);
    expect(r.costRub).toBeCloseTo(0.6);
    calls = 0;
    let stop = false;
    const e2: VisualEditor = { propose: async () => ((calls += 1), (stop = true), { edits: [{ op: 'setShot', scene: target.id, shot: 'bust' }], costRub: 0.3 }) };
    const r2 = await runVisualRework({ episode: ep, remarks, editor: e2, shouldStop: () => stop });
    expect(calls).toBe(1);
    expect(r2.ok).toBe(false); // ответ пришёл уже после остановки — правки не применяются
    expect(r2.stopped).toBe('аварийная остановка');
    expect(speech(r2.episode)).toBe(speech(ep));
  });

  it('редактор получает кадры и реплики; изображения увеличивают смету', async () => {
    const ep = episode();
    const target = ep.scenes[3]!;
    let seen: { images?: string[]; scenes: unknown[] } | undefined;
    const editor: VisualEditor = { propose: async (i) => ((seen = { images: i.images, scenes: i.scenes }), { edits: [], costRub: 0 }) };
    await runVisualRework({ episode: ep, remarks: [{ sceneId: target.id, at: 5, problem: 'p', fix: 'f', line: 'реплика' }], editor, images: ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,BB'], maxAttempts: 1 });
    expect(seen!.images).toHaveLength(2);
    expect(JSON.stringify(seen!.scenes)).toContain(target.lines[0]!.text.slice(0, 10));
    const env = testEnv({ ...mockQcConfig, OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '800' });
    const model = 'gpt-6-luna';
    const text = 'x'.repeat(14_000);
    expect(estimateVisionRub(env, text, 4, 4096, model)).toBeGreaterThan(estimateVisionRub(env, text, 0, 4096, model));
  });

  it('правка отклоняется, если меняет речь или трогает чужую сцену', () => {
    const ep = episode();
    const r = applyEdits(ep, [{ op: 'setShot', scene: ep.scenes[0]!.id, shot: 'bust' }], [ep.scenes[3]!.id]);
    expect(r.applied).toHaveLength(0);
    expect(speech(r.episode)).toBe(speech(ep));
  });
});

describe('CF-07.3.1: контроллер — аварийная остановка, лимит попыток, двойной запуск', () => {
  function boot() {
    const dir = tmpDir();
    const env = testEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, CF_DATA_DIR: dir, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '4242', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100' });
    const store = new BotStore(env.CF_DATA_DIR, () => NOW);
    const ledger = Ledger.inDataDir(dir);
    const kb = new KnowledgeBase(dir, () => NOW);
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
    const ap = new AutopilotController({ env, store, messenger: new Messenger(env, new MockTelegram()), ledger, kb, ownerChatId: 4242, speechkit, now: () => NOW });
    return { store, ap };
  }
  const blockedProject = (extra: Partial<Project> = {}): Project => ({ ...proj(), video: { ...passedReview('x'), gate: undefined, file: 'x.mp4', sha256: 'x', bytes: 1, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 1, durationSec: 5 } as never, ...extra }) as Project;

  it('прогноз отказывает: исчерпан предел попыток, ремонт уже идёт, включена аварийная остановка', async () => {
    const t = boot();
    await t.store.tx((s) => { s.projects.p1 = blockedProject({ repair: { attempts: MAX_REPAIR_ATTEMPTS, approvedRub: 2, spentRub: 1, history: [] } }); });
    expect(t.ap.repairForecast('p1')).toMatchObject({ error: expect.stringMatching(/предел попыток/) });
    await t.store.tx((s) => { s.projects.p1!.repair = { attempts: 1, approvedRub: 1, spentRub: 0, running: { at: 'a', kind: 'repair' }, history: [] }; });
    expect(t.ap.repairForecast('p1')).toMatchObject({ error: expect.stringMatching(/уже идёт/) });
    await t.store.tx((s) => { s.projects.p1!.repair = undefined; });
    await t.ap.emergencyStop();
    expect(t.ap.repairForecast('p1')).toMatchObject({ error: expect.stringMatching(/аварийная остановка/) });
  });

  it('repair без согласованной сметы не выполняется; запрос на ремонт чужого/несуществующего ролика отклоняется', async () => {
    const t = boot();
    expect(await t.ap.repair('p404', { approvedRub: 100 })).toHaveProperty('error');
    await t.store.tx((s) => { s.projects.p1 = blockedProject(); });
    const r = await t.ap.repair('p1', { approvedRub: 0 });
    expect(r).toHaveProperty('error');
    expect(t.store.snapshot().projects.p1!.versions).toHaveLength(1); // ничего не записано
  });
});

describe('CF-07.3.1: штатная автодоработка идёт через GPT-редактор', () => {
  it('кадры проблемной сцены и реплики уходят редактору; правка — новая версия; озвучка та же; запасной вариант — упрощение', async () => {
    const { execFileSync } = await import('node:child_process');
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const path = await import('node:path');
    const dir = tmpDir();
    const mp4 = path.join(dir, 'p1.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=270x480:r=10:d=3', '-pix_fmt', 'yuv420p', mp4]);
    const env = testEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, CF_DATA_DIR: dir, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '4242', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '800', AUTOPILOT_AUTO_REWORK: 'true' });
    const store = new BotStore(env.CF_DATA_DIR, () => NOW);
    const ledger = Ledger.inDataDir(dir);
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
    const seen: { images?: unknown[]; input?: string }[] = [];
    const generate = async (g: { images?: string[]; input: string }) => {
      seen.push({ images: g.images, input: g.input });
      const ep0 = episode();
      return { text: JSON.stringify({ edits: [{ op: 'setReaction', scene: ep0.scenes[0]!.id, block: null, item: null, text: null, phrase: null, type: null, actor: 'gennady', at: 1.5, emotion: 'pleased', pose: null, mark: null, shot: null }] }), costRub: 0.25 };
    };
    const ap = new AutopilotController({ env, store, messenger: new Messenger(env, new MockTelegram()), ledger, kb: new KnowledgeBase(dir, () => NOW), ownerChatId: 4242, speechkit, generate: generate as never, now: () => NOW });
    const report = path.join(dir, 'qc.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(report, JSON.stringify({ issues: [{ at: 1, check: 'vision:x', area: 'visual', severity: 'major', problem: 'мелкий ведущий', fix: 'крупнее', method: 'ai-frames' }] }));
    const p = proj();
    (p as { video?: unknown }).video = { ...passedReview('x'), file: mp4, sha256: 'x', bytes: 1, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 1, durationSec: 3, qc: { verdict: 'rework', reportFile: report } };
    (p as { autopilot?: unknown }).autopilot = { runId: 'ap1', topicId: 'kt1', slot: 'proven', traits: {}, captions: {}, reworks: 0 };
    const run = { id: 'ap1', status: 'running', budget: { reworkReserveRub: 50 }, items: { p1: { projectId: 'p1', topicId: 'kt1', state: 'rendered', reworks: 0 } }, log: [] };
    await store.tx((s) => {
      s.projects.p1 = p;
      (s as { autopilot?: unknown }).autopilot = { seq: 1, runs: { ap1: run } };
    });
    const decision = { kind: 'visual' as const, sceneIds: [episode().scenes[0]!.id], reason: 'визуал', fingerprint: 'fp1', replace: false };
    const ok = await (ap as unknown as { rework: (r: unknown, it: unknown, p: Project, d: unknown) => Promise<boolean> }).rework(run, run.items.p1, store.snapshot().projects.p1!, decision);
    expect(ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.images).toHaveLength(1); // реальный кадр из видео по таймкоду замечания
    expect(seen[0]!.input).toContain('мелкий ведущий');
    expect(seen[0]!.input).toContain(episode().scenes[0]!.lines[0]!.text.slice(0, 12));
    const after = store.snapshot().projects.p1!;
    expect(after.versions).toHaveLength(2);
    expect(after.versions[0]!.hash).toBe(proj().versions[0]!.hash);
    expect(after.versions[1]!.revision).toMatchObject({ parent: 1, kind: 'rework', costRub: 0.25 });
    expect(after.approvedHash).toBe(after.versions[1]!.hash);
    const job = Object.values(store.snapshot().jobs).find((j) => j.projectId === 'p1')!;
    expect(job).toMatchObject({ version: 2, scriptHash: after.versions[1]!.hash });
    expect(after.repair).toMatchObject({ attempts: 1, spentRub: 0.25 });
    expect(after.repair!.running).toBeUndefined();
    expect(speech(after.versions[1]!.episode)).toBe(speech(after.versions[0]!.episode));
  }, 60_000);
});
