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
import { MAX_RENDER_ATTEMPTS } from '../src/bot/types.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { FAKE, testEnv } from './helpers.js';

const OWNER = 777000111;
const STRANGER = 555000222;

function setup(overrides: Record<string, string> = {}, render?: RenderFn) {
  const env = testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', BOT_ENABLED: 'true', ...overrides });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  let renders = 0;
  const fakeRender: RenderFn = async ({ out, onProgress }) => {
    renders++;
    onProgress(0.5);
    writeFileSync(out, Buffer.from(`fake-mp4-${renders}`));
    onProgress(1);
    return { ms: 1234, frames: 1185 };
  };
  const app = new BotApp({ env, store, messenger, ledger, onJobQueued: () => void worker.wake() });
  const worker = new RenderWorker({ env, store, messenger, app, render: render ?? fakeRender, ownerChatId: OWNER, progressIntervalMs: 0 });
  const u = new UpdateFactory(OWNER);
  return { env, tg, store, app, worker, u, renders: () => renders };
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
  it('/start показывает приветствие и постоянное меню из 7 пунктов', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/start'));
    const kb = s.tg.calls[0]!.params.reply_markup as { keyboard: { text: string }[][] };
    expect(kb.keyboard.flat().map((b) => b.text)).toEqual(Object.values(MENU));
  });

  it('каждый экран отвечает, а все кнопки обрабатываются (нет «мёртвых» кнопок)', async () => {
    const s = setup();
    await createProject(s);
    const known = new Set(['scr', 'new', 'open', 'full', 'sa', 'sf', 'sx', 'so', 'va', 'vf', 'vd', 'vs', 'rr']);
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

  it('нереализованные функции помечены этапом, а не скрыты за кнопкой', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text(MENU.create));
    expect(texts(s.tg)[0]).toContain('CF-03.2');
    await s.app.handleUpdate(s.u.text(MENU.ideas));
    expect(texts(s.tg)[1]).toMatch(/1\. Задач \+200%, зарплата \+0%.*сценарий готов/s);
  });

  it('сценарий: полный текст, раскадровка, диалоги, длительность и расчёт расходов', async () => {
    const s = setup();
    await createProject(s);
    const all = texts(s.tg).join('\n');
    for (const part of ['Длительность', '39,5 с', 'Расходы на производство', 'Этот прогон (CF-03.1): <b>0,00 ₽', 'SpeechKit', 'Сценарий и раскадровка', 'Диалоги', 'Терпи. Я пятый год терплю.']) {
      expect(all).toContain(part);
    }
    for (const t of texts(s.tg)) expect(t.length).toBeLessThan(4096);
    expect(lastKeyboard(s.tg).kb.flat().map((b) => b.text)).toEqual(['✅ Утвердить', '✏️ Доработать', '🔁 Другой сценарий', '🗑 Отклонить']);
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
    await s.worker.drain();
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
    await s.worker.drain();
    const video = s.tg.calls.find((c) => c.method === 'sendVideo')!;
    expect(video.params.chat_id).toBe(String(OWNER));
    expect(String(video.params.caption)).toContain('API 0 ₽');
    expect(s.tg.calls.some((c) => c.method === 'editMessageText' && String(c.params.text).includes('завершён'))).toBe(true);
    const done = s.store.snapshot().projects[p.id]!;
    expect(done.video!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(done.video!.telegramFileId).toMatch(/^mock-file-/);

    // подмена sha (видео заменено) — отказ
    await s.app.handleUpdate(s.u.click(`va|${p.id}|000000000000|${done.token}`, video.messageId!));
    expect(answers(s.tg).at(-1)).toMatch(/не найдено|заменено/);
    expect(() => assertCanPublish(s.env, s.store.snapshot().projects[p.id]!, 'youtube')).toThrow(/не утверждено/);

    const va = button(s.tg, 'Утвердить видео');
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

  it('ошибка рендера: до 3 попыток, затем needs_attention и кнопка бесплатного повтора', async () => {
    let n = 0;
    const s = setup({}, async () => {
      n++;
      throw new Error('chromium упал');
    });
    const p = await createProject(s);
    const b = button(s.tg, 'Утвердить');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.worker.drain();
    expect(n).toBe(MAX_RENDER_ATTEMPTS);
    expect(s.store.snapshot().projects[p.id]!.status).toBe('needs_attention');
    expect(texts(s.tg).at(-1)).toContain('не удался');
    expect(button(s.tg, 'Повторить рендер').data).toMatch(/^rr\|/);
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
      jc.attempts = MAX_RENDER_ATTEMPTS;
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
    expect(t).toContain('из 50 ₽');
    expect(t).toContain('из 300 ₽');
    expect(t).toMatch(/сейчас было бы заблокировано: PAID_OPERATIONS_ALLOWED/);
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
    const bot = (await startBot(s.env, { log: () => {}, transport: s.tg, render: async () => ({ ms: 1, frames: 1 }) }))!;
    for (let i = 0; i < 50 && !s.tg.calls.some((c) => c.method === 'sendMessage'); i++) await new Promise((r) => setTimeout(r, 10));
    await bot.stop();
    expect(texts(s.tg)[0]).toContain('Content Factory');
  });
});
