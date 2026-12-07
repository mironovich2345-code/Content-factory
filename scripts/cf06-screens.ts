import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import type { AutopilotRun } from '../src/autopilot/types.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { MockTelegram } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { menuKeyboard } from '../src/bot/handlers.js';
import { parseEnv } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { MiniAppService } from '../src/miniapp/service.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { createApp } from '../src/server/app.js';

/**
 * Скриншоты нового интерфейса CF-05.2 на моках: Mini App (390×844) и чат Telegram (HTML-отрисовка реальных сообщений бота).
 * Запросов к платным сервисам нет. Результат: docs/cf06/*.png
 *   npx tsx scripts/cf06-screens.ts
 */
const OUT = path.resolve('docs/cf06');
mkdirSync(OUT, { recursive: true });
const dir = mkdtempSync(path.join(os.tmpdir(), 'cf06-'));
const TOKEN = '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x'; // cf-allow-fake-secret
const OWNER = 4242;
const NOW = new Date();
const env = parseEnv({ CF_DATA_DIR: dir, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', PUBLIC_BASE_URL: 'https://content-factory.example', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', TAVILY_PRICE_USD_PER_CREDIT: '0.008', PAID_OPERATIONS_ALLOWED: 'true', QC_ENABLED: 'true', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', QC_ASR_USD_PER_MIN: '0.006', QC_IMAGE_INPUT_TOKENS: '173', OPENAI_MODEL_QC: 'gpt-6-luna', OPENAI_API_KEY: 'sk-test-fake-0000000000000000', TAVILY_API_KEY: 'tvly-fake-000000', YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', YANDEX_FOLDER_ID: 'fake-folder', YANDEX_TTS_PRICE_RUB_PER_UNIT: '0.25' }); // cf-allow-fake-secret
const store = new BotStore(dir);
const ledger = Ledger.inDataDir(dir);
const kb = new KnowledgeBase(dir);
const tg = new MockTelegram();
const messenger = new Messenger(env, tg);
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
const autopilot = new AutopilotController({ env, store, messenger, ledger, kb, ownerChatId: OWNER, speechkit });
const svc = new MiniAppService({ env, store, ledger, kb, autopilot });

// --- данные для экранов: готовые ролики, публикации, завершённый цикл
const mp4 = path.join(dir, 'demo.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2563eb:s=216x384:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
const titles = ['Совещание, которое могло быть письмом', 'Почта на триста писем', 'Новенький с ИИ', 'Отчёт, который никто не читает'];
await autopilot.createOffer(); // бесплатный резерв из 50 тем
await store.tx((s) => {
  const iso = NOW.toISOString();
  titles.forEach((t, i) => {
    s.projects[`p${i + 1}`] = { id: `p${i + 1}`, title: t, status: 'video_ready', versions: [], currentVersion: 1, feedback: [], history: [], token: 't', createdAt: iso, updatedAt: iso, video: { file: mp4, sha256: `s${i}`, bytes: 1, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 60, durationSec: 52 - i * 2, qc: { verdict: i === 3 ? 'rework' : 'accept', score: 88 - i * 3, critical: 0, major: i === 3 ? 1 : 0, minor: i, costRub: 0, visionRub: 0, asrRub: 0, notRun: [], reportFile: '' } }, autopilot: { runId: 'ap1', topicId: `kt${i + 1}`, slot: 'proven', traits: {} as never, captions: { youtube: { title: t, caption: 'Разбираем проблему и даём три шага. Подпишитесь!', tags: [], cta: '' }, instagram: { title: t, caption: 'Три шага. Напишите «КАК» в директ.', tags: [], cta: '' } }, reworks: 0 } } as never;
  });
  const a = (s.autopilot ??= { seq: 1, runs: {} });
  const run = { id: 'ap1', token: 'tok1', status: 'running', stage: 'produce', createdAt: iso, startedAt: iso, count: 4, strategyVersion: 1, limitations: ['новости не обновлялись: кеш новостей свеж (1.0 дн. из 3)'], selected: [], scriptIds: [], items: Object.fromEntries(titles.map((t, i) => [`p${i + 1}`, { projectId: `p${i + 1}`, topicId: `kt${i + 1}`, title: t, category: 'practical', slot: 'proven', reworks: 0, state: i < 2 ? 'ready' : i === 2 ? 'rendering' : 'queued' }])), done: {}, log: [] } as unknown as AutopilotRun;
  run.budget = { totalRub: 6.1, expectedRub: 5.1, researchRub: 0, trendseeRub: 0, annotateRub: 0, refillRub: 0, scriptsRub: 0.9, voiceRub: 3.4, qcRub: 0, reworkReserveRub: 1, meterRub: 0.9 };
  a.runs.ap1 = run;
  s.publications = { u1: { id: 'u1', key: 'k', planId: 'pl', projectId: 'p1', platform: 'youtube', videoSha256: 's0', title: titles[0]!, scheduledAt: iso, status: 'published', attempts: 1, url: 'https://youtu.be/x', publishedAt: iso, stats: { h24: { at: iso, metrics: { views: 1240, likes: 96, comments: 11 }, unavailable: [] } } } } as never;
});

await autopilot.activateAutonomy(OWNER, { mode: 'auto_produce', videos: 4, maxRunRub: 20, ack: true });
const botSecret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
function init(): string {
  const p: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: OWNER }) };
  const check = Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n');
  return new URLSearchParams({ ...p, hash: createHmac('sha256', botSecret).update(check).digest('hex') }).toString();
}
const app = createApp(env, { log: () => {}, miniApp: () => svc });
await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

// playwright предустановлен в окружении, как зависимость проекта не заводится
interface Pw { goto(u: string): Promise<void>; waitForSelector(s: string): Promise<void>; screenshot(o: object): Promise<void>; reload(): Promise<void>; getByText(t: string): { click(): Promise<void>; first(): { click(): Promise<void> } }; click(s: string): Promise<void>; waitForTimeout(ms: number): Promise<void>; setContent(h: string): Promise<void> }
interface Ctx { addInitScript(s: string): Promise<void>; route(p: string, h: (r: { fulfill(o: object): Promise<void> }) => Promise<void>): Promise<void>; newPage(): Promise<Pw> }
interface Browser { newContext(o: object): Promise<Ctx>; close(): Promise<void> }
const { chromium } = createRequire(import.meta.url)('playwright') as { chromium: { launch(o?: object): Promise<Browser> } };
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await ctx.addInitScript(`window.Telegram={WebApp:{initData:${JSON.stringify(init())},ready(){},expand(){}}}`);
await ctx.route('https://telegram.org/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
const page = await ctx.newPage();
await page.goto(`${base}/app`);
await page.waitForSelector('.big');
await page.screenshot({ path: path.join(OUT, 'miniapp-1-home.png') });
// запуск: активный цикл заменим для экрана «сметы» — показываем предложение на чистом состоянии
await store.tx((s) => void (s.autopilot!.runs.ap1!.status = 'done'));
await page.reload();
await page.waitForSelector('text=Запустить производство');
await page.getByText('▶️ Запустить производство').click();
await page.waitForTimeout(1200);
await page.screenshot({ path: path.join(OUT, 'miniapp-2-launch.png'), fullPage: true });
await page.getByText('Назад').first().click();
for (const [id, name] of [['content', '3-content'], ['analytics', '4-analytics'], ['costs', '5-costs'], ['settings', '6-settings']] as const) {
  await page.click(`#t-${id}`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, `miniapp-${name}.png`), fullPage: true });
}
await browser.close();
app.close();
console.log('готово:', OUT);

process.exit(0);
