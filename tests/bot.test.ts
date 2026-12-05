import { mockPassedReview } from './visualQaFixture.js';
import { NOTICE_MAX, visibleLength } from '../src/bot/ui.js';
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Ledger } from '../src/core/ledger.js';
import { PublishingDisabledError } from '../src/core/errors.js';
import { loadEpisode } from '../src/bot/catalog.js';
import { assertCanPublish, BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { botStartBlockers, startBot } from '../src/bot/runner.js';
import { BotStore, episodeHash } from '../src/bot/store.js';
import { Messenger, splitMessage } from '../src/bot/telegram.js';
import { MAX_RESTART_RESUMES } from '../src/bot/types.js';
import { type RenderOutcome, RenderFailure } from '../src/video/renderRunner.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { TelegramUploadError } from '../src/bot/telegram.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { FAKE, testEnv } from './helpers.js';

const OWNER = 777000111;
const STRANGER = 555000222;

function fakeOutcome(file: string): RenderOutcome {
  return { file, ms: 1234, frames: 1185, segments: 4, reusedSegments: 0, peakGroupRss: 9e8, peakCgroupUsage: 1.5e9, peakCgroupWorkingSet: 1.1e9, leftoverProcesses: 0, oomKills: 0, bundleMs: 0, browserMs: 0 };
}

function setup(overrides: Record<string, string> = {}, render?: RenderFn) {
  const env = testEnv({ QC_ENABLED: 'true', TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', BOT_ENABLED: 'true', ...overrides });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  let renders = 0;
  const fakeRender: RenderFn = async ({ out, onEvent }) => {
    renders++;
    await new Promise((r) => setTimeout(r, 5)); // настоящий рендер асинхронный
    onEvent({ type: 'stage', stage: 'bundle', detail: 'готовая сборка из образа' });
    onEvent({ type: 'stage', stage: 'browser' });
    onEvent({ type: 'progress', rendered: 600, encoded: 590, total: 1185 });
    onEvent({ type: 'mem', groupRss: 900 * 1048576, cgroupWorkingSet: 1100 * 1048576 });
    writeFileSync(out, Buffer.from(`fake-mp4-${renders}`));
    onEvent({ type: 'progress', rendered: 1185, encoded: 1185, total: 1185 });
    onEvent({ type: 'stage', stage: 'encoding' });
    return fakeOutcome(out);
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0, 0, 0] });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, render: render ?? fakeRender, ownerChatId: OWNER, progressIntervalMs: 0 });
  mockPassedReview(worker);
  const u = new UpdateFactory(OWNER);
  const drain = async () => {
    await worker.drain();
    await delivery.drain();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { env, tg, store, app, worker, delivery, drain, u, renders: () => renders };
}

const lastKeyboard = (tg: MockTelegram) => {
  const m = [...tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard?.length);
  return { msgId: m?.messageId ?? 0, kb: (m?.params.reply_markup as { inline_keyboard: { text: string; callback_data?: string }[][] }).inline_keyboard };
};
const button = (tg: MockTelegram, label: string) => {
  const { kb, msgId } = lastKeyboard(tg);
  const b = kb.flat().find((x) => x.text.includes(label));
  if (!b?.callback_data) throw new Error(`нет кнопки ${label}`);
  return { data: b.callback_data, msgId };
};
const texts = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
/** Текст за кнопкой «Подробнее» последнего сообщения с такой кнопкой (CF-03.3.4). */
function detailsText(s: { tg: MockTelegram; store: BotStore }, lbl = 'Подробнее'): string {
  const b = button(s.tg, lbl);
  return s.store.snapshot().details![b.data.split('|')[1]!]!.text;
}
const answers = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text ?? ''));

async function createProject(s: ReturnType<typeof setup>) {
  await s.app.handleUpdate(s.u.text(MENU.create));
  const b = button(s.tg, 'Задач +200%');
  await s.app.handleUpdate(s.u.click(b.data, b.msgId));
  return Object.values(s.store.snapshot().projects)[0]!;
}

