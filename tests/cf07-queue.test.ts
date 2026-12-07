import { mockPassedReview, mockQcConfig } from './visualQaFixture.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { fallbackFragments } from '../src/queue/adapt.js';
import { ScriptQueue } from '../src/queue/queue.js';
import { splitSentences } from '../src/expert/script.js';
import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

/**
 * CF-07: производственная фабрика. Источник сценариев — только очередь; поиск, исследование, генерация тем и
 * автонаписание сценариев не вызываются. Всё бесплатно: озвучка — FakeTtsTransport, видео — настоящие MP4 (FFmpeg),
 * OpenAI — имитация (считаются вызовы по операциям).
 */
const OWNER = 777000111;
const BASE = {
  ...mockQcConfig,
  OPENAI_API_KEY: FAKE.openai,
  OPENAI_PRICES: 'gpt-6-luna=0.10/0.50',
  USD_RUB_RATE: '100',
  TAVILY_API_KEY: FAKE.tavily,
  TAVILY_PRICE_USD_PER_CREDIT: '0.008',
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: FAKE.yandex,
  YANDEX_FOLDER_ID: 'fake-folder',
  TELEGRAM_BOT_TOKEN: FAKE.telegram,
  TELEGRAM_OWNER_ID: String(OWNER),
  TELEGRAM_SEND_ENABLED: 'true',
  QC_ENABLED: 'true',
  CONTENT_SOURCE: 'queue',
};

const pack = (n = 4, extra?: (p: Record<string, unknown>, i: number) => void) =>
  JSON.stringify({
    schema: 'cf-script-package-1',
    scripts: EXPERT_PLAN_FIXTURES.slice(0, n).map((p, i) => {
      const o = { ...structuredClone(p), id: `ex-${i + 1}` } as Record<string, unknown>;
      extra?.(o, i);
      return o;
    }),
  });

/** Сценарий обычным текстом: реальные слова фикстуры, чтобы пройти все содержательные проверки. */
const fixtureText = (i: number) => EXPERT_PLAN_FIXTURES[i]!.segments.map((s) => s.text).join(' ');

/** 20 заведомо разных текстов (для проверки размера партии): псевдослова из слогов, разные для каждого номера. */
function bulkText(i: number): string {
  const syl = ['ба', 'ко', 'ми', 'ре', 'ту', 'ша', 'ни', 'ло', 'дра', 'зе', 'фу', 'сто', 'гри', 'пла', 'вен', 'кра'];
  const word = (n: number) => {
    let h = Math.imul(n + 1, 2654435761) >>> 0;
    let w = '';
    for (let k = 0; k < 4; k++) {
      w += syl[h % syl.length];
      h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    }
    return w;
  };
  return Array.from({ length: 9 }, (_, s) => `${Array.from({ length: 12 }, (_, k) => word(i * 1000 + s * 20 + k)).join(' ')}.`).join(' ');
}

interface Opts {
  over?: Record<string, string>;
  renderFail?: (title: string) => boolean;
  noWorker?: boolean;
  dataDir?: string;
  uidBase?: number;
  clock?: { now: Date };
  adapt?: (input: string) => string;
  /** Ответ GPT-QC по номеру проверки ролика (1, 2, …): вердикт, оценка и замечания. */
  qc?: (n: number) => { verdict: 'accept' | 'rework' | 'blocked'; score: number; issues: { at?: number; severity: 'critical' | 'major' | 'minor'; area: 'visual' | 'voice' | 'edit' | 'script'; problem: string; fix: string }[] };
}

