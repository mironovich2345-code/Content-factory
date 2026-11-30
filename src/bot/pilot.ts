import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { getEnv } from '../config/env.js';
import { cgroupMemory, cgroupOomKills } from '../core/sysmon.js';
import { createApp } from '../server/app.js';
import { MENU } from './handlers.js';
import { MockTelegram, UpdateFactory } from './mockTransport.js';
import { startBot } from './runner.js';

/**
 * Стенд приёмки CF-03.1.1 внутри Docker-образа (как на Railway): HTTP-сервер и бот работают одновременно,
 * бот получает обновления через тестовый транспорт (в сеть ничего не уходит), рендер — настоящий.
 * Выполняет N последовательных полных рендеров «Задач +200%» и пишет отчёт в <CF_DATA_DIR>/pilot-report.json.
 *
 *   docker run --cpus=1 --memory=2g … node dist/bot/pilot.js 2
 */
const OWNER = 700000001;
const runs = Number(process.argv[2] ?? 2);
process.env.TELEGRAM_BOT_TOKEN = '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x'; // cf-allow-fake-secret
process.env.TELEGRAM_OWNER_ID = String(OWNER);
process.env.TELEGRAM_SEND_ENABLED = 'true';
process.env.BOT_ENABLED = 'true';
const env = getEnv();
const t0 = Date.now();
const log = (l: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} с] ${l}`);

const server = createApp(env, { log });
await new Promise<void>((r) => server.listen(env.PORT, '127.0.0.1', () => r()));
const tg = new MockTelegram();
const bot = await startBot(env, { log, transport: tg });
if (!bot) throw new Error('бот не запустился');
const u = new UpdateFactory(OWNER);

// отзывчивость HTTP во время рендера
const health: number[] = [];
let healthErrors = 0;
const hz = setInterval(() => {
  const s = Date.now();
  fetch(`http://127.0.0.1:${env.PORT}/healthz`, { signal: AbortSignal.timeout(10_000) })
    .then((r) => (r.ok ? health.push(Date.now() - s) : healthErrors++))
    .catch(() => healthErrors++);
}, 5000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function lastButton(label: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
}
async function waitFor(pred: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(1000);
  }
  return false;
}

const results: unknown[] = [];
tg.pushUpdates([u.text('/start')]);
await waitFor(() => tg.calls.some((c) => c.method === 'sendMessage'), 30_000);
for (let i = 1; i <= runs; i++) {
  const before = tg.calls.length;
  tg.pushUpdates([u.text(MENU.create)]);
  await waitFor(() => tg.calls.length > before, 30_000);
  const create = lastButton('Задач +200%');
  tg.pushUpdates([u.click(create.data, create.msgId)]);
  await waitFor(() => Object.keys(bot.store.snapshot().projects).length >= i, 30_000);
  await waitFor(() => tg.calls.some((c) => JSON.stringify(c.params).includes('✅ Утвердить')), 30_000);
  const pid = `p${Object.values(bot.store.snapshot().projects).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!.id.slice(1)}`;
  const approve = lastButton('✅ Утвердить');
  const started = Date.now();
  log(`=== рендер ${i}/${runs}: мультфильм ${pid} ===`);
  tg.pushUpdates([u.click(approve.data, approve.msgId)]);
  const ok = await waitFor(() => ['rendered', 'needs_attention'].includes(bot.store.snapshot().projects[pid]?.status ?? ''), env.RENDER_JOB_TIMEOUT_MIN * 60_000 + 120_000);
  const p = bot.store.snapshot().projects[pid]!;
  const job = Object.values(bot.store.snapshot().jobs).find((j) => j.projectId === pid);
  // дать воркеру отправить видео
  await waitFor(() => !!bot.store.snapshot().projects[pid]?.video?.delivered, 60_000);
  const cg = cgroupMemory();
  results.push({
    run: i,
    project: pid,
    finished: ok,
    status: p.status,
    wallSec: Math.round((Date.now() - started) / 1000),
    video: p.video && { sha256: p.video.sha256, bytes: p.video.bytes, frames: p.video.frames, durationSec: p.video.durationSec, width: p.video.width, height: p.video.height, fps: p.video.fps, renderMs: p.video.renderMs, compare: p.video.compare, stats: p.video.stats, delivered: p.video.delivered },
    job: job && { status: job.status, error: job.error, diagnosis: job.diagnosis },
    containerAfterMb: cg && { workingSet: Math.round(cg.workingSet / 1048576), usage: Math.round(cg.usage / 1048576) },
  });
  log(`=== рендер ${i}: ${p.status}, ${JSON.stringify(p.video?.compare ?? job?.diagnosis)} ===`);
  if (p.status !== 'rendered') break;
}
clearInterval(hz);
health.sort((a, b) => a - b);
const cg = cgroupMemory();
const report = {
  runs: results,
  healthz: { samples: health.length, errors: healthErrors, p50ms: health[Math.floor(health.length / 2)], maxMs: health.at(-1) },
  cgroup: cg && { limitMb: cg.limit && Math.round(cg.limit / 1048576), peakWithCacheMb: cg.peak && Math.round(cg.peak / 1048576), nowWorkingSetMb: Math.round(cg.workingSet / 1048576) },
  oomKills: cgroupOomKills(),
  telegramCalls: tg.calls.length,
  settings: { gl: env.RENDER_GL, concurrency: env.RENDER_CONCURRENCY, segment: env.RENDER_SEGMENT_FRAMES, frameTimeoutMs: env.RENDER_FRAME_TIMEOUT_MS, bundle: env.REMOTION_BUNDLE_DIR },
  totalSec: Math.round((Date.now() - t0) / 1000),
};
writeFileSync(path.join(env.CF_DATA_DIR, 'pilot-report.json'), JSON.stringify(report, null, 2));
console.log('PILOT-REPORT ' + JSON.stringify(report));
await bot.stop();
server.close();
process.exit(results.every((r) => (r as { status: string }).status === 'rendered') ? 0 : 1);