describe('бот: доступ только владельцу', () => {
  it('сообщения чужих ID игнорируются без ответа', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/start', STRANGER));
    await s.app.handleUpdate(s.u.text(MENU.costs, STRANGER));
    expect(s.tg.calls).toHaveLength(0);
  });

  it('владелец в групповом чате не обслуживается', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/start', OWNER, 'supergroup'));
    expect(s.tg.calls).toHaveLength(0);
  });

  it('чужое нажатие кнопки — только «Нет доступа», без действия', async () => {
    const s = setup();
    const p = await createProject(s);
    s.tg.clear();
    await s.app.handleUpdate(s.u.click(`sa|${p.id}|1|${p.token}`, 1, STRANGER));
    expect(answers(s.tg)).toEqual(['Нет доступа']);
    expect(texts(s.tg)).toHaveLength(0);
    expect(s.store.snapshot().projects[p.id]!.status).toBe('script_ready');
  });

  it('Messenger не пишет чужим и при выключенном TELEGRAM_SEND_ENABLED', async () => {
    const s = setup();
    const m = new Messenger(s.env, s.tg);
    await expect(m.send(STRANGER, 'x')).rejects.toBeInstanceOf(PublishingDisabledError);
    const off = setup({ TELEGRAM_SEND_ENABLED: 'false' });
    await expect(new Messenger(off.env, off.tg).send(OWNER, 'x')).rejects.toBeInstanceOf(PublishingDisabledError);
    expect(s.tg.calls).toHaveLength(0);
  });
});

describe('бот: меню и экраны', () => {
  it('CF-05.2: /start показывает только «Запустить производство»; «Открыть Mini App» — когда Mini App готов (https-адрес и токен бота); прежние разделы работают по тексту', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/start'));
    const kb = s.tg.calls[0]!.params.reply_markup as { keyboard: { text: string; web_app?: { url: string } }[][] };
    expect(kb.keyboard.flat().map((b) => b.text)).toEqual(['▶️ Запустить производство']);
    const ready = setup({ PUBLIC_BASE_URL: 'https://cf.example.app' });
    await ready.app.handleUpdate(ready.u.text('/start'));
    const kb2 = ready.tg.calls[0]!.params.reply_markup as { keyboard: { text: string; web_app?: { url: string } }[][] };
    expect(kb2.keyboard.flat().map((b) => b.text)).toEqual(['▶️ Запустить производство', '📱 Открыть Mini App']);
    expect(kb2.keyboard[1]![0]!.web_app).toEqual({ url: 'https://cf.example.app/app' });
    const off = setup({ PUBLIC_BASE_URL: 'https://cf.example.app', MINIAPP_ENABLED: 'false' });
    await off.app.handleUpdate(off.u.text('/start'));
    expect((off.tg.calls[0]!.params.reply_markup as { keyboard: unknown[][] }).keyboard.flat()).toHaveLength(1);
    // бизнес-логика прежних разделов не удалена
    ready.tg.clear();
    await ready.app.handleUpdate(ready.u.text(MENU.costs));
    expect(texts(ready.tg).length).toBeGreaterThan(0);
  });

  it('каждый экран отвечает, а все кнопки обрабатываются (нет «мёртвых» кнопок)', async () => {
    const s = setup();
    await createProject(s);
    const known = new Set(['scr', 'new', 'open', 'full', 'sa', 'sf', 'sx', 'so', 'va', 'vf', 'vd', 'vs', 'rr', 'dt']);
    for (const label of Object.values(MENU)) {
      s.tg.clear();
      await s.app.handleUpdate(s.u.text(label));
      expect(texts(s.tg).length, label).toBeGreaterThan(0);
      for (const c of s.tg.calls) {
        const kb = (c.params.reply_markup as { inline_keyboard?: { callback_data?: string }[][] } | undefined)?.inline_keyboard ?? [];
        for (const b of kb.flat()) {
          expect(b.callback_data && known.has(b.callback_data.split('|')[0]!), `${label}: ${b.callback_data}`).toBe(true);
          expect(Buffer.byteLength(b.callback_data!)).toBeLessThanOrEqual(64);
        }
      }
    }
  });

  it('экраны меню короткие (≤ 250 символов), подробности — за кнопкой «Подробнее»', async () => {
    const s = setup();
    for (const label of Object.values(MENU)) {
      s.tg.clear();
      await s.app.handleUpdate(s.u.text(label));
      for (const t of texts(s.tg)) expect(visibleLength(t), label).toBeLessThanOrEqual(NOTICE_MAX);
    }
    await s.app.handleUpdate(s.u.text(MENU.ideas));
    expect(lastKeyboard(s.tg).kb.flat().map((b) => b.text)).toContain('▶️ Задач +200%, зарплата +0%');
    await s.app.handleUpdate(s.u.text(MENU.settings));
    expect(detailsText(s)).toContain('Публикация: <b>выключена</b>');
  });

  it('сценарий: полный текст, раскадровка, диалоги, длительность и расчёт расходов', async () => {
    const s = setup();
    await createProject(s);
    // карточка — одно короткое сообщение: длительность, цена озвучки, проверка и решение
    const card = texts(s.tg).at(-1)!;
    expect(visibleLength(card)).toBeLessThanOrEqual(NOTICE_MAX);
    expect(card).toMatch(/40 с · озвучка ≈ \d+,\d{2} ₽/);
    expect(lastKeyboard(s.tg).kb.flat().map((b) => b.text)).toEqual(['✅ Утвердить', '✏️ Доработать', '🔁 Другой', '🗑 Отклонить', '📖 Сценарий', 'ℹ️ Подробнее']);
    // «Подробнее» — длительность и расходы, «Сценарий» — раскадровка и диалоги
    const det = detailsText(s);
    for (const part of ['Длительность', '39,5 с', 'Расходы на производство', 'Этот прогон (CF-03.1): <b>0,00 ₽', 'SpeechKit']) expect(det).toContain(part);
    const sc = button(s.tg, '📖 Сценарий');
    s.tg.clear();
    await s.app.handleUpdate(s.u.click(sc.data, sc.msgId));
    const all = texts(s.tg).join('\n');
    for (const part of ['Сценарий и раскадровка', 'Диалоги', 'Терпи. Я пятый год терплю.']) expect(all).toContain(part);
    for (const t of texts(s.tg)) expect(t.length).toBeLessThan(4096);
  });

  it('splitMessage режет длинный текст на части < 4096', () => {
    const parts = splitMessage(Array.from({ length: 400 }, (_, i) => `строка ${i} ${'x'.repeat(30)}`).join('\n'));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThan(4096);
  });
});