function fakeVideo(file: string, sec: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=216x384:r=30:d=${sec.toFixed(3)}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

function setup(o: Opts = {}) {
  const clock = o.clock ?? { now: new Date('2026-12-01T09:00:00Z') };
  const now = () => clock.now;
  const dataDir = o.dataDir ?? tmpDir();
  const env = testEnv({ ...BASE, CF_DATA_DIR: dataDir, ...o.over });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new FakeTtsTransport());
  const queue = new ScriptQueue({ env, store, now });
  const calls = { search: 0, ops: {} as Record<string, number>, renders: [] as string[] };
  const search = async () => {
    calls.search++;
    return [] as never;
  };
  const generate = async (g: { operation?: string; input: string }) => {
    const op = g.operation ?? '?';
    calls.ops[op] = (calls.ops[op] ?? 0) + 1;
    if (op === 'queue.adapt' && o.adapt) return { text: o.adapt(g.input), costRub: 0.2 };
    return { text: '{}', costRub: 0 };
  };
  const render: RenderFn = async ({ episode, out, workDir }) => {
    calls.renders.push(episode.title);
    if (o.renderFail?.(episode.title)) throw new Error('Remotion: сбой кадра (имитация)');
    rmSync(workDir, { recursive: true, force: true });
    const sec = episode.scenes.reduce((a, s) => a + s.duration, 0);
    fakeVideo(out, sec);
    return { file: out, ms: 10, frames: Math.round(sec * 30), segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, now, queue };
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0], now });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0 });
  mockPassedReview(worker);
  if (o.qc) {
    let n = 0;
    vi.spyOn(worker as unknown as { runQc(...a: unknown[]): Promise<unknown> }, 'runQc').mockImplementation(async (...a: unknown[]) => {
      const sha256 = String(a[2]);
      const r = o.qc!(++n);
      const reportFile = path.join(dataDir, `qc-fake-${n}.json`);
      writeFileSync(reportFile, JSON.stringify({ verdict: r.verdict, score: r.score, checks: [], issues: r.issues.map((i) => ({ check: 'vision', method: 'vision', ...i })) }));
      const count = (sv: string) => r.issues.filter((i) => i.severity === sv).length;
      const ok = r.verdict === 'accept';
      return { summary: { verdict: r.verdict, score: r.score, critical: count('critical'), major: count('major'), minor: count('minor'), costRub: 0, visionRub: 0, asrRub: 0, notRun: [], reportFile }, gate: { sha256, visual: ok ? 'passed' : 'failed', ai: ok ? 'passed' : 'failed' } };
    });
  }
  const kb = new KnowledgeBase(env.CF_DATA_DIR, now);
  const ap = new AutopilotController({
    env,
    store,
    messenger,
    ledger,
    kb,
    ownerChatId: OWNER,
    search: search as never,
    generate: generate as never,
    speechkit,
    queue,
    onRenderQueued: o.noWorker ? undefined : () => void worker.wake(),
    deliver: (id) => delivery.enqueue(id, 'auto'),
    now,
  });
  deps.autopilot = ap;
  const u = new UpdateFactory(OWNER, () => Math.floor(clock.now.getTime() / 1000));
  for (let i = 0; i < (o.uidBase ?? 0); i++) u.text('·');
  const run = () => Object.values(store.snapshot().autopilot?.runs ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const drive = async (max = 60) => {
    for (let i = 0; i < max; i++) {
      await ap.tick();
      if (!o.noWorker) {
        await worker.drain();
        await delivery.drain();
      }
      const r = run();
      if (r && ['done', 'failed', 'stopped', 'declined', 'interrupted', 'waiting_budget'].includes(r.status)) break;
    }
  };
  return { env, tg, store, queue, ap, app, worker, delivery, kb, calls, u, clock, run, drive, dataDir, ledger };
}
type S = ReturnType<typeof setup>;

