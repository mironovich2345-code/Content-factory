import { mockPassedReview, mockQcConfig } from './visualQaFixture.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';

import { ScriptQueue } from '../src/queue/queue.js';

import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

/**
 * CF-07: производственная фабрика. Источник сценариев — только очередь; поиск, исследование, генерация тем и
 * автонаписание сценариев не вызываются. Всё бесплатно: озвучка — FakeTtsTransport, видео — настоящие MP4 (FFmpeg),
 * OpenAI — имитация (считаются вызовы по операциям).
 */
export const OWNER = 777000111;
export const BASE = {
  ...mockQcConfig,
  OPENAI_API_KEY: FAKE.openai,
  OPENAI_PRICES: 'gpt-6-luna=0.10/0.50',
  USD_RUB_RATE: '100',
  TAVILY_API_KEY: FAKE.tavily,
  TAVILY_PRICE_USD_PER_CREDIT: '0.008',
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: FAKE.yandex,
  YANDEX_FOLDER_ID: 'fake-folder',
  TELEGRAM_BOT_TOKEN: FAKE.telegram,
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  QC_ENABLED: 'true',
  CONTENT_SOURCE: 'queue',
};

export const pack = (n = 4, extra?: (p: Record<string, unknown>, i: number) => void) =>
  JSON.stringify({
    schema: 'cf-script-package-1',
    scripts: EXPERT_PLAN_FIXTURES.slice(0, n).map((p, i) => {
      const o = { ...structuredClone(p), id: `ex-${i + 1}` } as Record<string, unknown>;
      extra?.(o, i);
      return o;
    }),
  });

/** Сценарий обычным текстом: реальные слова фикстуры, чтобы пройти все содержательные проверки. */
export const fixtureText = (i: number) => EXPERT_PLAN_FIXTURES[i]!.segments.map((s) => s.text).join(' ');

/** 20 заведомо разных текстов (для проверки размера партии): псевдослова из слогов, разные для каждого номера. */
export function bulkText(i: number): string {
  const syl = ['ба', 'ко', 'ми', 'ре', 'ту', 'ша', 'ни', 'ло', 'дра', 'зе', 'фу', 'сто', 'гри', 'пла', 'вен', 'кра'];
  const word = (n: number) => {
    let h = Math.imul(n + 1, 2654435761) >>> 0;
    let w = '';
    for (let k = 0; k < 4; k++) {
      w += syl[h % syl.length];
      h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    }
    return w;
  };
  return Array.from({ length: 9 }, (_, s) => `${Array.from({ length: 12 }, (_, k) => word(i * 1000 + s * 20 + k)).join(' ')}.`).join(' ');
}

export interface Opts {
  over?: Record<string, string>;
  renderFail?: (title: string, nth: number) => boolean;
  noWorker?: boolean;
  dataDir?: string;
  uidBase?: number;
  clock?: { now: Date };
  adapt?: (input: string) => string;
  /** Ответ GPT-QC по номеру проверки ролика (1, 2, …): вердикт, оценка и замечания. */
  qc?: (n: number, ctx: { projectId: string; title: string; nth: number }) => { verdict: 'accept' | 'rework' | 'blocked'; score: number; issues: { at?: number; severity: 'critical' | 'major' | 'minor'; area: 'visual' | 'voice' | 'edit' | 'script'; problem: string; fix: string }[] };
}