describe('бот: идемпотентность и устаревшие кнопки', () => {
  it('двойное нажатие «создать» не создаёт второй мультфильм', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text(MENU.create));
    const b = button(s.tg, 'Задач +200%');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    expect(Object.keys(s.store.snapshot().projects)).toHaveLength(1);
    expect(answers(s.tg).at(-1)).toMatch(/Уже создан/);
  });

  it('двойное нажатие «Утвердить» ставит одну задачу и один рендер', async () => {
    const s = setup();
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    const st = s.store.snapshot();
    expect(Object.values(st.jobs)).toHaveLength(1);
    expect(s.renders()).toBe(1);
    expect(st.projects[p.id]!.status).toBe('rendered');
    expect(answers(s.tg)).toContain('Уже выполнено или устарело. Сейчас: ⚙️ рендер');
  });

  it('повтор того же update_id не обрабатывается; offset сохраняется на диске', async () => {
    const s = setup();
    const upd = s.u.text('/start');
    await s.app.handleUpdate(upd);
    await s.app.handleUpdate(upd);
    expect(texts(s.tg)).toHaveLength(1);
    expect(new BotStore(s.env.CF_DATA_DIR).snapshot().offset).toBe(upd.update_id + 1);
  });

  it('кнопка устаревшей версии/токена не срабатывает', async () => {
    const s = setup();
    const p = await createProject(s);
    const approveOld = button(s.tg, 'Утвердить');
    // замечания меняют статус и токен
    const fb = button(s.tg, 'Доработать');
    await s.app.handleUpdate(s.u.click(fb.data, fb.msgId));
    await s.app.handleUpdate(s.u.text('Сделай шефа злее'));
    let cur = s.store.snapshot().projects[p.id]!;
    expect(cur.status).toBe('revision_requested');
    expect(cur.feedback[0]).toMatchObject({ target: 'script', version: 1, text: 'Сделай шефа злее' });
    await s.app.handleUpdate(s.u.click(approveOld.data, approveOld.msgId));
    expect(answers(s.tg).at(-1)).toMatch(/устарело/);
    // кнопка с другой версией
    await s.app.handleUpdate(s.u.click(`sa|${p.id}|2|${cur.token}`, 1));
    expect(answers(s.tg).at(-1)).toMatch(/v2, актуальная — v1/);
    cur = s.store.snapshot().projects[p.id]!;
    expect(cur.status).toBe('revision_requested');
    expect(Object.keys(s.store.snapshot().jobs)).toHaveLength(0);
  });

  it('устаревшие сообщения (бот был выключен) не исполняются', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/start', OWNER, 'private', Math.floor(Date.now() / 1000) - 3600));
    expect(s.tg.calls).toHaveLength(0);
  });
});