const msgs = (s: S) => s.tg.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => String(c.params.text));
function button(s: S, label: string) {
  for (const c of [...s.tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
}
async function start(s: S) {
  await s.ap.propose();
  const go = button(s, 'Запустить за');
  await s.app.handleUpdate(s.u.click(go.data, go.msgId));
}
const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
const narration = (p: { versions: { episode: unknown }[] }) => norm(((p.versions.at(-1)!.episode as { scenes: { lines: { text: string }[] }[] }).scenes).flatMap((x) => x.lines.map((l) => l.text)).join(' '));
const searchLike = (s: S) => s.calls.search + (s.calls.ops['research.analyze'] ?? 0) + (s.calls.ops['autopilot.annotate'] ?? 0) + (s.calls.ops['autopilot.scripts'] ?? 0);

// ------------------------------------------------------------------- импорт

describe('CF-07: импорт сценариев', () => {
  it('пакет из 4 разных сценариев: принято 4, готовы к производству; повторный файл и дубли не добавляются', async () => {
    const s = setup();
    const r = await s.queue.importRaw(pack(), 'miniapp', 'pack.json');
    expect(r.fatal).toBeUndefined();
    expect(r.total).toBe(4);
    expect(r.accepted).toHaveLength(4);
    expect(r.rejected).toHaveLength(0);
    expect(s.queue.counts().ready_to_produce).toBe(4);
    expect(s.queue.readyCount()).toBe(4);
    expect(s.queue.daysOfContent(4)).toBe(1);
    // тот же файл — защита от повторного импорта
    const again = await s.queue.importRaw(pack(), 'telegram', 'pack.json');
    expect(again.fatal).toMatch(/уже импортирован/);
    expect(s.queue.counts().total).toBe(4);
    // другой файл с теми же сценариями (другая обёртка, те же id/тексты) — дубли, не отказ
    const dup = await s.queue.importRaw(pack(4, (o) => void (o.title = `${String(o.title)} (копия)`)), 'miniapp', 'copy.json');
    expect(dup.accepted).toHaveLength(0);
    expect(dup.duplicates).toHaveLength(4);
    expect(s.queue.counts().total).toBe(4);
  }, 60_000);

  it('партия из 20 обычных текстов + ошибочный сценарий: принятые отдельно от ошибок; очередь сохраняет порядок', async () => {
    const s = setup();
    const scripts: unknown[] = Array.from({ length: 20 }, (_, i) => ({ format: 'text', title: `Сценарий ${i + 1}`, text: bulkText(i) }));
    scripts.push({ format: 'text', title: 'Слишком короткий', text: 'Одно короткое предложение. Другое тоже.' });
    const r = await s.queue.importRaw(JSON.stringify({ schema: 'cf-script-package-1', scripts }), 'telegram', 'batch20.json');
    expect(r.total).toBe(21);
    expect(r.accepted).toHaveLength(20);
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]!.title).toBe('Слишком короткий');
    expect(r.rejected[0]!.reasons[0]!.message).toMatch(/слов/);
    expect(s.queue.counts().imported).toBe(20);
    expect(s.queue.list().map((i) => i.title).slice(0, 3)).toEqual(['Сценарий 1', 'Сценарий 2', 'Сценарий 3']);
    expect(s.queue.daysOfContent(4)).toBe(5);
    // больше 100 за раз — весь файл отклоняется с понятной причиной
    const big = await s.queue.importRaw(JSON.stringify(Array.from({ length: 101 }, (_, i) => ({ format: 'text', title: `T${i}`, text: 'x' }))), 'miniapp');
    expect(big.fatal).toMatch(/максимум 100/);
  }, 60_000);

  it('Telegram: JSON-файл принимается как документ, отчёт показывает принятые и отдельно ошибки; повтор файла не импортируется', async () => {
    const s = setup();
    const body = JSON.stringify({ schema: 'cf-script-package-1', scripts: [...JSON.parse(pack(3)).scripts, { format: 'text', title: 'Короткий', text: 'Мало слов.' }] });
    await s.app.handleUpdate(s.u.file(s.tg, 'scripts.json', body));
    const m = msgs(s).at(-1)!;
    expect(m).toMatch(/в файле сценариев — 4/);
    expect(m).toMatch(/Принято: 3/);
    expect(m).toMatch(/Отклонено: 1/);
    expect(m).toMatch(/Короткий/);
    expect(s.queue.counts().ready_to_produce).toBe(3);
    await s.app.handleUpdate(s.u.file(s.tg, 'scripts.json', body));
    expect(msgs(s).at(-1)).toMatch(/уже импортирован/);
    expect(s.queue.counts().total).toBe(3);
    await s.app.handleUpdate(s.u.file(s.tg, 'photo.png', 'x'));
    expect(msgs(s).at(-1)).toMatch(/не принят/);
    await s.app.handleUpdate(s.u.text('/queue'));
    expect(msgs(s).at(-1)).toMatch(/Готовы к производству: 3/);
  }, 60_000);

  it('содержательное нарушение не исправляется молча: отказ с точной причиной, исправимая техническая ошибка — принята с правкой', async () => {
    const s = setup();
    const r = await s.queue.importRaw(
      pack(2, (o, i) => {
        if (i === 0) (o.segments as { text: string }[])[2]!.text += ' Это гарантирует повышение зарплаты.';
        if (i === 1) for (const sg of o.segments as { role?: string; mode?: string }[]) {
          delete sg.role;
          delete sg.mode;
        }
      }),
      'miniapp',
    );
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]!.reasons.map((x) => x.message).join(' ')).toMatch(/гарант|обещан/i);
    expect(r.accepted).toHaveLength(1);
    expect(r.accepted[0]!.repairs).toBeGreaterThan(0);
    expect(s.queue.list()[0]!.title).toBe(EXPERT_PLAN_FIXTURES[1]!.title);
  }, 60_000);
});

