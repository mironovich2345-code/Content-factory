import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { parseEnv } from '../config/env.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { Ledger } from '../core/ledger.js';
import { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import { DeliveryWorker } from './delivery.js';
import { BotApp, MENU } from './handlers.js';
import { MockTelegram, type RecordedCall, UpdateFactory } from './mockTransport.js';
import { BotStore } from './store.js';
import { Messenger } from './telegram.js';
import { type RenderFn, RenderWorker } from './worker.js';
import { EditorialController } from '../editorial/controller.js';
import { fakeProblems, fakeStoryboard } from '../editorial/fixtures.js';
import { validateScript } from '../editorial/library.js';
import { mergeProblems } from '../editorial/research.js';
import { emptyEditorial } from '../editorial/types.js';
import { FakeTtsTransport } from '../production/fakeTts.js';
import { episodeDurationSec } from '../video/engine/schema.js';
import type { RenderOutcome } from '../video/renderRunner.js';


/**
 * UX-аудит Telegram-бота (CF-03.3.4): все пользовательские сценарии на имитации Telegram (бесплатно, без сети):
 * меню, создание и карточка, подтверждение расходов, производство с прогрессом, видео, замечания, утверждение,
 * «Мои мультфильмы», сбой и повтор, утренний пакет, производство пакета, идеи и платные предложения.
 * Возвращает каждое сообщение бота: текст, видимую длину, кнопки, новое это сообщение или правка.
 * Используется скриптом scripts/bot-audit.ts (примеры «до/после») и тестом tests/bot-ux.test.ts (правила).
 */
export interface AuditOut {
  kind: 'new' | 'edit' | 'video' | 'toast';
  messageId?: number;
  text: string;
  len: number;
  buttons: string[];
}
export interface AuditFlow {
  title: string;
  /** Сообщения, открытые кнопками «Подробнее» / «Сценарий» — им можно быть длинными. */
  expanded?: boolean;
  out: AuditOut[];
}

export async function runBotAudit(dataDir: string, configureWorker?: (worker: RenderWorker) => void): Promise<AuditFlow[]> {
  const OWNER = 700000001;
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
const env = parseEnv({
  CF_DATA_DIR: dataDir,
  TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  QC_ENABLED: 'true',
  QC_AI_ENABLED: 'true',
  QC_VISION_CONFIRMED: 'true',
  QC_ASR_PROVIDER: 'openai',
  QC_ASR_MODEL: 'whisper-1',
  QC_ASR_USD_PER_MIN: '0.000001',
  QC_IMAGE_INPUT_TOKENS: '1',
  OPENAI_MODEL_QC: 'gpt-6-luna',
  OPENAI_API_KEY: 'sk-test-fake-0000000000000000', // cf-allow-fake-secret
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', // cf-allow-fake-secret
  YANDEX_FOLDER_ID: 'fake-folder',
  USD_RUB_RATE: '100',
  TAVILY_PRICE_USD_PER_CREDIT: '0.008',
  // аудит имитирует последовательность платных шагов в одном дне: лимит поднят только в этом сценарии (в боевых настройках 20 ₽)
  BUDGET_DAILY_RUB: '60',
});
const tg = new MockTelegram();
const store = new BotStore(env.CF_DATA_DIR);
const messenger = new Messenger(env, tg);
const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
let failNext = false;
const render: RenderFn = async ({ episode, out, workDir, onEvent }) => {
  rmSync(workDir, { recursive: true, force: true });
  if (failNext) {
    failNext = false;
    throw new Error('Protocol error (Runtime.callFunctionOn): Target closed — chromium упал на кадре 412');
  }
  const sec = episodeDurationSec(episode);
  onEvent({ type: 'stage', stage: 'frames', frames: 0, total: Math.round(sec * 30) } as never);
  onEvent({ type: 'progress', frames: Math.round(sec * 15), total: Math.round(sec * 30) } as never);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:s=108x192:r=30:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  return { file: out, ms: 95_000, frames: Math.round(sec * 30), segments: 4, reusedSegments: 0, peakGroupRss: 7e8, peakCgroupUsage: 1.1e9, peakCgroupWorkingSet: 1.1e9, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
};
const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
const editorial = new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, speechkit, onRenderQueued: () => void worker.wake() });
deps.editorial = editorial;
const app = new BotApp(deps);
const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0] });
deps.delivery = delivery;
const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0, onProjectRendered: (pid) => void editorial.onProjectRendered(pid) });
configureWorker?.(worker);
const u = new UpdateFactory(OWNER);

