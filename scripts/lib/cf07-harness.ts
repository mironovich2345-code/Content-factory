import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SpeechKitAdapter } from '../../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../../src/autopilot/controller.js';
import { KnowledgeBase } from '../../src/autopilot/kb.js';
import { MockTelegram } from '../../src/bot/mockTransport.js';
import { BotStore } from '../../src/bot/store.js';
import { Messenger } from '../../src/bot/telegram.js';
import { parseEnv } from '../../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../../src/core/budget.js';
import { Ledger } from '../../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../../src/expert/fixtures.js';
import { MiniAppService } from '../../src/miniapp/service.js';
import { FakeTtsTransport } from '../../src/production/fakeTts.js';
import { ScriptQueue } from '../../src/queue/queue.js';
import { createApp } from '../../src/server/app.js';

/**
 * Стенд Mini App в режиме очереди для проверки вёрстки и скриншотов (CF-07). Без сети и платных сервисов.
 */
export const TOKEN = '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x'; // cf-allow-fake-secret
export const OWNER = 4242;

export async function startHarness() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cf07-ui-'));
  const env = parseEnv({ CF_DATA_DIR: dir, CONTENT_SOURCE: 'queue', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', PUBLIC_BASE_URL: 'https://content-factory.example', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100', PAID_OPERATIONS_ALLOWED: 'true', QC_BUDGET_RUB: '3', QC_ENABLED: 'true', QC_AI_ENABLED: 'true', QC_VISION_CONFIRMED: 'true', QC_ASR_PROVIDER: 'openai', QC_ASR_MODEL: 'whisper-1', QC_ASR_USD_PER_MIN: '0.006', QC_IMAGE_INPUT_TOKENS: '173', OPENAI_MODEL_QC: 'gpt-6-luna', OPENAI_API_KEY: 'sk-test-fake-0000000000000000', YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', YANDEX_FOLDER_ID: 'fake-folder', YANDEX_TTS_PRICE_RUB_PER_UNIT: '0.25' }); // cf-allow-fake-secret
  const store = new BotStore(dir);
  const ledger = Ledger.inDataDir(dir);
  const kb = new KnowledgeBase(dir);
  const tg = new MockTelegram();
  const messenger = new Messenger(env, tg);
  const queue = new ScriptQueue({ env, store });
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
  const autopilot = new AutopilotController({ env, store, messenger, ledger, kb, ownerChatId: OWNER, speechkit, queue });
  const svc = new MiniAppService({ env, store, ledger, kb, autopilot, queue });

  // 4 разных сценария + один с очень длинным названием; один снят с очереди, один заблокирован
  const pack = EXPERT_PLAN_FIXTURES.map((p, i) => ({ ...p, id: `ex-${i + 1}`, ...(i === 3 ? { title: 'Очень длинное название сценария про отчёты, которые никто не читает, и совещания без повестки' } : {}) }));
  const rep = await queue.importRaw(JSON.stringify({ schema: 'cf-script-package-1', scripts: pack }), 'miniapp', 'pack.json');
  const ids = rep.accepted.map((a) => a.id);
  if (ids[2]) await queue.setRemoved(ids[2], true);
  if (ids[3]) await queue.block(ids[3], [{ code: 'content', message: 'Обещание гарантированного результата: «гарантирует повышение зарплаты»', where: 'segments[2]', hint: 'Замените формулировку и импортируйте сценарий заново' } as never]);

  const botSecret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const init = (): string => {
    const p: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: OWNER }) };
    const check = Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n');
    return new URLSearchParams({ ...p, hash: createHmac('sha256', botSecret).update(check).digest('hex') }).toString();
  };
  const app = createApp(env, { log: () => {}, miniApp: () => svc });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  return { dir, env, store, queue, svc, autopilot, base, init, ids, close: () => new Promise<void>((r) => app.close(() => r())) };
}

/* eslint-disable @typescript-eslint/no-explicit-any -- playwright подключается как предустановленная зависимость окружения */
export function playwrightEngines(): { chromium: any; webkit?: any } {
  return createRequire(import.meta.url)('playwright') as { chromium: any; webkit?: any };
}