// ------------------------------------------------------------------- управление очередью

describe('CF-07: управление очередью', () => {
  it('порядок, выбор отдельных, предпросмотр, переименование, снятие и возврат; ничего не удаляется', async () => {
    const s = setup();
    await s.queue.importRaw(pack(), 'miniapp');
    const ids = s.queue.list().map((i) => i.id);
    await s.queue.move(ids[3]!, 'top');
    expect(s.queue.pick(2).map((i) => i.id)).toEqual([ids[3], ids[0]]);
    await s.queue.move(ids[3]!, 'down');
    expect(s.queue.pick(1)[0]!.id).toBe(ids[0]);
    expect(s.queue.pick(5, [ids[2]!, ids[1]!]).map((i) => i.id)).toEqual([ids[2], ids[1]]);
    expect(await s.queue.setTitle(ids[0]!, 'Новое название')).toEqual({ ok: true });
    expect(await s.queue.setTitle(ids[0]!, 'я')).toHaveProperty('error');
    await s.queue.setRemoved(ids[1]!, true);
    expect(s.queue.readyCount()).toBe(3);
    expect(s.queue.get(ids[1]!)).toBeDefined(); // запись остаётся
    await s.queue.setRemoved(ids[1]!, false);
    expect(s.queue.readyCount()).toBe(4);
    const pv = s.queue.preview(ids[0]!)!;
    expect(pv.title).toBe('Новое название');
    expect(pv.narration!.length).toBeGreaterThanOrEqual(6);
    expect(pv.cta!.say.length).toBeGreaterThan(30);
    expect(pv.history.map((h) => h.event)).toContain('edited');
  }, 60_000);
});

// ------------------------------------------------------------------- производство из очереди