describe('бот: сквозной цикл без платных API (mock рендер)', () => {
  it('утверждение → рендер → видео с кнопками → утверждение конкретного sha256', async () => {
    const s = setup();
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    const video = s.tg.calls.find((c) => c.method === 'sendVideo')!;
    expect(video.params.chat_id).toBe(String(OWNER));
    expect(String(video.params.caption)).toContain('без звука, 0 ₽');
    expect(visibleLength(String(video.params.caption))).toBeLessThanOrEqual(NOTICE_MAX);
    expect(s.tg.calls.some((c) => c.method === 'editMessageText' && String(c.params.text).includes('готов за'))).toBe(true);
    const done = s.store.snapshot().projects[p.id]!;
    expect(done.video!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(done.video!.telegramFileId).toMatch(/^mock-file-/);

    // подмена sha (видео заменено) — отказ
    await s.app.handleUpdate(s.u.click(`va|${p.id}|000000000000|${done.token}`, video.messageId!));
    expect(answers(s.tg).at(-1)).toMatch(/не найдено|заменено/);
    expect(() => assertCanPublish(s.env, s.store.snapshot().projects[p.id]!, 'youtube')).toThrow(/не утверждено/);

    const va = button(s.tg, '✅ Утвердить');
    await s.app.handleUpdate(s.u.click(va.data, va.msgId));
    await s.app.handleUpdate(s.u.click(va.data, va.msgId));
    const fin = s.store.snapshot().projects[p.id]!;
    expect(fin.status).toBe('video_approved');
    expect(fin.approvedVideoSha256).toBe(fin.video!.sha256);
    expect(fin.history.filter((h) => h.to === 'video_approved')).toHaveLength(1);
    // даже утверждённое видео не публикуется: этап не разрешает публикацию
    expect(() => assertCanPublish(s.env, fin, 'youtube')).toThrow(PublishingDisabledError);
    expect(s.tg.calls.some((c) => /upload|publish/i.test(c.method))).toBe(false);
  });

  it('ошибка рендера: без автоповтора, понятная причина, кнопка повтора; повтор не создаёт дубликат', async () => {
    let n = 0;
    let fail = true;
    const s = setup({}, async ({ out, onEvent }) => {
      n++;
      onEvent({ type: 'stage', stage: 'frames' });
      onEvent({ type: 'progress', rendered: 74, encoded: 70, total: 1185 });
      if (fail) throw new RenderFailure('waiting for the page to render the React component at frame 74 failed: timeout 33000ms exceeded', 'frames', 74, 'frame-timeout', 1.9e9, 1.95e9);
      writeFileSync(out, 'ok');
      return fakeOutcome(out);
    });
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    expect(n).toBe(1);
    const st = s.store.snapshot();
    expect(st.projects[p.id]!.status).toBe('needs_attention');
    const job = Object.values(st.jobs)[0]!;
    expect(job.status).toBe('failed');
    expect(job.diagnosis).toMatchObject({ stage: 'Рендер кадров', frame: 74, totalFrames: 1185, kind: 'frame-timeout' });
    // коротко и человеческим языком; технический диагноз — в «Подробнее»
    const msg = texts(s.tg).at(-1)!;
    expect(msg).toContain('не собран: сборка видео не уложилась во время');
    expect(visibleLength(msg)).toBeLessThanOrEqual(NOTICE_MAX);
    const det = detailsText(s);
    expect(det).toContain('кадр 74 из 1185');
    expect(det).toContain('тайм-аут кадра');
    expect(det).toContain('Автоматический повтор не выполняется');
    // карточка показывает ошибку, диагноз — в её «Подробнее»
    await s.app.handleUpdate(s.u.text(MENU.mine));
    const open = button(s.tg, 'Задач +200%');
    await s.app.handleUpdate(s.u.click(open.data, open.msgId));
    expect(texts(s.tg).at(-1)).toContain('Ошибка: сборка видео не уложилась во время');
    expect(detailsText(s)).toContain('Последняя ошибка');
    // повтор после «исправления»
    fail = false;
    const rr = button(s.tg, 'Повторить');
    await s.app.handleUpdate(s.u.click(rr.data, rr.msgId));
    await s.app.handleUpdate(s.u.click(rr.data, rr.msgId));
    await s.drain();
    const fin = s.store.snapshot();
    expect(n).toBe(2);
    expect(Object.keys(fin.projects)).toHaveLength(1);
    expect(fin.projects[p.id]!.status).toBe('rendered');
    expect(fin.projects[p.id]!.approvedHash).toBe(p.versions[0]!.hash);
    expect(Object.values(fin.jobs).map((j) => j.status).sort()).toEqual(['done', 'failed']);
  });

  it('сегментный рендер: этап «Рендер кадров» не отмечается выполненным до конца', async () => {
    const s = setup({}, async ({ out, onEvent }) => {
      await new Promise((r) => setTimeout(r, 5));
      const seg = (index: number) => ({ index, count: 2 });
      for (const st of ['prepare', 'bundle', 'browser', 'frames'] as const) onEvent({ type: 'stage', stage: st, segment: seg(1) });
      onEvent({ type: 'progress', rendered: 300, encoded: 300, total: 600, segment: seg(1) });
      onEvent({ type: 'stage', stage: 'encoding', segment: seg(1) });
      for (const st of ['prepare', 'bundle', 'browser', 'frames'] as const) onEvent({ type: 'stage', stage: st, segment: seg(2) });
      onEvent({ type: 'progress', rendered: 450, encoded: 440, total: 600, segment: seg(2) });
      writeFileSync(out, 'v');
      return fakeOutcome(out);
    });
    await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    const edits = s.tg.calls.filter((c) => c.method === 'editMessageText').map((c) => String(c.params.text));
    // живой прогресс: второй сегмент — 75 %, «готово» только в самом конце
    expect(edits.some((t) => t.includes('кадры 75 %'))).toBe(true);
    expect(edits.findIndex((t) => t.includes('готов за'))).toBe(edits.length - 1);
  });

  it('прогресс показывает этапы и кадры, а не 0%', async () => {
    const s = setup();
    await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    const edits = s.tg.calls.filter((c) => c.method === 'editMessageText').map((c) => String(c.params.text));
    expect(edits.some((t) => t.includes('кадры 50 %'))).toBe(true);
    expect(edits.some((t) => t.includes('проверка'))).toBe(true);
    expect(edits.at(-1)).toContain('готов за');
    // один живой прогресс: все правки — одного сообщения, каждая короче 250 символов
    expect(new Set(s.tg.calls.filter((c) => c.method === 'editMessageText').map((c) => c.params.message_id)).size).toBe(1);
    for (const t of edits) expect(visibleLength(t)).toBeLessThanOrEqual(NOTICE_MAX);
  });

  it('отказ Telegram (4xx): повтор отправки без повторного рендера', async () => {
    const s = setup();
    let failures = 2;
    const orig = s.tg.upload.bind(s.tg);
    s.tg.upload = async (req) => {
      if (failures-- > 0) throw new TelegramUploadError('telegram.sendVideo: Too Many Requests (HTTP 429)', 'definite', { method: req.method, bytes: 10, ms: 5, timeoutMs: 600000, status: 429 });
      return orig(req);
    };
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    const v = s.store.snapshot().projects[p.id]!.video!;
    expect(s.renders()).toBe(1);
    expect(v.delivered).toBe(true);
    const dl = Object.values(s.store.snapshot().deliveries!)[0]!;
    expect(dl.attempts).toBe(3);
    // после двух отказов — резервная отправка документом
    expect(dl.method).toBe('document');
    expect(s.tg.calls.filter((c) => c.method === 'sendDocument')).toHaveLength(1);
  });

  it('неизвестный исход (тайм-аут): нет автоповтора, кнопка «Получить готовое видео», повтор без рендера', async () => {
    const s = setup();
    let down = true;
    const orig = s.tg.upload.bind(s.tg);
    s.tg.upload = async (req) => {
      if (down) throw new TelegramUploadError('telegram.sendVideo: тайм-аут 600 с (AbortError)', 'uncertain', { method: req.method, bytes: 11e6, ms: 600000, timeoutMs: 600000, errorName: 'AbortError', code: 'ABORT_TIMEOUT' });
      return orig(req);
    };
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.drain();
    expect(s.store.snapshot().projects[p.id]!.video!.delivered).toBe(false);
    expect(Object.values(s.store.snapshot().deliveries!)[0]!.status).toBe('unknown');
    expect(texts(s.tg).at(-1)).toMatch(/Не знаю, дошло ли видео.*Получить видео/s);
    expect(detailsText(s)).toMatch(/тайм-аут/);
    down = false;
    const g = button(s.tg, 'Получить видео');
    await s.app.handleUpdate(s.u.click(g.data, g.msgId));
    await s.drain();
    expect(s.store.snapshot().projects[p.id]!.video!.delivered).toBe(true);
    expect(s.renders()).toBe(1);
  });

  it('задача j2 из пилота (старый формат, failed после 3 попыток) восстанавливается кнопкой без правки JSON', async () => {
    const s = setup();
    const ep = loadEpisode('tasks-200');
    const ids = await s.store.tx((st) => {
      const p = s.store.createProject(st, { title: ep.title, episode: ep, templateId: 'tasks-200', source: 'template' });
      s.store.transition(p, 'script_approved');
      p.approvedVersion = 1;
      p.approvedHash = p.versions[0]!.hash;
      const j = s.store.enqueue(st, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash, paid: false }).job;
      j.status = 'running';
      j.attempts = 3;
      s.store.transition(p, 'rendering');
      return { pid: p.id, jid: j.id };
    });
    // контейнер перезапущен новым образом
    const fresh = new BotStore(s.env.CF_DATA_DIR);
    await fresh.tx((st) => fresh.recover(st));
    // (старая задача без поля restarts продолжается один раз; имитируем её неудачу как в пилоте)
    await fresh.tx((st) => {
      st.jobs[ids.jid]!.status = 'failed';
      if (st.projects[ids.pid]!.status === 'script_approved') fresh.transition(st.projects[ids.pid]!, 'rendering');
      fresh.transition(st.projects[ids.pid]!, 'needs_attention', 'пилот');
    });
    const s2 = setup({ CF_DATA_DIR: s.env.CF_DATA_DIR });
    await s2.app.handleUpdate(s2.u.text(MENU.mine));
    const open = button(s2.tg, 'Задач +200%');
    await s2.app.handleUpdate(s2.u.click(open.data, open.msgId));
    const rr = button(s2.tg, 'Повторить');
    await s2.app.handleUpdate(s2.u.click(rr.data, rr.msgId));
    await s2.drain();
    const st = s2.store.snapshot();
    expect(Object.keys(st.projects)).toEqual([ids.pid]);
    expect(st.projects[ids.pid]!.status).toBe('rendered');
    expect(st.projects[ids.pid]!.history.some((h) => h.note === 'повтор рендера владельцем')).toBe(true);
  });
});

