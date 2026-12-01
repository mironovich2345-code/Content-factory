import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { getEnv } from '../config/env.js';
import { cgroupMemory, cgroupOomKills } from '../core/sysmon.js';
import { createApp } from '../server/app.js';
import { MockTelegram, UpdateFactory } from '../bot/mockTransport.js';
import { MENU } from '../bot/handlers.js';
import { READY_SCRIPTS } from '../bot/catalog.js';
import { startBot } from '../bot/runner.js';
import { fakeProblems, fakeStoryboard } from '../editorial/fixtures.js';
import { validateScript } from '../editorial/library.js';
import { mergeProblems } from '../editorial/research.js';
import { emptyEditorial } from '../editorial/types.js';
import { FakeTtsTransport } from './fakeTts.js';

/**
 * Стенд CF-03.3 в Docker-образе: утренний пакет из 4 сценариев → «Утвердить все» → «Запустить производство» →
 * 4 мультфильма со звуком (тестовая озвучка FakeTtsTransport, настоящий рендер, эффекты, музыка, нормализация) →
 * доставка (тестовый Telegram). Замер времени от запуска производства до последнего видео и пиковой памяти.
 *   docker run --cpus=2 --memory=4g … node dist/production/pilot.js
 * Режим эталона (CF-03.3.1): `node dist/production/pilot.js reference` — «🎬 Создать мультфильм» → «Срочно. 23:47» →
 * «Утвердить» → «Запустить за ≈ X ₽» → один мультфильм со звуком, как это сделает владелец в Telegram.
 */
const REFERENCE = process.argv.includes('reference');
// эталон: `pilot.js reference [id]` (по умолчанию — первый готовый сценарий в меню)
const REF_ID = process.argv[process.argv.indexOf('reference') + 1] ?? READY_SCRIPTS[0]!.id;
const REF_TITLE = READY_SCRIPTS.find((r) => r.id === REF_ID)?.title ?? 'Срочно. 23:47';
const EXPECTED = REFERENCE ? 1 : 4;
const OWNER = 700000001;
Object.assign(process.env, {
  TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  BOT_ENABLED: 'true',
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', // cf-allow-fake-secret
  YANDEX_FOLDER_ID: 'fake-folder',
  EDITORIAL_SCHEDULE_ENABLED: 'false',
});
const env = getEnv();
const t0 = Date.now();
const log = (l: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} с] ${l}`);
const server = createApp(env, { log });
await new Promise<void>((r) => server.listen(env.PORT, '127.0.0.1', () => r()));
const tg = new MockTelegram();
const bot = await startBot(env, { log, transport: tg, ttsTransport: new FakeTtsTransport() });
if (!bot) throw new Error('бот не запустился');
const u = new UpdateFactory(OWNER);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// реальная (не демо) библиотека из 4 разных сценариев
if (!REFERENCE) await bot.store.tx((st) => {
  const e = (st.editorial ??= emptyEditorial());
  mergeProblems(e, fakeProblems(4), { week: 'W', origin: 'research', now: new Date().toISOString() }, 25);
  Object.values(e.problems).forEach((p, i) => {
    const id = `ls${++e.seq}`;
    const val = validateScript(env, fakeStoryboard(i), id, 1);
    e.scripts[id] = { id, problemId: p.id, week: 'W', angle: 'main', status: 'ready', versions: [{ ...val.version!, source: 'openai', createdAt: new Date().toISOString() }], current: 1, forecastRub: 2.25, createdAt: new Date(Date.now() + i).toISOString() };
  });
});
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
let peakWs = 0;
const mem = setInterval(() => {
  const c = cgroupMemory();
  if (c) peakWs = Math.max(peakWs, c.workingSet);
}, 2000);

if (REFERENCE) {
  tg.pushUpdates([u.text(MENU.create)]);
  await waitFor(() => tg.calls.some((c) => JSON.stringify(c.params).includes(REF_TITLE)), 30_000);
  const create = lastButton(REF_TITLE);
  tg.pushUpdates([u.click(create.data, create.msgId)]);
  await waitFor(() => tg.calls.some((c) => JSON.stringify(c.params).includes('Утвердить')), 30_000);
  const approve = lastButton('Утвердить');
  tg.pushUpdates([u.click(approve.data, approve.msgId)]);
} else {
  tg.pushUpdates([u.click('eT', 1)]);
  await waitFor(() => tg.calls.some((c) => JSON.stringify(c.params).includes('Утвердить все')), 30_000);
  const all = lastButton('Утвердить все');
  tg.pushUpdates([u.click(all.data, all.msgId)]);
}
await waitFor(() => tg.calls.some((c) => JSON.stringify(c.params).includes('Запустить за')), 30_000);
const go = lastButton('Запустить за');
const started = Date.now();
log(`=== производство ${EXPECTED} мультфильм(ов) запущено ===`);
tg.pushUpdates([u.click(go.data, go.msgId)]);
const done = await waitFor(() => {
  const ps = Object.values(bot.store.snapshot().projects);
  return ps.length === EXPECTED && ps.every((p) => ['rendered', 'needs_attention'].includes(p.status));
}, 60 * 60_000);
const productionMin = (Date.now() - started) / 60000;
await waitFor(() => Object.values(bot.store.snapshot().deliveries ?? {}).filter((d) => d.status === 'delivered').length >= EXPECTED, 120_000);
clearInterval(mem);
const st = bot.store.snapshot();
const report = {
  mode: REFERENCE ? 'reference' : 'package',
  finished: done,
  forecast: tg.calls.map((c) => String(c.params.text ?? '')).find((t) => /Запустить|прогноз|Озвучка SpeechKit/i.test(t))?.slice(0, 400),
  productionMinutes: Math.round(productionMin * 10) / 10,
  projects: Object.values(st.projects).map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    durationSec: p.video?.durationSec,
    frames: p.video?.frames,
    size: p.video && `${p.video.width}x${p.video.height}@${p.video.fps}`,
    audio: p.video?.audio,
    renderMs: p.video?.renderMs,
    peakContainerMb: p.video?.stats?.peakContainerMb,
  })),
  jobs: Object.values(st.jobs).map((j) => ({ id: j.id, project: j.projectId, status: j.status, startedAt: j.startedAt, finishedAt: j.finishedAt, error: j.error })),
  delivered: Object.values(st.deliveries ?? {}).filter((d) => d.status === 'delivered').length,
  peakContainerWorkingSetMb: Math.round(peakWs / 1048576),
  oomKills: cgroupOomKills(),
  settings: { concurrency: env.RENDER_CONCURRENCY, gl: env.RENDER_GL, segment: env.RENDER_SEGMENT_FRAMES },
};
writeFileSync(path.join(env.CF_DATA_DIR, 'voiced-pilot-report.json'), JSON.stringify(report, null, 2));
console.log('VOICED-PILOT ' + JSON.stringify(report));
await bot.stop();
server.close();
process.exit(done ? 0 : 1);