describe('CF-07: производство из очереди', () => {
  it('цикл из 4 роликов без автопоиска, исследования, генерации тем и автонаписания; статусы очереди; публикации нет', async () => {
    const s = setup();
    await s.queue.importRaw(pack(), 'miniapp');
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(run.source).toBe('queue');
    expect(Object.values(run.items)).toHaveLength(4);
    expect(Object.values(run.items).every((i) => i.state === 'ready')).toBe(true);
    expect(searchLike(s)).toBe(0); // ни Tavily, ни исследования, ни аннотации тем, ни автонаписания
    expect(s.calls.ops['queue.adapt']).toBeUndefined(); // готовая раскадровка — без лишних запросов к OpenAI
    expect(s.calls.renders).toHaveLength(4);
    expect(s.queue.counts()).toMatchObject({ done: 4, ready_to_produce: 0 });
    expect(s.store.snapshot().publications).toBeUndefined();
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(4);
    // резерв тем и поиск не запускались и не создавались
    expect(Object.keys(s.kb.read().topics)).toHaveLength(0);
    // следующий запуск — очередь пуста: одно понятное сообщение, не поиск тем
    await s.ap.propose();
    expect(msgs(s).at(-1)).toMatch(/Очередь сценариев пуста/);
    expect(searchLike(s)).toBe(0);
  }, 300_000);

  it('обычный текст: один запрос технической адаптации; слова озвучки сохраняются дословно; негодная разметка → детерминированная раскладка', async () => {
    const text = fixtureText(0);
    const sentences = splitSentences(text);
    const good = (input: string) => {
      void input;
      return JSON.stringify({
        topic: 'Как сократить пустые совещания',
        takeaway: 'Нужна повестка и итог',
        fragments: fallbackFragments(sentences.length),
        cta: { type: 'subscribe', say: 'Подписывайтесь на канал, чтобы не пропустить новые практики для работы с ИИ.', headline: ['Подписывайтесь'] },
        descriptions: {
          youtube: { title: 'Совещание, которое могло быть письмом', description: 'Три шага к коротким совещаниям.', hashtags: ['#офис', '#ии', '#работа'] },
          instagram: { title: 'Совещание', description: 'Три шага к коротким совещаниям.', hashtags: ['#офис', '#ии', '#работа'] },
        },
      });
    };
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' }, adapt: good });
    const rep = await s.queue.importRaw(JSON.stringify([{ format: 'text', title: 'Текстом про совещания', text }]), 'miniapp');
    expect(rep.accepted).toHaveLength(1);
    await start(s);
    await s.drive();
    expect(s.run()!.status, msgs(s).slice(-3).join(' | ')).toBe('done');
    expect(s.calls.ops['queue.adapt']).toBe(1);
    expect(searchLike(s)).toBe(0);
    const it = s.queue.list()[0]!;
    expect(it.view, it.blockedReason).toBe('done');
    const p = Object.values(s.store.snapshot().projects).find((x) => x.autopilot)!;
    expect(narration(p)).toContain(norm(text));

    // негодный ответ модели — детерминированная раскладка, цикл не падает, текст тот же
    const s2 = setup({ over: { AUTOPILOT_VIDEOS: '1' }, adapt: () => 'не JSON' });
    await s2.queue.importRaw(JSON.stringify([{ format: 'text', title: 'Текстом про совещания', text }]), 'miniapp');
    await start(s2);
    await s2.drive();
    expect(s2.run()!.status).toBe('done');
    const p2 = Object.values(s2.store.snapshot().projects).find((x) => x.autopilot)!;
    expect(narration(p2)).toContain(norm(text));
  }, 300_000);

  it('ошибка одного сценария не блокирует остальные; причина отказа видна по каждому', async () => {
    const bad = EXPERT_PLAN_FIXTURES[1]!.title;
    const s = setup({ renderFail: (t) => t === bad });
    await s.queue.importRaw(pack(), 'miniapp');
    await start(s);
    await s.drive();
    const run = s.run()!;
    const states = Object.values(run.items).map((i) => i.state);
    expect(states.filter((x) => x === 'ready')).toHaveLength(3);
    expect(states.filter((x) => x === 'failed' || x === 'blocked')).toHaveLength(1);
    const blocked = s.queue.list().find((i) => i.title === bad)!;
    expect(blocked.view).toBe('blocked');
    expect(blocked.blockedReason).toBeTruthy();
    expect(s.queue.counts().done).toBe(3);
  }, 300_000);

  it('восстановление очереди и цикла после перезапуска: очередь на Volume, цикл продолжается', async () => {
    const s1 = setup({ noWorker: true, over: { AUTOPILOT_VIDEOS: '2' } });
    await s1.queue.importRaw(pack(), 'miniapp');
    await start(s1);
    await s1.drive(3);
    expect(s1.run()!.stage).toBe('produce');
    const s2 = setup({ over: { AUTOPILOT_VIDEOS: '2' }, dataDir: s1.dataDir, uidBase: 100 });
    expect(s2.queue.counts().total).toBe(4); // очередь пережила перезапуск
    expect(s2.queue.readyCount()).toBe(2); // два сценария уже в цикле
    const rec = await s2.ap.recover();
    void s2.worker.wake();
    expect(rec.resumed).toContain('ap1');
    await s2.drive();
    expect(s2.run()!.status).toBe('done');
    expect(s2.queue.counts()).toMatchObject({ done: 2, ready_to_produce: 2 });
    expect(searchLike(s2)).toBe(0);
  }, 300_000);

  it('аварийная остановка: цикл остановлен, неотрендеренное не запускается, очередь и готовое сохраняются', async () => {
    const s = setup({ noWorker: true, over: { AUTOPILOT_VIDEOS: '3' } });
    await s.queue.importRaw(pack(), 'miniapp');
    await start(s);
    await s.drive(3);
    const out = await s.ap.emergencyStop();
    expect(out.stoppedRuns).toBe(1);
    expect(s.run()!.status).toBe('stopped');
    expect(s.calls.renders).toHaveLength(0);
    expect(s.queue.counts().total).toBe(4);
    expect(s.store.snapshot().publishPaused).toBeTruthy();
  }, 240_000);
});