describe('бот: перезапуск, очередь и бюджет', () => {
  it('после перезапуска бесплатный рендер возвращается в очередь, платная задача — needs_attention', async () => {
    const s = setup();
    const ep = loadEpisode('tasks-200');
    const ids = await s.store.tx((st) => {
      const a = s.store.createProject(st, { title: 'A', episode: ep, source: 'template' });
      s.store.transition(a, 'script_approved');
      a.approvedHash = a.versions[0]!.hash;
      a.approvedVersion = 1;
      const ja = s.store.enqueue(st, { kind: 'render', projectId: a.id, version: 1, scriptHash: a.approvedHash, paid: false }).job;
      ja.status = 'running';
      ja.attempts = 1;
      s.store.transition(a, 'rendering');
      const b = s.store.createProject(st, { title: 'B', episode: ep, source: 'template' });
      s.store.transition(b, 'script_approved');
      const jb = s.store.enqueue(st, { kind: 'voice', projectId: b.id, version: 1, scriptHash: b.versions[0]!.hash, paid: true, approvedBudgetRub: 1 }).job;
      jb.status = 'running';
      s.store.transition(b, 'voicing');
      const c = s.store.createProject(st, { title: 'C', episode: ep, source: 'template' });
      s.store.transition(c, 'script_approved');
      const jc = s.store.enqueue(st, { kind: 'render', projectId: c.id, version: 1, scriptHash: c.versions[0]!.hash + 'x', paid: false }).job;
      jc.status = 'running';
      jc.restarts = MAX_RESTART_RESUMES;
      s.store.transition(c, 'rendering');
      return { a: [a.id, ja.id], b: [b.id, jb.id], c: [c.id, jc.id] };
    });
    // «перезапуск»: новое хранилище читает тот же state.json
    const fresh = new BotStore(s.env.CF_DATA_DIR);
    const r = await fresh.tx((st) => fresh.recover(st));
    const st = fresh.snapshot();
    expect(r.requeued).toEqual([ids.a[1]]);
    expect(st.jobs[ids.a[1]!]!.status).toBe('queued');
    expect(st.projects[ids.a[0]!]!.status).toBe('script_approved');
    expect(st.jobs[ids.b[1]!]!.status).toBe('needs_attention');
    expect(st.projects[ids.b[0]!]!.status).toBe('needs_attention');
    expect(st.jobs[ids.c[1]!]!.status).toBe('needs_attention');
    // повторное восстановление ничего не меняет
    expect(await fresh.tx((x) => fresh.recover(x))).toEqual({ requeued: [], attention: [] });
  });

  it('повторная постановка той же задачи возвращает существующую', async () => {
    const s = setup();
    const ep = loadEpisode('tasks-200');
    const h = episodeHash(ep);
    const [a, b] = await s.store.tx((st) => [
      s.store.enqueue(st, { kind: 'render', projectId: 'p1', version: 1, scriptHash: h, paid: false }),
      s.store.enqueue(st, { kind: 'render', projectId: 'p1', version: 1, scriptHash: h, paid: false }),
    ]);
    expect(a!.created).toBe(true);
    expect(b!.created).toBe(false);
    expect(b!.job.id).toBe(a!.job.id);
  });

  it('платная задача без согласованного бюджета не ставится', async () => {
    const s = setup();
    await expect(s.store.tx((st) => s.store.enqueue(st, { kind: 'voice', projectId: 'p1', version: 1, scriptHash: 'h', paid: true }))).rejects.toThrow(/бюджет/);
    expect(s.store.snapshot().jobs).toEqual({});
  });

  it('«Расходы» показывают лимиты и блокировку платных операций', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text(MENU.costs));
    const t = texts(s.tg)[0]!;
    expect(t).toContain('из 20 ₽');
    expect(t).toContain('из 300 ₽');
    expect(t).toContain('Платные операции выключены');
    expect(visibleLength(t)).toBeLessThanOrEqual(NOTICE_MAX);
    expect(detailsText(s)).toMatch(/сейчас было бы заблокировано: PAID_OPERATIONS_ALLOWED/);
  });

  it('хеш сценария не зависит от порядка ключей', () => {
    const ep = loadEpisode('tasks-200');
    const reordered = JSON.parse(JSON.stringify(ep, Object.keys(ep).reverse()));
    expect(episodeHash({ ...reordered, ...ep })).toBe(episodeHash(ep));
  });
});