type Out = AuditOut;
const flows: AuditFlow[] = [];
const textOf = (c: RecordedCall) => String(c.params.text ?? c.params.caption ?? '');
const buttonsOf = (c: RecordedCall) =>
  ((c.params.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard ?? []).flat().map((b) => b.text);
const visible = (t: string) => t.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function flow(title: string, run: () => Promise<unknown>, expanded = false) {
  const from = tg.calls.length;
  await run();
  const out: Out[] = [];
  for (const c of tg.calls.slice(from)) {
    if (c.method === 'sendMessage') out.push({ kind: 'new', messageId: c.messageId, text: textOf(c), len: [...visible(textOf(c))].length, buttons: buttonsOf(c) });
    else if (c.method === 'editMessageText') out.push({ kind: 'edit', messageId: Number(c.params.message_id), text: textOf(c), len: [...visible(textOf(c))].length, buttons: buttonsOf(c) });
    else if (c.method === 'sendVideo' || c.method === 'sendDocument') out.push({ kind: 'video', text: textOf(c), len: [...visible(textOf(c))].length, buttons: buttonsOf(c) });
    else if (c.method === 'answerCallbackQuery' && c.params.text) out.push({ kind: 'toast', text: String(c.params.text), len: [...String(c.params.text)].length, buttons: [] });
  }
  flows.push({ title, out, ...(expanded ? { expanded } : {}) });
}
function button(lbl: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(lbl));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? Number(c.params.message_id ?? 0) };
  }
  throw new Error(`нет кнопки «${lbl}»`);
}
const click = async (lbl: string) => {
  const b = button(lbl);
  await app.handleUpdate(u.click(b.data, b.msgId));
};
const drain = async () => {
  await worker.drain();
  await delivery.drain();
};
const tryClick = async (lbl: string) => {
  try {
    await click(lbl);
  } catch {
    /* кнопки может не быть в этой версии интерфейса */
  }
};

await flow('Старт: /start', () => app.handleUpdate(u.text('/start')));
for (const v of Object.values(MENU)) await flow(`Меню: ${v}`, () => app.handleUpdate(u.text(v)));
await flow('Создать мультфильм → эталон GENNADY 3.0 (карточка сценария)', async () => {
  await app.handleUpdate(u.text(MENU.create));
  await click('ИИ: больше работы');
});
await flow(
  'Карточка → «Подробнее» / «Сценарий»',
  async () => {
    await tryClick('Подробнее');
    await tryClick('Сценарий');
  },
  true,
);
await flow('Утвердить → прогноз расходов', () => click('Утвердить'));
await flow('Запустить за ≈ X ₽ → производство, прогресс, видео', async () => {
  await click('Запустить за');
  await drain();
});
await flow('Видео: «Доработать» → текст', async () => {
  await click('Доработать');
  await app.handleUpdate(u.text('Сделать финал на секунду длиннее'));
});
await flow('Видео: «Утвердить»', () => click('Утвердить'));
await flow('Мои мультфильмы → открыть', async () => {
  await app.handleUpdate(u.text(MENU.mine));
  try {
    await click('Открыть');
  } catch {
    await click('Почему после ИИ');
  }
});
await flow('Сбой рендера → объяснение → «Повторить»', async () => {
  await app.handleUpdate(u.text(MENU.create));
  await click('Срочно. 23:47');
  await click('Утвердить');
  failNext = true;
  await click('Запустить за');
  await drain();
  await click('Повторить');
  await drain();
});
await flow('Редакция: утренний пакет (4 темы)', async () => {
  await store.tx((st) => {
    const e = (st.editorial ??= emptyEditorial());
    mergeProblems(e, fakeProblems(4), { week: 'W', origin: 'research', now: 'n' }, 25);
    Object.values(e.problems).forEach((p, i) => {
      const id = `ls${++e.seq}`;
      const val = validateScript(env, fakeStoryboard(i), id, 1);
      e.scripts[id] = { id, problemId: p.id, week: 'W', angle: 'main', status: 'ready', versions: [{ ...val.version!, source: 'openai', createdAt: 'n' }], current: 1, forecastRub: 2, createdAt: `2026-12-01T00:0${i}:00Z` };
    });
  });
  await editorial.sendDigest({ force: true });
});
await flow('Пакет: «Утвердить все» → прогноз → запуск → 4 видео → итог', async () => {
  await click('Утвердить все');
  await click('Запустить за');
  await drain();
});
await flow('Идеи: исследование недели (предложение с оценкой)', async () => {
  await app.handleUpdate(u.text(MENU.ideas));
  await click('Исследование');
});
await flow('Идеи: сценарии на неделю (предложение с оценкой)', async () => {
  await app.handleUpdate(u.text(MENU.ideas));
  await click('📚 Сценарии');
});
await flow('Неизвестный текст', () => app.handleUpdate(u.text('привет')));
  return flows;
}