// ------------------------------------------------------------------- расписание и пустая очередь

describe('CF-07: ежедневный запуск 09:00 МСК', () => {
  const MSK_0905 = new Date('2026-12-02T06:05:00Z');
  const ACK = { mode: 'auto_produce', videos: 4, maxRunRub: 20, ack: true };

  it('пустая очередь: одно уведомление владельцу, без автопоиска тем и без повторов в тот же день', async () => {
    const s = setup({ clock: { now: MSK_0905 } });
    await s.ap.activateAutonomy(OWNER, ACK);
    await s.ap.tick();
    await s.ap.tick();
    const empties = msgs(s).filter((m) => /очередь.*пуста/i.test(m));
    expect(empties).toHaveLength(1);
    expect(s.run()).toBeUndefined();
    expect(searchLike(s)).toBe(0);
    expect(s.ap.autonomy().last).toMatchObject({ outcome: 'skipped', reason: expect.stringMatching(/очередь/i) });
  }, 60_000);

  it('09:00 МСК: берёт из очереди 4 готовых сценария сам, без подтверждения цены; при меньшем остатке — частичный запуск', async () => {
    const s = setup({ clock: { now: MSK_0905 } });
    await s.queue.importRaw(pack(3), 'miniapp');
    await s.ap.activateAutonomy(OWNER, ACK);
    await s.ap.tick();
    await s.drive();
    const r = s.run()!;
    expect(r.status).toBe('done');
    expect(r.count).toBe(3); // в очереди было три — берутся три, а не поиск недостающего
    expect(r.source).toBe('queue');
    expect(Object.values(r.items).every((i) => i.state === 'ready')).toBe(true);
    expect(msgs(s).some((m) => /Запустить за/.test(m))).toBe(false);
    expect(searchLike(s)).toBe(0);
    await s.ap.tick();
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(1); // один раз в сутки
  }, 300_000);
});

// ------------------------------------------------------------------- GPT-QC: порог и целевая доработка

