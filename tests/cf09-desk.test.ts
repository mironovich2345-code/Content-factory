import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { Cf09Desk } from '../src/gptnative/desk.js';
import { ExecExchange } from '../src/gptnative/exchange.js';
import type { Llm } from '../src/gptnative/pipeline.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { syncVoiced } from '../src/production/produce.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';
import { MOCK_PACKAGE, MOCK_PLAN_CHECK_OK, mockPlanFor } from './fixtures/cf09Mock.js';

const OWNER = 777000111;
const MOCK_MATERIALS_FOR_PLAN = { lines: [{ id: 'l01', startSec: 0, durSec: 2 }] } as never;
const texts = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));

async function setup(over: Record<string, string>, sandboxOk: boolean, llmText?: string, exchange?: ExecExchange) {
  const dataDir = tmpDir();
  const env = testEnv({ CF_DATA_DIR: dataDir, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', BOT_ENABLED: 'true', PAID_OPERATIONS_ALLOWED: 'true', YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'fake-folder', ...over });
  const tg = new MockTelegram();
  const store = new BotStore(dataDir);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(dataDir);
  const tts = new FakeTtsTransport();
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts);
  const ep = compileExpert(planToScript(EXPERT_PLAN_FIXTURES[0]!, 'p34'), undefined, { direct: false });
  await syncVoiced({ env, episode: ep, projectId: 'p34', dataDir, speechkit, budget: { remainingRub: () => 100, spend: async () => {} } });
  await store.tx((s) => { (s.projects as Record<string, unknown>)['p34'] = { id: 'p34', title: 'Тест p34', versions: [{ v: 1, hash: 'h', episode: ep, source: 'owner', createdAt: 'x' }], approvedVersion: 1 }; });
  const llmCalls: string[] = [];
  const llm: Llm = { generate: async (c) => {
    llmCalls.push(c.operation);
    if (!llmText) throw new Error('тестовый обрыв');
    const text = c.operation === 'cf09.plan' ? JSON.stringify(mockPlanFor(MOCK_MATERIALS_FOR_PLAN)) : c.operation === 'cf09.plancheck' ? JSON.stringify(MOCK_PLAN_CHECK_OK) : llmText;
    return { text, costRub: 0.22 };
  } };
  const desk = new Cf09Desk({ env, store, messenger, speechkit, ownerChatId: OWNER, llm, ...(exchange ? { exchange } : {}), sandbox: async () => (sandboxOk ? { ok: true } : { ok: false, reason: 'unshare: Operation not permitted' }), listModels: async () => ['gpt-6.2-astra', 'gpt-6-luna'] });
  const app = new BotApp({ env, store, messenger, ledger, cf09: desk });
  return { env, tg, app, u: new UpdateFactory(OWNER), llmCalls, dataDir, ttsCalls: () => tts.calls.length };
}
const FULL = { OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' };

describe('CF-09.3: команды владельца в Telegram', () => {
  it('чужой пользователь не получает ответа; ключ нигде не выводится', async () => {
    const s = await setup(FULL, true);
    await s.app.handleUpdate(s.u.text('/cf09check', 555000222));
    expect(s.tg.calls).toHaveLength(0);
    await s.app.handleUpdate(s.u.text('/cf09check'));
    const all = texts(s.tg).join('\n');
    expect(all).toMatch(/gpt-6\.2-astra: |Модель gpt-6\.2-astra: доступна/);
    expect(all).toMatch(/Изоляция \(unshare\): доступна/);
    expect(all).not.toContain(FAKE.openai);
    expect(s.llmCalls).toHaveLength(0);
  });

  it('prepare: копия сценария и озвучки без новых оплат; без изоляции — пакет для рендера вне Railway', async () => {
    const s = await setup(FULL, false);
    const before = s.ttsCalls();
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    expect(s.ttsCalls()).toBe(before);
    expect(existsSync(path.join(s.dataDir, 'cf09', 'p34', 'materials.json'))).toBe(true);
    expect(existsSync(path.join(s.dataDir, 'cf09', 'p34', 'p34-package.tgz'))).toBe(true);
    expect(s.tg.calls.some((c) => c.method === 'sendDocument')).toBe(true);
  });

  it('run без изоляции: платный запуск отказывается, кнопки нет, GPT не вызывался', async () => {
    const s = await setup(FULL, false);
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09run p34'));
    expect(texts(s.tg).at(-1)).toMatch(/изоляция недоступна/);
    expect(JSON.stringify(s.tg.calls)).not.toContain('c9|go');
    expect(s.llmCalls).toHaveLength(0);
  });

  it('run без ключа/курса — отказ; с изоляцией — смета и кнопка, платный вызов только после подтверждения', async () => {
    const bad = await setup({ OPENAI_API_KEY: FAKE.openai }, true);
    await bad.app.handleUpdate(bad.u.text('/cf09prepare p34'));
    await bad.app.handleUpdate(bad.u.text('/cf09run p34'));
    expect(texts(bad.tg).at(-1)).toMatch(/USD_RUB_RATE/);

    const s = await setup(FULL, true);
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09run p34'));
    expect(s.llmCalls).toHaveLength(0);
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    const data = (m!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!.callback_data;
    expect(data).toMatch(/^c9\|go\|p34\|\d+$/);
    // чужой токен сметы — отказ без вызова
    await s.app.handleUpdate(s.u.click(data.replace(/\|\d+$/, '|1'), m!.messageId!));
    expect(s.llmCalls).toHaveLength(0);
    await s.app.handleUpdate(s.u.click(data, m!.messageId!));
    await new Promise((r) => setTimeout(r, 400));
    expect(s.llmCalls[0]).toBe('cf09.director');
    expect(existsSync(path.join(s.dataDir, 'cf09', 'p34', 'report.json'))).toBe(true);
}, 60_000);

  it('generate: смета с резервом и кнопка; Luna (по умолчанию) вызывается только после подтверждения; повторная генерация не обнуляет бюджет', async () => {
    const s = await setup(FULL, false, JSON.stringify(MOCK_PACKAGE)); // изоляции на Railway нет — для генерации она не нужна
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    expect(s.llmCalls).toHaveLength(0);
    expect(texts(s.tg).at(-1)).toMatch(/Standard: 15 ₽ на попытку = GPT 9 \+ прочее 6.*резерв 1 ₽/);
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    const data = (m!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!.callback_data;
    expect(data).toMatch(/^c9\|gen\|p34-luna\|\d+\|s$/);
    await s.app.handleUpdate(s.u.click(data, m!.messageId!));
    // CF-09.8.2: этап включает бесплатную проверку типов (первый вызов в процессе ≈1 с) — ждём завершения этапа, а не фиксированные 400 мс
    for (let i = 0; i < 100 && !texts(s.tg).some((x) => /Версия v1/.test(x)); i++) await new Promise((r) => setTimeout(r, 100));
    expect(s.llmCalls).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck']);
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    expect(texts(s.tg).at(-1)).toMatch(/уже начат/);
    expect(s.llmCalls).toHaveLength(3);
  });

  it('с включённым обменом пакет уходит в очередь исполнителя, а не в Telegram; /cf09exec показывает состояние', async () => {
    const ex = new ExecExchange(path.join(tmpDir(), 'x'), undefined);
    ex.issueToken();
    const s = await setup(FULL, false, JSON.stringify(MOCK_PACKAGE), ex);
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    await s.app.handleUpdate(s.u.click((m!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!.callback_data, m!.messageId!));
    await new Promise((r) => setTimeout(r, 400));
    expect(ex.status().queued).toBe(1);
    expect(texts(s.tg).join('\n')).toMatch(/поставлен в очередь исполнителя/);
    expect(s.tg.calls.filter((x) => x.method === 'sendDocument' && String((x.params as { caption?: string }).caption).includes('cf09-scenes')).length).toBe(0);
    await s.app.handleUpdate(s.u.text('/cf09exec'));
    expect(texts(s.tg).at(-1)).toMatch(/Исполнитель: НЕ на связи.*ждут 1.*попыток 1\/40/s);
  }, 30_000);

  it('подписи архивов экранируются (HTML), resend повторяет текущий пакет без GPT и расходов, Luna не называется Astra', async () => {
    const s = await setup(FULL, false, JSON.stringify(MOCK_PACKAGE));
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    expect(texts(s.tg).at(-1)).toMatch(/p34-luna/);
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    const kb = (m!.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]![0]!;
    expect(kb.text).toContain('Luna');
    expect(kb.text).not.toContain('Astra');
    expect(kb.callback_data).toMatch(/^c9\|gen\|p34-luna\|/);
    await s.app.handleUpdate(s.u.click(kb.callback_data, m!.messageId!));
    await new Promise((r) => setTimeout(r, 400));
    expect(s.llmCalls[0]).toBe('cf09.plan');
    const docs = s.tg.calls.filter((x) => x.method === 'sendDocument').length; // + пакет prepare без изоляции
    expect(docs).toBe(2);
    await s.app.handleUpdate(s.u.text('/cf09resend p34'));
    expect(s.llmCalls).toHaveLength(3); // GPT при resend не вызывался
    expect(s.tg.calls.filter((x) => x.method === 'sendDocument')).toHaveLength(docs + 1);
    expect(texts(s.tg).at(-1)).toMatch(/отправлен повторно.*0\.66 ₽/);
    for (const c of s.tg.calls.filter((x) => x.method === 'sendDocument')) expect(String(c.params.caption)).not.toMatch(/<[^&]/);
  });

  it('CF-09.8: /cf09resume — только после кнопки; прежний расход и тариф сохраняются, новой попыткой не считается; несвязанный эксперимент не продолжается', async () => {
    const s = await setup(FULL, true, 'не json');
    await s.app.handleUpdate(s.u.text('/cf09resume p34'));
    expect(texts(s.tg).at(-1)).toMatch(/эксперимент не начат/);
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    const kb = (m!.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]![0]!;
    await s.app.handleUpdate(s.u.click(kb.callback_data, m!.messageId!));
    await new Promise((r) => setTimeout(r, 500));
    expect(s.llmCalls).toEqual(['cf09.plan', 'cf09.director', 'cf09.repair1', 'cf09.repair2']);
    const stFile = path.join(s.dataDir, 'cf09', 'p34-luna', 'remote', 'state.json');
    const st0 = JSON.parse(readFileSync(stFile, 'utf8')) as { spentRub: number; status: string; tier: string };
    expect(st0.status).toBe('stopped');
    const before = s.llmCalls.length;
    await s.app.handleUpdate(s.u.text('/cf09resume p34'));
    expect(s.llmCalls).toHaveLength(before); // без подтверждения GPT не вызывается
    const q = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    const rk = (q!.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]![0]!;
    expect(rk.callback_data).toMatch(/^c9\|res\|p34-luna\|/);
    expect(texts(s.tg).at(-1)).toMatch(/НЕ сбрасывается/);
    await s.app.handleUpdate(s.u.click(rk.callback_data, q!.messageId!));
    await new Promise((r) => setTimeout(r, 500));
    expect(s.llmCalls.slice(before)).toEqual(['cf09.resume1.repair1', 'cf09.resume1.repair2']);
    const st1 = JSON.parse(readFileSync(stFile, 'utf8')) as { spentRub: number; tier: string };
    expect(st1.spentRub).toBeGreaterThan(st0.spentRub); expect(st1.tier).toBe(st0.tier);
    const quota = JSON.parse(readFileSync(path.join(s.dataDir, 'cf09', 'quota', `owner-${new Date().toISOString().slice(0, 7)}.json`), 'utf8')) as { attempts: number };
    expect(quota.attempts).toBe(1);
  });

  it('CF-09.8.1: /cf09resend p34 diag — неудачное задание возвращается в очередь, GPT не вызывается, бюджет и квота прежние, QC отключён', async () => {
    const ex = new ExecExchange(path.join(tmpDir(), 'x'), undefined);
    ex.issueToken();
    const s = await setup(FULL, false, JSON.stringify(MOCK_PACKAGE), ex);
    await s.app.handleUpdate(s.u.text('/cf09prepare p34'));
    await s.app.handleUpdate(s.u.text('/cf09generate p34'));
    const m = [...s.tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    await s.app.handleUpdate(s.u.click((m!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!.callback_data, m!.messageId!));
    await new Promise((r) => setTimeout(r, 400));
    const job = ex.claim('vm')!;
    ex.fail(job.jobId, job.sig, '[chromium] Target closed', true);
    expect(ex.status().failed).toBe(1);
    const calls = s.llmCalls.length;
    const stFile = path.join(s.dataDir, 'cf09', 'p34-luna', 'remote', 'state.json');
    const spent = (JSON.parse(readFileSync(stFile, 'utf8')) as { spentRub: number }).spentRub;
    await s.app.handleUpdate(s.u.text('/cf09resend p34 diag'));
    expect(texts(s.tg).at(-1)).toMatch(/ДИАГНОСТИЧЕСКИЙ рендер.*GPT не вызывался/s);
    expect(s.llmCalls.length).toBe(calls);
    expect(ex.status().queued).toBe(1); expect(ex.status().failed).toBe(0);
    const st = JSON.parse(readFileSync(stFile, 'utf8')) as { spentRub: number; diagnostic: boolean; resends: number };
    expect(st.spentRub).toBe(spent); expect(st.diagnostic).toBe(true); expect(st.resends).toBe(1);
    const quota = JSON.parse(readFileSync(path.join(s.dataDir, 'cf09', 'quota', `owner-${new Date().toISOString().slice(0, 7)}.json`), 'utf8')) as { attempts: number };
    expect(quota.attempts).toBe(1);
    await s.app.handleUpdate(s.u.text('/cf09exec'));
    expect(texts(s.tg).at(-1)).toMatch(/Target closed/);
  }, 30_000);
});
