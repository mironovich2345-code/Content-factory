import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { Ledger } from '../src/core/ledger.js';
import { BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, type RecordedCall, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger, type TgUpdate } from '../src/bot/telegram.js';
import { EditorialController } from '../src/editorial/controller.js';

/**
 * Экраны редакции CF-03.2 на демо-данных (бесплатно): mock Telegram, без OpenAI и Tavily.
 * Результат: out/editorial-e2e/transcript.json → SCREENS_SRC=editorial-e2e npx tsx scripts/bot-screens.ts
 */
const OWNER = 700000001;
const outDir = path.join(PROJECT_ROOT, 'out', 'editorial-e2e');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(path.join(outDir, 'data'), { recursive: true });
const env = parseEnv({
  CF_DATA_DIR: path.join(outDir, 'data'),
  TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  PACKAGE_PREVIEW_RENDER: 'false',
  // тарифы как у gpt-5-mini и Tavily по открытым данным; курс — пример. Платные операции выключены.
  OPENAI_MODEL: 'gpt-5-mini',
  OPENAI_PRICE_INPUT_USD_PER_1M: '0.25',
  OPENAI_PRICE_OUTPUT_USD_PER_1M: '2',
  TAVILY_PRICE_USD_PER_CREDIT: '0.008',
  USD_RUB_RATE: '100',
});
const clock = { now: new Date('2026-12-01T06:00:00Z') };
const now = () => clock.now;
const tg = new MockTelegram();
const store = new BotStore(env.CF_DATA_DIR, now);
const messenger = new Messenger(env, tg);
const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
const editorial = new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, now });
const app = new BotApp({ env, store, messenger, ledger, editorial, now });
const u = new UpdateFactory(OWNER, () => Math.floor(clock.now.getTime() / 1000));
const steps: { title: string; input: { kind: string; value: string }; output: RecordedCall[] }[] = [];
async function step(title: string, kind: string, value: string, run: () => Promise<unknown>) {
  const from = tg.calls.length;
  await run();
  steps.push({ title, input: { kind, value }, output: tg.calls.slice(from) });
  console.log(`✔ ${title}`);
}
function btn(label: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0, text: b.text };
  }
  throw new Error(label);
}
const click = (title: string, label: string) => {
  const b = btn(label);
  return step(title, 'click', b.text, () => app.handleUpdate(u.click(b.data, b.msgId) as TgUpdate));
};

await step('Идеи: пул пуст, оценка расходов', 'text', MENU.ideas, () => app.handleUpdate(u.text(MENU.ideas)));
await click('Недельное исследование: оценка и защита бюджета', 'Исследование недели');
await click('Сценарии на неделю: пула ещё нет', 'Сценарии на неделю');
await click('Демо-данные (бесплатно)', 'демо-данными');
await step('Утреннее согласование 09:00 МСК', 'system', 'расписание: 09:00 МСК', () => editorial.tick());
await click('Полные сценарии с описаниями', 'Полные сценарии');
await click('Утвердить сценарий 1', '✅ 1');
await click('Заменить тему 2', '🔁 2');
await click('Доработать сценарий 3', '✏️ 3');
await step('Замечания текстом → предложение новой версии с оценкой', 'text', 'Сделай финал неожиданнее', () => app.handleUpdate(u.text('Сделай финал неожиданнее')));
await click('Правка описания YouTube', 'Описание YouTube');
await step('Новое описание → новая версия, снятие утверждения', 'text', 'Заголовок: Геннадий против счётчика задач', () => app.handleUpdate(u.text('Заголовок: Геннадий против счётчика задач')));
await click('Утвердить все', 'Утвердить все');
await step('Контент-план', 'text', MENU.plan, () => app.handleUpdate(u.text(MENU.plan)));
await step('Настройки', 'text', MENU.settings, () => app.handleUpdate(u.text(MENU.settings)));
writeFileSync(path.join(outDir, 'transcript.json'), JSON.stringify({ owner: OWNER, steps }, null, 1));