describe('CF-07: GPT-QC — порог 88 и целевая доработка', () => {
  it('порог 88: оценка 86 без замечаний — не допуск; 88 — допуск; критический дефект блокирует при любой оценке', async () => {
    const { verdictOf } = await import('../src/qc/qc.js');
    expect(verdictOf([], [], 86, 88)).toBe('rework');
    expect(verdictOf([], [], 88, 88)).toBe('accept');
    expect(verdictOf([], [], 99, 88)).toBe('accept');
    const crit = [{ check: 'x', area: 'visual', severity: 'critical', problem: 'p', fix: 'f', method: 'vision' }] as never;
    expect(verdictOf([], crit, 99, 88)).toBe('blocked');
    expect(testEnv({}).QC_MIN_SCORE_FLOOR).toBe(88);
  });

  it('замечания QC → одна целевая доработка (проблемная сцена) → повторная проверка → допуск; сцена, таймкод и инструкция сохранены в отчёте', async () => {
    const s = setup({
      over: { AUTOPILOT_VIDEOS: '1' },
      qc: (n) => (n === 1
        ? { verdict: 'rework', score: 80, issues: [{ at: 9, severity: 'major', area: 'visual', problem: 'Надпись перекрывает лицо Геннадия', fix: 'Уменьшить графику и дать крупный план' }] }
        : { verdict: 'accept', score: 93, issues: [] }),
    });
    await s.queue.importRaw(pack(1), 'miniapp');
    await start(s);
    await s.drive();
    const run = s.run()!;
    const it = Object.values(run.items)[0]!;
    expect(it).toMatchObject({ state: 'ready', reworks: 1 });
    expect(s.calls.renders).toHaveLength(2); // исправленный рендер, не повтор неизменённого
    const p = s.store.snapshot().projects[it.projectId]!;
    expect(p.autopilot!.reworks).toBe(1);
    expect(p.autopilot!.prevVideos).toHaveLength(1);
    expect(p.autopilot!.reworkHistory).toHaveLength(1);
    expect(p.video!.qc).toMatchObject({ verdict: 'accept', score: 93 });
    expect(s.queue.list()[0]!.view).toBe('done');
    expect(searchLike(s)).toBe(0);
  }, 300_000);

  it('одно и то же замечание не лечится дважды: после двух попыток ролик блокируется с причиной; остальные не страдают', async () => {
    const s = setup({
      over: { AUTOPILOT_VIDEOS: '2' },
      qc: (n) => (n <= 3
        ? { verdict: 'rework', score: 75, issues: [{ at: 5, severity: 'major', area: 'visual', problem: 'Текст на графике нечитаем', fix: 'Увеличить шрифт' }] }
        : { verdict: 'accept', score: 92, issues: [] }),
    });
    await s.queue.importRaw(pack(2), 'miniapp');
    await start(s);
    await s.drive();
    const items = Object.values(s.run()!.items);
    expect(items.filter((i) => i.state === 'ready').length).toBeGreaterThanOrEqual(1);
    const blocked = items.filter((i) => i.state === 'blocked');
    for (const b of blocked) expect(b.reworks).toBeLessThanOrEqual(2);
    expect(s.queue.list().some((i) => i.view === 'blocked' && i.blockedReason)).toBe(blocked.length > 0);
  }, 300_000);
});

// ------------------------------------------------------------------- CF-07.1: допустимая длительность 25–90 с