export function fakeVideo(file: string, sec: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=216x384:r=30:d=${sec.toFixed(3)}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

export function setup(o: Opts = {}) {
  const clock = o.clock ?? { now: new Date('2026-12-01T09:00:00Z') };
  const now = () => clock.now;
  const dataDir = o.dataDir ?? tmpDir();
  const env = testEnv({ ...BASE, CF_DATA_DIR: dataDir, ...o.over });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
  const queue = new ScriptQueue({ env, store, now });
  const calls = { search: 0, ops: {} as Record<string, number>, renders: [] as string[] };
  const search = async () => {
    calls.search++;
    return [] as never;
  };
  const generate = async (g: { operation?: string; input: string }) => {
    const op = g.operation ?? '?';
    calls.ops[op] = (calls.ops[op] ?? 0) + 1;
    if (op === 'queue.adapt' && o.adapt) return { text: o.adapt(g.input), costRub: 0.2 };
    return { text: '{}', costRub: 0 };
  };
  const render: RenderFn = async ({ episode, out, workDir }) => {
    calls.renders.push(episode.title);
    if (o.renderFail?.(episode.title, calls.renders.filter((t) => t === episode.title).length)) throw new Error('Remotion: сбой кадра (имитация)');
    rmSync(workDir, { recursive: true, force: true });
    const sec = episode.scenes.reduce((a, s) => a + s.duration, 0);
    fakeVideo(out, sec);
    return { file: out, ms: 10, frames: Math.round(sec * 30), segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, now, queue };
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0], now });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0 });
  mockPassedReview(worker);
  if (o.qc) {
    let n = 0;
    const perProject: Record<string, number> = {};
    vi.spyOn(worker as unknown as { runQc(...a: unknown[]): Promise<unknown> }, 'runQc').mockImplementation(async (...a: unknown[]) => {
      const sha256 = String(a[2]);
      const j0 = a[0] as { projectId: string };
      perProject[j0.projectId] = (perProject[j0.projectId] ?? 0) + 1;
      const r = o.qc!(++n, { projectId: j0.projectId, title: store.snapshot().projects[j0.projectId]?.title ?? '', nth: perProject[j0.projectId]! });
      const reportFile = path.join(dataDir, `qc-fake-${n}.json`);
      writeFileSync(reportFile, JSON.stringify({ verdict: r.verdict, score: r.score, checks: [], issues: r.issues.map((i) => ({ check: 'vision', method: 'vision', ...i })) }));
      const count = (sv: string) => r.issues.filter((i) => i.severity === sv).length;
      const ok = r.verdict === 'accept';
      return { summary: { verdict: r.verdict, score: r.score, critical: count('critical'), major: count('major'), minor: count('minor'), costRub: 0, visionRub: 0, asrRub: 0, notRun: [], reportFile }, gate: { sha256, visual: ok ? 'passed' : 'failed', ai: ok ? 'passed' : 'failed' } };
    });
  }
  const kb = new KnowledgeBase(env.CF_DATA_DIR, now);
  const ap = new AutopilotController({
    env,
    store,
    messenger,
    ledger,
    kb,
    ownerChatId: OWNER,
    search: search as never,
    generate: generate as never,
    speechkit,
    queue,
    onRenderQueued: o.noWorker ? undefined : () => void worker.wake(),
    deliver: (id) => delivery.enqueue(id, 'auto'),
    now,
  });
  deps.autopilot = ap;
  const u = new UpdateFactory(OWNER, () => Math.floor(clock.now.getTime() / 1000));
  for (let i = 0; i < (o.uidBase ?? 0); i++) u.text('·');
  const run = () => Object.values(store.snapshot().autopilot?.runs ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const drive = async (max = 60) => {
    for (let i = 0; i < max; i++) {
      await ap.tick();
      if (!o.noWorker) {
        await worker.drain();
        await delivery.drain();
      }
      const r = run();
      if (r && ['done', 'failed', 'stopped', 'declined', 'interrupted', 'waiting_budget'].includes(r.status)) break;
    }
  };
  return { env, tg, store, queue, ap, app, worker, delivery, kb, calls, u, clock, run, drive, dataDir, ledger };
}
export type S = ReturnType<typeof setup>;

export const msgs = (s: S) => s.tg.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => String(c.params.text));
export function button(s: S, label: string) {
  for (const c of [...s.tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
}
export async function start(s: S) {
  await s.ap.propose();
  const go = button(s, 'Запустить за');
  await s.app.handleUpdate(s.u.click(go.data, go.msgId));
}
export const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
export const narration = (p: { versions: { episode: unknown }[] }) => norm(((p.versions.at(-1)!.episode as { scenes: { lines: { text: string }[] }[] }).scenes).flatMap((x) => x.lines.map((l) => l.text)).join(' '));
export const searchLike = (s: S) => s.calls.search + (s.calls.ops['research.analyze'] ?? 0) + (s.calls.ops['autopilot.annotate'] ?? 0) + (s.calls.ops['autopilot.scripts'] ?? 0);

