import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { Ledger } from '../src/core/ledger.js';
import { BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, type RecordedCall, UpdateFactory } from '../src/bot/mockTransport.js';
import { remotionRender } from '../src/bot/runner.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger, type TgUpdate } from '../src/bot/telegram.js';
import { RenderWorker } from '../src/bot/worker.js';

/**
 * Бесплатный сквозной прогон бота: настоящие обработчики, настоящая очередь на диске и НАСТОЯЩИЙ рендер Remotion,
 * но mock Telegram (ничего не отправляется в сеть) и никаких платных API.
 * Результат: out/bot-e2e/transcript.json (вход владельца → ответы бота) — по нему строятся скриншоты экранов.
 *
 *   npx tsx scripts/bot-e2e.ts            — с рендером (≈ 2 мин при 3 потоках)
 *   npx tsx scripts/bot-e2e.ts --no-render — без рендера (только экраны)
 */
const OWNER = 700000001;
const noRender = process.argv.includes('--no-render');
const outDir = path.join(PROJECT_ROOT, 'out', 'bot-e2e');
const dataDir = path.join(outDir, 'data');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const env = parseEnv({
  CF_DATA_DIR: dataDir,
  TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  BOT_ENABLED: 'true',
  RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY ?? '1',
});
const tg = new MockTelegram();
const store = new BotStore(dataDir);
const messenger = new Messenger(env, tg);
const ledger = Ledger.inDataDir(dataDir);
const logs: string[] = [];
const app = new BotApp({ env, store, messenger, ledger, onJobQueued: () => void worker.wake(), log: (l) => logs.push(l) });
let lastPct = -1;
const worker = new RenderWorker({
  env,
  store,
  messenger,
  app,
  ownerChatId: OWNER,
  progressIntervalMs: 0,
  log: (l) => logs.push(l),
  render: noRender
    ? async ({ out }) => {
        writeFileSync(out, 'no-render');
        return { file: out, ms: 0, frames: 0, segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 };
      }
    : async (a) =>
        remotionRender(env)({
          ...a,
          onEvent: (e) => {
            a.onEvent(e);
            if (e.type === 'progress' && e.total) {
              const pct = Math.floor(((e.rendered ?? 0) / e.total) * 10) * 10;
              if (pct !== lastPct) console.log(`рендер ${(lastPct = pct)}%`);
            }
          },
        }),
});
const u = new UpdateFactory(OWNER);

interface Step {
  title: string;
  input: { kind: 'text' | 'click' | 'system'; value: string };
  output: RecordedCall[];
}
const steps: Step[] = [];

async function step(title: string, input: Step['input'], upd?: TgUpdate, after?: () => Promise<void>) {
  const from = tg.calls.length;
  if (upd) await app.handleUpdate(upd);
  if (after) await after();
  steps.push({ title, input, output: tg.calls.slice(from) });
  console.log(`✔ ${title}`);
}
function lastButton(label: string): { data: string; msgId: number; text: string } {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0, text: b.text };
  }
  throw new Error(`кнопка «${label}» не найдена`);
}
async function click(title: string, label: string, after?: () => Promise<void>) {
  const b = lastButton(label);
  await step(title, { kind: 'click', value: b.text }, u.click(b.data, b.msgId), after);
}

const started = Date.now();
await step('Старт', { kind: 'text', value: '/start' }, u.text('/start'));
for (const [k, label] of Object.entries(MENU)) if (k !== 'create') await step(label.replace(/^\S+\s/, ''), { kind: 'text', value: label }, u.text(label));
await step('Создать мультфильм', { kind: 'text', value: MENU.create }, u.text(MENU.create));
await click('Сценарий «Задач +200%»', 'Задач +200%');
const dbl = lastButton('Задач +200%');
await step('Повторное нажатие «создать» (дубль не создаётся)', { kind: 'click', value: dbl.text }, u.click(dbl.data, dbl.msgId));
await click('Другой сценарий', 'Другой сценарий');
await click('Доработать (запрос замечаний)', 'Доработать');
await step('Замечания текстом', { kind: 'text', value: 'В финале пусть Геннадий подмигнёт' }, u.text('В финале пусть Геннадий подмигнёт'));
await click('Утвердить → рендер', '✅ Утвердить', () => worker.drain());
await click('Повторное нажатие «Утвердить» (без повторной задачи)', '✅ Утвердить');
await step('Мои мультфильмы (после рендера)', { kind: 'text', value: MENU.mine }, u.text(MENU.mine));
await click('Карточка мультфильма', 'Открыть');
await click('Скачать файлом', 'Скачать файлом');
await click('Утвердить видео', 'Утвердить видео');
await step('Контент-план (после утверждения)', { kind: 'text', value: MENU.plan }, u.text(MENU.plan));
await step('Чужой пользователь пишет боту (нет ответа)', { kind: 'text', value: '/start (от постороннего ID)' }, u.text('/start', 123456789));

const st = store.snapshot();
const p = Object.values(st.projects)[0]!;
const result = {
  ok: p.status === 'video_approved' && Object.keys(st.projects).length === 1 && Object.keys(st.jobs).length === 1 && (noRender || !!p.video?.compare?.ok),
  noRender,
  totalSec: (Date.now() - started) / 1000,
  project: { id: p.id, status: p.status, version: p.currentVersion, scriptHash: p.approvedHash, video: p.video, approvedVideoSha256: p.approvedVideoSha256, feedback: p.feedback, history: p.history },
  jobs: Object.values(st.jobs),
  paidCalls: ledger.readAll().filter((e) => e.paid).length,
  networkCalls: 0,
  logs,
};
writeFileSync(path.join(outDir, 'transcript.json'), JSON.stringify({ owner: OWNER, steps }, null, 1));
writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, status: p.status, compare: p.video?.compare, renderMs: p.video?.renderMs, sha256: p.video?.sha256, jobs: result.jobs.length, paidCalls: result.paidCalls }, null, 2));
if (!result.ok) process.exitCode = 1;