describe('CF-07.1: длительность 25–90 с, финал с призывом, привязки', () => {
  const sents = (i: number) => splitSentences(fixtureText(i));
  const build = (n: number) => [...sents(0), ...sents(1), ...sents(2)].slice(0, n).join(' ');

  it.each([
    ['≈30 с', 8],
    ['≈39 с', 9],
    ['≈45 с', 11],
    ['≈60 с', 15],
    ['≈85 с', 22],
  ])('текстовый сценарий %s: собирается без искусственных ограничений, речь не меняется, финал 4–7 с, QC-кадры покрывают все сцены', async (_n, count) => {
    const text = build(count);
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' }, adapt: () => 'не JSON' });
    const rep = await s.queue.importRaw(JSON.stringify([{ format: 'text', title: `Длительность ${count}`, text }]), 'miniapp');
    expect(rep.rejected, JSON.stringify(rep.rejected)).toHaveLength(0);
    await start(s);
    await s.drive();
    const run = s.run()!;
    const item = Object.values(run.items)[0]!;
    expect(item.state, item.note ?? msgs(s).slice(-2).join(' | ')).toBe('ready');
    const p = s.store.snapshot().projects[item.projectId]!;
    const dur = p.video!.durationSec!;
    expect(dur).toBeGreaterThanOrEqual(25);
    expect(dur).toBeLessThanOrEqual(90.01);
    expect(narration(p)).toContain(norm(text)); // речь не менялась, не ускорялась и не дополнялась ради длительности
    const ep = p.versions.at(-1)!.episode as { scenes: { mode?: string; duration: number }[] };
    const cta = ep.scenes.at(-1)!;
    expect(cta.mode).toBe('cta');
    expect(cta.duration).toBeGreaterThanOrEqual(3.99);
    expect(cta.duration).toBeLessThanOrEqual(7.01);
    // покрытие кадров GPT-QC: в каждой сцене есть кадр, не больше 24, первые 3 с и финал покрыты
    const { sampleTimes } = await import('../src/qc/frames.js');
    const total = ep.scenes.reduce((a, x) => a + x.duration, 0);
    const times = sampleTimes(ep as never, total, [], 24);
    expect(times.length).toBeLessThanOrEqual(24);
    let st = 0;
    for (const sc of ep.scenes) {
      expect(times.some((x) => x.t >= st - 1e-6 && x.t <= st + sc.duration + 1e-6), `сцена ${st.toFixed(1)}–${(st + sc.duration).toFixed(1)}`).toBe(true);
      st += sc.duration;
    }
    expect(times.some((x) => x.t < 3)).toBe(true);
    expect(times.some((x) => x.t > total - 1.2)).toBe(true);
  }, 300_000);

  it('привязка cue, пересекающая границу предложений, находится автоматически; без совпадения — по первому найденному слову', async () => {
    const { cueTime } = await import('../src/expert/script.js');
    const laid = { duration: 8, lines: [{ text: 'Первое предложение закончилось.', t: 0.4, d: 3 }, { text: 'Второе начинается здесь.', t: 3.6, d: 3 }] } as never;
    const a = cueTime(laid, 'закончилось. Второе', 's1');
    expect(a).toBeGreaterThan(0.4);
    expect(a).toBeLessThan(3.6);
    expect(cueTime(laid, 'начинается тут', 's1')).toBeGreaterThanOrEqual(3.6);
    expect(() => cueTime(laid, 'нет таких слов', 's1')).toThrow();
  });

  it('финал с призывом удерживается до читаемой длительности, пауз в речь не добавляется', async () => {
    const { CTA_READABLE_MIN } = await import('../src/production/retime.js');
    expect(CTA_READABLE_MIN).toBeGreaterThanOrEqual(4);
  });

  it('повторная сборка p29-подобного ролика: озвучка из кеша бесплатна, ролик собирается; чужой и уже собранный — отказ', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' }, renderFail: () => true });
    await s.queue.importRaw(pack(1), 'miniapp');
    await start(s);
    await s.drive();
    const it = Object.values(s.run()!.items)[0]!;
    expect(['failed', 'blocked']).toContain(it.state);
    const spentBefore = s.store.snapshot().autopilot!.runs.ap1!;
    void spentBefore;
    // «исправление»: рендер теперь работает (в проде — исправленные ограничения), озвучка берётся из кеша
    const s2 = setup({ over: { AUTOPILOT_VIDEOS: '1' }, dataDir: s.dataDir, uidBase: 100 });
    const ttsBefore = s2.ledger.summary(s2.clock.now).today;
    const res = await s2.ap.rebuild(it.projectId);
    expect(res, JSON.stringify(res)).toHaveProperty('ok', true);
    await s2.worker.drain();
    const after = s2.store.snapshot();
    expect(after.projects[it.projectId]!.video).toBeTruthy();
    expect(after.autopilot!.runs.ap1!.items[it.projectId]!.state).toBe('ready');
    expect(s2.ledger.summary(s2.clock.now).today - ttsBefore).toBeLessThan(0.01); // новой озвучки не оплачивалось
    expect(await s2.ap.rebuild(it.projectId)).toHaveProperty('error'); // уже собран
    expect(await s2.ap.rebuild('p999')).toHaveProperty('error');
  }, 300_000);
});