describe('бот: запуск', () => {
  it('без флагов и секретов бот не запускается', () => {
    const env = testEnv();
    const b = botStartBlockers(env);
    expect(b.join(';')).toMatch(/BOT_ENABLED/);
    expect(b.join(';')).toMatch(/TELEGRAM_SEND_ENABLED/);
    expect(b.join(';')).toMatch(/TELEGRAM_BOT_TOKEN/);
  });

  it('на Railway без Volume бот не запускается', () => {
    const env = testEnv({ BOT_ENABLED: 'true', TELEGRAM_SEND_ENABLED: 'true', TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: '1', RAILWAY_ENVIRONMENT_NAME: 'production' });
    expect(botStartBlockers(env).join(';')).toMatch(/Volume/);
  });

  it('при установленном webhook бот не запускается и не меняет настройки', async () => {
    const s = setup();
    s.tg.webhookUrl = 'https://example.invalid/hook';
    const logs: string[] = [];
    const bot = await startBot(s.env, { log: (l) => logs.push(l), transport: s.tg });
    expect(bot).toBeUndefined();
    expect(logs.join()).toMatch(/webhook/);
    expect(s.tg.calls.map((c) => c.method)).not.toContain('deleteWebhook');
  });

  it('long polling обрабатывает обновления и останавливается', async () => {
    const s = setup();
    s.tg.pushUpdates([s.u.text('/start')]);
    const bot = (await startBot(s.env, { log: () => {}, transport: s.tg, render: async ({ out }) => fakeOutcome(out) }))!;
    for (let i = 0; i < 100 && !texts(s.tg).some((t) => t.includes('Пульт мультфильмов')); i++) await new Promise((r) => setTimeout(r, 10));
    await bot.stop();
    expect(texts(s.tg).some((t) => t.includes('Пульт мультфильмов'))).toBe(true);
  });
});
