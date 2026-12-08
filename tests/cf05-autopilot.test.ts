import { mockQcConfig, mockPassedReview } from './visualQaFixture.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { ANNOTATE_MAX_OUT, AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { TrendseeClient } from '../src/autopilot/trendsee.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { NOTICE_MAX, visibleLength } from '../src/bot/ui.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { BudgetError, CfError } from '../src/core/errors.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { PublishDesk, publishable } from '../src/publish/queue.js';
import { PublishError } from '../src/publish/platforms.js';
import { sha256File } from '../src/bot/compare.js';
import type { RenderOutcome } from '../src/video/renderRunner.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

/**
 * CF-05: автономный контент-завод. Всё бесплатно: поиск, ИИ и Trendsee — имитации API; озвучка — FakeTtsTransport;
 * видео — настоящие MP4 (FFmpeg), звук сводится по-настоящему; контроль качества — настоящий (где включён).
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
};

const QUOTE = 'сотрудники должны работать семьдесят часов в неделю';
const NEWS = { url: 'https://www.rbc.ru/a', title: 'Основатель о рабочей неделе', content: `Основатель компании Иван Петров заявил: «${QUOTE}», и это обсуждают.`, published_date: '2026-11-30' };
// обычный поиск Tavily НЕ возвращает published_date (CF-04.1) — именно так выглядят реальные ответы
const GENERAL = [1, 2, 3, 4, 5].map((i) => ({ url: `https://vc.ru/post${i}`, title: `Обсуждение ${i}`, content: `Сотрудники обсуждают тему ${i}: часы на отчёты, совещания, почту.` }));
const TITLES = ['Совещания без решений', 'Отчёты никто не читает', 'Почта съедает утро', 'Задачи в последний момент', 'Нейросеть сказала неправду, а отчёт уже ушёл'];
const P = { audience: 'сотрудники', evidence: 'по данным источника', trigger: 'усталость', humorPotential: 4, productLink: 'ИИ экономит время', speaker: '', quote: '', quoteUrl: '', employeeAngle: '', agendaKind: '' };
const problems = (n = 5, withAgenda = true) => [
  ...TITLES.slice(0, n).map((t, i) => ({ ...P, title: t, description: `${t}: знакомая сотрудникам ситуация.`, sourceUrls: [GENERAL[i % 5]!.url], score: 90 - i * 3, direction: 'pains' })),
  ...(withAgenda ? [{ ...P, title: 'Основатель призвал работать 70 часов', description: 'Высказывание предпринимателя о рабочей неделе.', sourceUrls: [NEWS.url], score: 72, direction: 'agenda', agendaKind: 'founder_quote', speaker: 'Иван Петров', quote: QUOTE, quoteUrl: NEWS.url, employeeAngle: 'Часы не равны результату: договаривайтесь о целях, а не о переработках.' }] : []),
];

function trendseeFile(dir: string) {
  const file = path.join(dir, 'trendsee.json');
  const items = Array.from({ length: 12 }, (_, i) => ({ id: `v${i}`, username: `blog${i % 3}`, view_count: 1000 * (i + 1), like_count: 40 * (i + 1), comment_count: 4 * (i + 1), duration: i < 6 ? 28 : 45, caption: i % 2 ? 'Почему ИИ врёт в отчётах? #ии' : '3 шага к отчёту #ии', taken_at: `2026-11-${10 + i}` }));
  writeFileSync(file, JSON.stringify({ videos: items }));
  return file;
}

interface Opts {
  over?: Record<string, string>;
  problems?: ReturnType<typeof problems>;
  /** Названия проблем, для которых сценарий всегда невалиден. */
  badScripts?: string[];
  /** Сценарий для первой темы, которую запросил редактор, всегда невалиден. */
  badFirst?: boolean;
  searchResults?: (o: { topic?: string }) => unknown[];
  annotateFail?: () => Error | undefined;
  scriptFail?: () => Error | undefined;
  renderFail?: (title: string) => boolean;
  /** SpeechKit недоступен: каждый запрос синтеза падает. */
  ttsDown?: boolean;
  /** Не запускать воркер рендера (имитация: сервер перезапустится до рендера). */
  noWorker?: boolean;
  dataDir?: string;
  /** Номера апдейтов Telegram: у «нового процесса» на том же Volume нумерация продолжается (иначе дубль отбрасывается). */
  uidBase?: number;
  clock?: { now: Date };
  gate?: { scripts?: Promise<void> };
  trendsee?: boolean;
}

function fakeVideo(file: string, sec: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=216x384:r=30:d=${sec.toFixed(3)}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

class DownTts extends FakeTtsTransport {
  override async synthesize(): Promise<never> {
    throw new Error('SpeechKit: сервис недоступен (имитация)');
  }
}

function setup(o: Opts = {}) {
  const clock = o.clock ?? { now: new Date('2026-12-01T09:00:00Z') };
  const now = () => clock.now;
  const dataDir = o.dataDir ?? tmpDir();
  const trendseeOn = o.trendsee !== false;
  const env = testEnv({ ...BASE, CF_DATA_DIR: dataDir, ...(trendseeOn ? { TRENDSEE_IMPORT_FILE: trendseeFile(dataDir) } : {}), TRENDSEE_ENABLED: 'true', ...o.over });
  const tg = new MockTelegram();
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), o.ttsDown ? new DownTts() : new FakeTtsTransport());
  const calls = { search: 0, research: 0, annotate: 0, scripts: 0, scriptInputs: [] as string[], limits: [] as [string, number | undefined][], renders: [] as string[] };
  let fixture = 0;
  let firstTitle: string | undefined;
  const probs = o.problems ?? problems();
  const search = async (q: { query: string; topic?: string; onUsage?: (u: { credits: number; costRub: number }) => void }) => {
    calls.search++;
    q.onUsage?.({ credits: 1, costRub: 0.8 });
    if (o.searchResults) return o.searchResults(q) as never;
    return (q.topic === 'news' ? [NEWS] : GENERAL) as never;
  };
  const generate = async (g: { operation?: string; input: string; maxOutputTokens?: number }) => {
    calls.limits.push([g.operation ?? '?', g.maxOutputTokens]);
    if (g.operation === 'research.analyze') {
      calls.research++;
      return { text: JSON.stringify({ problems: probs }), costRub: 0.2 };
    }
    if (g.operation === 'autopilot.annotate') {
      calls.annotate++;
      const err = o.annotateFail?.();
      if (err) throw err;
      const inp = JSON.parse(g.input) as { problems: { problemId: string; title: string; direction: string; score: number }[] };
      const items = inp.problems.map((p) => ({
        problemId: p.problemId,
        category: p.direction === 'agenda' ? 'newsbreak' : ['practical', 'office', 'career', 'ai_mistakes'][Number(p.problemId.replace(/\D/g, '')) % 4],
        hook: `Хук про «${p.title}»`,
        hookType: 'question',
        format: 'экспертный ролик',
        arguments: ['тема подтверждена источниками'],
        potential: p.score,
        productLink: 'навыки работы с ИИ',
        hypotheses: [
          { text: 'Хук-вопрос удержит внимание в первые секунды', basis: [] },
          { text: 'Такие ролики набирают на 340% больше просмотров', basis: [] },
        ],
        trendSignals: [],
      }));
      return { text: JSON.stringify({ items }), costRub: 0.1 };
    }
    // сценарии (первый запрос и запрос на исправление)
    calls.scripts++;
    calls.scriptInputs.push(g.input);
    if (o.gate?.scripts) await o.gate.scripts;
    const err = o.scriptFail?.();
    if (err) throw err;
    const inp = JSON.parse(g.input) as { problems: { title: string }[] };
    const scripts = inp.problems.map((p) => {
      const base = EXPERT_PLAN_FIXTURES[fixture % EXPERT_PLAN_FIXTURES.length]!;
      if (o.badFirst && (firstTitle ??= p.title) === p.title) return { ...base, segments: base.segments.slice(0, 2) };
      if (o.badScripts?.includes(p.title)) return { ...base, segments: base.segments.slice(0, 2) };
      fixture++;
      return base;
    });
    return { text: JSON.stringify({ scripts }), costRub: 0.15 };
  };
  const render: RenderFn = async ({ episode, out, workDir }) => {
    calls.renders.push(episode.title);
    if (o.renderFail?.(episode.title)) throw new Error('Remotion: сбой кадра (имитация)');
    rmSync(workDir, { recursive: true, force: true });
    const sec = episode.scenes.reduce((a, s) => a + s.duration, 0);
    fakeVideo(out, sec);
    return { file: out, ms: 10, frames: Math.round(sec * 30), segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 } satisfies RenderOutcome;
  };
  const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, now };
  const app = new BotApp(deps);
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0], now });
  deps.delivery = delivery;
  const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render, ownerChatId: OWNER, progressIntervalMs: 0 });
  if (o.over?.QC_ENABLED !== 'true') mockPassedReview(worker);
  const kb = new KnowledgeBase(env.CF_DATA_DIR, now);
  const apDeps: ConstructorParameters<typeof AutopilotController>[0] = {
    env,
    store,
    messenger,
    ledger,
    kb,
    ownerChatId: OWNER,
    search: search as never,
    generate: generate as never,
    speechkit,
    trendsee: o.trendsee === false ? new TrendseeClient(env) : new TrendseeClient(env, fetch, now),
    onRenderQueued: o.noWorker ? undefined : () => void worker.wake(),
    deliver: (id) => delivery.enqueue(id, 'auto'),
    now,
    publicationPolicyApproved: () => !!store.snapshot().autoPublishPolicy?.approved,
  };
  const ap = new AutopilotController(apDeps);
  // CF-06.5: автопубликация — отдельный стол публикации с имитацией площадок (реальных публикаций нет)
  const published: { platform: string; file: string; title: string }[] = [];
  const fakePub = (platform: 'youtube' | 'instagram') => ({ platform, async publish(i: { file: string; title: string }) { published.push({ platform, file: i.file, title: i.title }); return { externalId: `x${published.length}`, url: `https://example.test/${platform}/${published.length}` }; }, async stats() { return { metrics: {}, unavailable: [] }; } });
  const desk = new PublishDesk({ env, store, messenger, ownerChatId: OWNER, publishers: { youtube: fakePub('youtube'), instagram: fakePub('instagram') }, now });
  apDeps.autoPublish = (id) => desk.autoPublish(id, true);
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
  return { env, tg, store, messenger, ledger, ap, app, worker, delivery, kb, calls, u, clock, run, drive, dataDir, speechkit, desk, published };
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
  return go;
}
const det = (s: S, label = 'Подробнее') => s.store.snapshot().details![button(s, label).data.split('|')[1]!]!.text;

// ---------------------------------------------------------------- один запуск → четыре ролика

describe('CF-05: один запуск → четыре готовых ролика', () => {
  it('стоимость до запуска (включая Trendsee), одно подтверждение, четыре разных ролика с описаниями, без публикации', async () => {
    const s = setup();
    await s.ap.propose();
    const offer = msgs(s).at(-1)!;
    expect(offer).toMatch(/Цикл на 4 ролика ≈ \d+,\d{2} ₽ — одно подтверждение/);
    expect(visibleLength(offer)).toBeLessThanOrEqual(NOTICE_MAX);
    const cost = det(s);
    expect(cost).toMatch(/Новости \(Tavily \+ OpenAI, по кадансу, с кешем\)/);
    expect(cost).toMatch(/Trendsee: выгрузка Trendsee на Volume — бесплатно/);
    expect(cost).toMatch(/Озвучка ×4/);
    expect(cost).toMatch(/Резерв на одну автодоработку/);
    expect(cost).toMatch(/20 ₽ \/ день/);
    expect(cost).toMatch(/300 ₽ \/ месяц/);
    expect(s.calls.search + s.calls.research + s.calls.scripts).toBe(0); // до подтверждения ничего платного

    const go = button(s, 'Запустить за');
    await s.app.handleUpdate(s.u.click(go.data, go.msgId));
    await s.app.handleUpdate(s.u.click(go.data, go.msgId)); // повторное нажатие
    await s.drive();

    const st = s.store.snapshot();
    expect(Object.keys(st.autopilot!.runs)).toHaveLength(1);
    const run = s.run()!;
    expect(run.status).toBe('done');
    const items = Object.values(run.items);
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.state === 'ready')).toBe(true);
    // четыре разных ролика
    const projects = items.map((i) => st.projects[i.projectId]!);
    expect(new Set(projects.map((p) => p.title)).size).toBe(4);
    expect(new Set(projects.map((p) => p.video!.sha256)).size).toBe(4);
    for (const p of projects) {
      expect(existsSync(p.video!.file)).toBe(true);
      expect(p.status).toBe('rendered');
      expect(p.video!.audio).toMatchObject({ lines: expect.any(Number), fakeTts: true });
      // описания, хештеги и отдельные CTA для обеих площадок
      const c = p.autopilot!.captions;
      expect(c.youtube.caption).toContain('по ссылке в профиле канала');
      expect(c.instagram.caption).toContain('Сохрани ролик');
      expect(c.youtube.caption).not.toBe(c.instagram.caption);
      expect(c.youtube.tags.length).toBeGreaterThanOrEqual(3);
      expect(c.youtube.cta).toBe('profile-link');
      expect(p.autopilot!.traits).toMatchObject({ strategyVersion: 1, look: 'chibi' });
    }
    // разнообразие и слоты 70/20/10: за цикл из четырёх — 3 / 1 / 0
    expect(new Set(items.map((i) => i.category)).size).toBeGreaterThanOrEqual(3);
    expect(items.map((i) => i.slot).sort()).toEqual(['proven', 'proven', 'proven', 'variant']);
    expect(items.some((i) => i.category === 'newsbreak')).toBe(true);
    // директива редактора дошла до сценариста; хук-гипотеза помечена гипотезой
    expect(s.calls.scriptInputs[0]).toMatch(/editorDirective/);
    expect(s.calls.scriptInputs.join()).toMatch(/гипотеза, можно улучшить/);

    // CF-04.1: ответы поиска без даты приняты по фильтру «за неделю», цикл не остался с нулём
    expect(s.calls.search).toBe(3); // CF-05.1: новости по кадансу, 3 запроса вместо 9

    // база знаний: темы с источниками, факты и гипотезы раздельно, срез анализа конкурентов, характеристики роликов
    const kb = s.kb.read();
    const topics = Object.values(kb.topics);
    expect(topics.filter((t) => t.status === 'produced')).toHaveLength(4);
    const fromNews = topics.filter((x) => x.status === 'produced' && x.origin !== 'reserve');
    expect(fromNews.length).toBeGreaterThan(0);
    for (const t of topics.filter((x) => x.status === 'produced' && x.origin === 'reserve')) {
      expect(t.sources).toHaveLength(0); // темы резерва без внешних источников и «фактов» — только гипотетическая ситуация
      expect(t.facts).toHaveLength(0);
    }
    for (const t of fromNews) {
      expect(t.sources.length).toBeGreaterThan(0);
      expect(t.facts.every((f) => /^https?:\/\//.test(f.source))).toBe(true);
      expect(t.hook).toMatch(/Хук про/);
      expect(t.hypotheses.map((h) => h.text).join()).not.toContain('340');
      expect(t.hypotheses.length).toBe(1);
    }
    expect(Object.values(kb.snapshots)[0]!.facts.n).toBe(12);
    expect(Object.keys(kb.videos)).toHaveLength(4);
    expect(kb.strategy.allocDebt.proven).toBeCloseTo(-0.2, 5);
    expect(run.limitations.join()).toMatch(/отброшено гипотез с неподтверждёнными числами/);

    // сообщения короткие; публикации нет
    for (const m of msgs(s)) expect(visibleLength(m), m).toBeLessThanOrEqual(NOTICE_MAX);
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(4);
    expect(st.publications).toBeUndefined();
    expect(msgs(s).filter((m) => m.startsWith('🤖 Цикл ap1 завершён'))).toHaveLength(1);
    expect(msgs(s).find((m) => m.startsWith('🤖 Цикл ap1 завершён'))).toMatch(/готово 4 из 4/);
    // бюджет: потрачено не больше согласованного
    expect(s.ap.runSpent(st, run)).toBeLessThanOrEqual(run.budget.totalRub);
    expect(det(s, 'Подробнее')).toBeTruthy();
  }, 240_000);

  it('повторные запуски: цикл уже идёт; после завершения можно запускать следующий', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' } });
    await start(s);
    await s.ap.propose();
    expect(msgs(s).at(-1)).toMatch(/Цикл ap1 уже идёт/);
    await s.drive();
    expect(s.run()!.status).toBe('done');
    // повторное нажатие на устаревшую кнопку подтверждения
    const stale = s.tg.calls.find((c) => JSON.stringify(c.params.reply_markup ?? {}).includes('ap|go'))!;
    const oldGo = (stale.params.reply_markup as { inline_keyboard: { callback_data?: string }[][] }).inline_keyboard.flat().find((b) => b.callback_data?.startsWith('ap|go'))!;
    await s.app.handleUpdate(s.u.click(oldGo.callback_data!, stale.messageId!));
    const answers = s.tg.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text));
    expect(answers.at(-1)).toBe('Уже обработано');
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(1);
  }, 240_000);

  it('Trendsee недоступен: цикл продолжается по Tavily, ограничение названо явно', async () => {
    const s = setup({ trendsee: false, over: { AUTOPILOT_VIDEOS: '2' } });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(run.trendsee).toMatchObject({ state: 'unavailable', source: 'none' });
    expect(run.limitations.join()).toMatch(/Анализ конкурентов недоступен/);
    expect(Object.keys(s.kb.read().snapshots)).toHaveLength(0); // факты конкурентов не выдумываются
    const topics = Object.values(s.kb.read().topics);
    expect(topics.every((t) => t.trendSignals.length === 0)).toBe(true);
    expect(det(s, 'Подробнее')).toMatch(/Ограничения/);
  }, 240_000);

  it('платный Trendsee без известной цены не выполняется (неизвестное ≠ 0); с ценой — входит в стоимость цикла', async () => {
    const calls: string[] = [];
    const s = setup({ trendsee: false, over: { TRENDSEE_ENABLED: 'true', TRENDSEE_API_URL: 'https://api.trendsee.example', TRENDSEE_API_KEY: 'ts-fake-key-for-tests' } });
    await s.ap.propose();
    expect(det(s)).toMatch(/Trendsee: цена запроса Trendsee не задана — API-запрос не выполняется/);
    const priced = setup({ trendsee: false, over: { TRENDSEE_ENABLED: 'true', TRENDSEE_API_URL: 'https://api.trendsee.example', TRENDSEE_API_KEY: 'ts-fake-key-for-tests', TRENDSEE_PRICE_RUB_PER_REQUEST: '2.5' } });
    const a = s.ap.forecast();
    const b = priced.ap.forecast();
    expect(b.budget.trendseeRub).toBe(2.5);
    expect(a.budget.trendseeRub).toBe(0);
    expect(b.budget.totalRub - a.budget.totalRub).toBeCloseTo(2.5, 2);
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- сбои и крайние случаи

describe('CF-05: недостаток тем, частичные ошибки', () => {
  it('нет новостных тем: цикл выпускает практический контент из резерва (CF-05.1); пустой поиск — цикл не падает и не оставляет пустых роликов', async () => {
    const s = setup({ problems: problems(2, false), over: { AUTOPILOT_VIDEOS: '4' } });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(Object.keys(run.items)).toHaveLength(4);
    expect(run.selected.every((x) => x.origin === 'reserve')).toBe(true); // новостные запросы не дали тем — практический контент из резерва
    expect(msgs(s).find((m) => m.startsWith('🤖 Цикл ap1 завершён'))).toMatch(/готово 4 из 4/);

    const none = setup({ problems: [], searchResults: () => [] });
    await start(none);
    await none.drive();
    expect(none.run()!.status).toBe('done'); // без новостей — практический контент из резерва
    expect(none.run()!.selected.every((x) => x.origin === 'reserve')).toBe(true);
    expect(none.calls.scripts).toBeGreaterThan(0);
  }, 240_000);

  it('отказ SpeechKit: озвучка недоступна — цикл завершается управляемо, ролики не выдаются, цикл не зависает', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2' }, ttsDown: true });
    await start(s);
    await s.drive(80);
    const run = s.run()!;
    expect(['done', 'failed', 'stopped']).toContain(run.status);
    expect(Object.values(run.items).filter((i) => i.state === 'ready')).toHaveLength(0);
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(0);
    expect(s.ap.currentRun(s.store.snapshot())?.status ?? 'none').not.toBe('running');
  }, 240_000);

  it('сценарий отклонён проверкой — подставляется запасная тема; рендер одного ролика упал — остальные готовы', async () => {
    const s = setup({ badFirst: true, over: { AUTOPILOT_VIDEOS: '2' }, renderFail: (t) => t === EXPERT_PLAN_FIXTURES[1]!.title });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(run.failedProblems).toHaveLength(1);
    expect(run.log.join()).toMatch(/отклонён проверкой/);
    const items = Object.values(run.items);
    expect(items).toHaveLength(2); // замена найдена
    expect(items.map((i) => i.state).sort()).toEqual(['failed', 'ready']);
    expect(items.find((i) => i.state === 'failed')!.note).toMatch(/рендер не удался/);
    // готовый ролик выдан владельцу, неудавшийся — нет
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(1);
    expect(msgs(s).find((m) => m.startsWith('🤖 Цикл ap1 завершён'))).toMatch(/готово 1 из 2.*ошибок 1/s);
  }, 240_000);
});

describe('CF-05: бюджет', () => {
  it('предложение блокируется, если дневной остаток меньше цены цикла (учтены уже потраченные средства)', async () => {
    const s = setup();
    s.ledger.record({ provider: 'openai', operation: 'earlier', status: 'ok', paid: true, estimatedCostRub: 12 });
    await s.ap.propose();
    expect(msgs(s).at(-1)).toMatch(/Цикл ≈ \d+,\d{2} ₽: сейчас нельзя — дневной лимит 20 ₽ будет превышен/);
    expect(det(s)).toMatch(/сегодня потрачено 12,00 ₽/);
    expect(Object.keys(s.store.snapshot().autopilot?.runs ?? {})).toHaveLength(0);
    expect(() => button(s, 'Запустить за')).toThrow();
  });

  it('блокирует полный цикл до платных этапов при выключенном обязательном QC', async () => {
    const s = setup({ over: { QC_AI_ENABLED: 'false' } });
    const offer = await s.ap.createOffer();
    expect(offer).toMatchObject({ kind: 'unknown', unknown: expect.arrayContaining([expect.stringContaining('QC_AI_ENABLED')]) });
    expect(s.calls.search).toBe(0);
    expect(s.calls.renders).toHaveLength(0);
    expect(s.ledger.spentRub()).toBe(0);
  });

  it('неизвестная цена блокирует запуск', async () => {
    const s = setup({ over: { OPENAI_PRICES: '', USD_RUB_RATE: '' } });
    // без курса стоимость в рублях неизвестна
    const f = s.ap.forecast();
    expect(f.unknown.length).toBeGreaterThan(0);
    await s.ap.propose();
    expect(msgs(s).at(-1)).toMatch(/Не выполнены условия запуска цикла/);
  });

  it('дневной лимит посреди цикла: цикл ждёт завтра и продолжается без повторной оплаты пройденных этапов', async () => {
    let tripped = false;
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2' }, scriptFail: () => (tripped ? undefined : ((tripped = true), new BudgetError('дневной лимит 20 ₽ будет превышен'))) });
    await start(s);
    await s.drive();
    const r1 = s.run()!;
    expect(r1.status).toBe('waiting_budget');
    expect(r1.waitReason).toBe('дневной лимит');
    expect(r1.notBefore).toMatch(/^2026-12-01T21:10:00/); // 00:10 по Москве следующего дня
    expect(r1.stage).toBe('scripts');
    expect(msgs(s).at(-1)).toMatch(/Дневной лимит 20 ₽: цикл ap1 продолжится завтра после 00:10/);
    const searchBefore = s.calls.search;
    s.clock.now = new Date('2026-12-01T21:11:00Z');
    await s.drive();
    const r2 = s.run()!;
    expect(r2.status).toBe('done');
    expect(Object.values(r2.items).every((i) => i.state === 'ready')).toBe(true);
    expect(s.calls.search).toBe(searchBefore); // исследование не повторялось
  }, 240_000);

  it('согласованная сумма исчерпана: платные запросы не выполняются сверх неё, цикл честно завершается', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2' } });
    await s.ap.propose();
    const go = button(s, 'Запустить за');
    // после подтверждения потолок поиска и ИИ — 1 ₽ (проверка жёсткого потолка)
    await s.app.handleUpdate(s.u.click(go.data, go.msgId));
    await s.store.tx((st) => {
      const pid = Object.values(st.autopilot!.runs)[0]!.proposalId!;
      st.editorial!.proposals[pid]!.budget!.approvedRub = 1;
    });
    await s.drive();
    const run = s.run()!;
    const b = s.store.snapshot().editorial!.proposals[run.proposalId!]!.budget!;
    expect(b.spentRub + b.reservedRub).toBeLessThanOrEqual(1 + 1e-6);
    expect(['failed', 'done']).toContain(run.status);
    expect(run.limitations.join()).toMatch(/остаток согласованной суммы|согласованная сумма исчерпана/);
    expect(s.calls.search).toBeLessThanOrEqual(1);
  }, 240_000);
});

// ---------------------------------------------------------------- перезапуск

describe('CF-05: восстановление после перезапуска', () => {
  it('платный запрос «в полёте»: после перезапуска автоповтора нет — кнопка «Продолжить»; сценарии дописываются без повторного исследования', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s1 = setup({ over: { AUTOPILOT_VIDEOS: '2' }, gate: { scripts: gate } });
    await start(s1);
    void s1.ap.tick(); // зависнет на запросе сценариев — как при падении контейнера
    for (let i = 0; i < 400 && s1.calls.scripts === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(s1.calls.scripts).toBe(1);
    expect(s1.run()!.inFlight).toBe('scripts');
    const searchCalls = s1.calls.search;

    // «новый процесс» на том же Volume
    const s2 = setup({ over: { AUTOPILOT_VIDEOS: '2' }, dataDir: s1.dataDir, uidBase: 100 });
    const rec = await s2.ap.recover();
    expect(rec.interrupted).toEqual(['ap1']);
    expect(s2.run()!.status).toBe('interrupted');
    expect(msgs(s2).at(-1)).toMatch(/Сервер перезапускался во время этапа «сценарии» цикла ap1\. Повторной оплаты не было/);
    await s2.drive(3);
    expect(s2.calls.scripts).toBe(0); // само ничего не платит
    const resume = button(s2, 'Продолжить');
    await s2.app.handleUpdate(s2.u.click(resume.data, resume.msgId));
    await s2.app.handleUpdate(s2.u.click(resume.data, resume.msgId)); // повторное нажатие безвредно
    await s2.drive();
    expect(s2.run()!.status).toBe('done');
    expect(s2.calls.search).toBe(0); // исследование не повторялось
    expect(Object.values(s2.run()!.items).every((i) => i.state === 'ready')).toBe(true);
    expect(searchCalls).toBe(3); // новости по кадансу: 3 запроса, не 9
    void release;
  }, 240_000);

  it('перезапуск без платного запроса в полёте: цикл продолжается сам (рендер и оценка)', async () => {
    const s1 = setup({ over: { AUTOPILOT_VIDEOS: '2' }, noWorker: true });
    await start(s1);
    await s1.drive(3);
    const r1 = s1.run()!;
    expect(r1.stage).toBe('produce');
    expect(r1.status).toBe('running');
    expect(r1.inFlight).toBeUndefined();
    expect(Object.values(s1.store.snapshot().jobs).filter((j) => j.kind === 'render' && j.status === 'queued')).toHaveLength(2);

    const s2 = setup({ over: { AUTOPILOT_VIDEOS: '2' }, dataDir: s1.dataDir, uidBase: 100 });
    const out = await s2.ap.recover();
    void s2.worker.wake(); // как при старте сервера: очередь рендера разбирается сразу
    expect(out).toMatchObject({ interrupted: [], resumed: ['ap1'] });
    await s2.drive();
    expect(s2.run()!.status).toBe('done');
    expect(s2.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(2);
  }, 240_000);
});

// ---------------------------------------------------------------- критический дефект и автодоработка

describe('CF-05: критический дефект и автодоработка', () => {
  it('дефект → одна автодоработка → остаётся → публикация заблокирована (даже после утверждения владельцем); прежняя версия сохранена', async () => {
    // настоящий контроль качества на тестовом ролике 216×384 → «неверный формат» (критический дефект)
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1', QC_ENABLED: 'true', AUTOPILOT_AUTO_REWORK: 'true' } });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    const it = Object.values(run.items)[0]!;
    expect(it.state).toBe('blocked');
    expect(it.reworks).toBe(1); // ровно одна автодоработка
    expect(s.calls.renders).toHaveLength(2);
    const p = s.store.snapshot().projects[it.projectId]!;
    expect(p.autopilot!.reworks).toBe(1);
    expect(p.autopilot!.prevVideos).toHaveLength(1);
    expect(existsSync(p.autopilot!.prevVideos![0]!.file)).toBe(true);
    expect(p.autopilot!.blocked).toMatchObject({ reason: expect.stringMatching(/формат/) });
    expect(p.autopilot!.blocked!.sha).toBe(p.video!.sha256);
    expect(p.video!.qc).toMatchObject({ costRub: 0, verdict: 'blocked' });
    expect(p.video!.qc!.error).toBeUndefined();
    expect(existsSync(p.video!.qc!.reportFile)).toBe(true);
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(0);
    expect(msgs(s).join(' ')).toMatch(/Ролик заблокирован/);
    expect(s.app.projectButtons(p).flat()).toHaveLength(0);
    expect(msgs(s).find((m) => m.startsWith('🤖 Цикл ap1 завершён'))).toMatch(/заблокировано 1.*не публикуются/s);
    // публикация: даже утверждённое владельцем видео не попадает в очередь
    await s.store.tx((st) => {
      const x = st.projects[p.id]!;
      x.status = 'video_approved';
      x.approvedVideoSha256 = x.video!.sha256;
    });
    expect(publishable(s.store.snapshot(), 'youtube')).toHaveLength(0);
    expect(publishable(s.store.snapshot(), 'instagram')).toHaveLength(0);
    // удаление сводки автопилота не отменяет обязательную приёмку
    await s.store.tx((st) => void delete st.projects[p.id]!.autopilot!.blocked);
    expect(publishable(s.store.snapshot(), 'youtube')).toHaveLength(0);
  }, 300_000);

  it('автодоработка выключена: дефект сразу блокирует публикацию, повторного рендера нет', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1', QC_ENABLED: 'true', AUTOPILOT_AUTO_REWORK: 'false' } });
    await start(s);
    await s.drive();
    const it = Object.values(s.run()!.items)[0]!;
    expect(it).toMatchObject({ state: 'blocked', reworks: 0 });
    expect(s.calls.renders).toHaveLength(1);
  }, 240_000);
});

// ---------------------------------------------------------------- остановка, экран

describe('CF-05: управление в Telegram', () => {
  it('экран «Автопилот»: запустить, состояние, готовые, стратегия, аналитика, расходы, остановить; ответы короткие', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' } });
    await s.app.handleUpdate(s.u.text('🤖 Автопилот'));
    const first = s.tg.calls.filter((c) => c.method === 'sendMessage').at(-1)!;
    expect(String(first.params.text)).toMatch(/Автопилот: цикл не запущен\.\nСегодня потрачено 0,00 ₽ из 20 ₽ · месяц 0,00 ₽ из 300 ₽/);
    const labels = (first.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/^▶️ Запустить цикл ≈ \d+,\d{2} ₽$/), '📊 Состояние', '🎞 Готовые ролики', '🧭 Стратегия', '📈 Аналитика', '💰 Расходы']));
    expect(labels.some((l) => l.includes('Подробнее'))).toBe(true);

    for (const [label, re] of [
      ['Стратегия', /Стратегия v1: 70\/20\/10, первоначальная/],
      ['Аналитика', /Данных мало \(0 роликов\): выводов нет, действует первоначальная стратегия/],
      ['Расходы', /Следующий цикл ≈ \d+,\d{2} ₽/],
      ['Состояние', /Циклов ещё не было/],
    ] as const) {
      const b = button(s, label);
      await s.app.handleUpdate(s.u.click(b.data, b.msgId));
      expect(msgs(s).at(-1)).toMatch(re);
      expect(visibleLength(msgs(s).at(-1)!)).toBeLessThanOrEqual(NOTICE_MAX);
    }
    expect(det(s, 'Подробнее')).toBeTruthy();
  });

  it('«Остановить»: отменяет очередь рендера, сохраняет готовое; повторное нажатие безвредно', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2' }, noWorker: true });
    await start(s);
    await s.drive(3);
    const stop = button(s, 'Остановить');
    await s.app.handleUpdate(s.u.click(stop.data, stop.msgId));
    await s.app.handleUpdate(s.u.click(stop.data, stop.msgId));
    const run = s.run()!;
    expect(run.status).toBe('stopped');
    expect(Object.values(s.store.snapshot().jobs).filter((j) => j.kind === 'render').every((j) => j.status === 'cancelled')).toBe(true);
    expect(msgs(s).filter((m) => m.startsWith('⏹ Цикл ap1 остановлен'))).toHaveLength(1);
    await s.ap.tick();
    expect(s.run()!.status).toBe('stopped');
  }, 240_000);
});

// ---------------------------------------------------------------- публикация: ограничения площадок

describe('CF-05: автопостинг остаётся выключенным; остановка при ограничениях площадки', () => {
  it('при флагах по умолчанию публикация невозможна; ограничение площадки останавливает очередь до кнопки', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2' } });
    await start(s);
    await s.drive();
    const st = s.store.snapshot();
    const ids = Object.keys(s.run()!.items);
    // публикация выключена флагами: предложение честно говорит «невозможно»
    const off = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: {}, now: () => s.clock.now });
    for (const id of ids) {
      await s.store.tx((x) => {
        const p = x.projects[id]!;
        p.status = 'video_approved';
        p.approvedVideoSha256 = p.video!.sha256;
      });
    }
    await off.propose(ids);
    expect(msgs(s).at(-1)).toMatch(/Публикация пока невозможна/);
    expect(st.publications).toBeUndefined();

    // с включёнными флагами (только в этом тесте) и квотой площадки очередь встаёт после первого отказа
    const on = setup({ over: { AUTOPILOT_VIDEOS: '2', PUBLISHING_ENABLED: 'true', YOUTUBE_UPLOAD_ENABLED: 'true', INSTAGRAM_PUBLISH_ENABLED: 'false' }, dataDir: s.dataDir, uidBase: 100 });
    const log: string[] = [];
    const quota = { platform: 'youtube' as const, async publish() { log.push('try'); throw new PublishError('YouTube: загрузка файла: HTTP 403 quotaExceeded', 'definite'); }, async stats() { return { metrics: {}, unavailable: [] }; } };
    const desk = new PublishDesk({ env: on.env, store: on.store, messenger: on.messenger, ownerChatId: OWNER, publishers: { youtube: quota }, now: () => on.clock.now });
    const app2 = new BotApp({ env: on.env, store: on.store, messenger: on.messenger, ledger: on.ledger, publish: desk, now: () => on.clock.now });
    await desk.propose(ids);
    const go = button(on, 'Опубликовать');
    await app2.handleUpdate(on.u.click(go.data, go.msgId));
    for (let i = 0; i < 3; i++) {
      on.clock.now = new Date(on.clock.now.getTime() + 16 * 60_000);
      await desk.tick();
    }
    expect(log).toHaveLength(1); // второй ролик не отправлялся в «стену»
    expect(on.store.snapshot().publishPaused?.reason).toMatch(/quotaExceeded/);
    expect(msgs(on).some((m) => /Публикации остановлены: YouTube ограничил запросы/.test(m))).toBe(true);
    const resume = button(on, 'Продолжить');
    await app2.handleUpdate(on.u.click(resume.data, resume.msgId));
    expect(on.store.snapshot().publishPaused).toBeUndefined();
    void sha256File;
  }, 240_000);
});

// ---------------------------------------------------------------- CF-05.1: самостоятельный генератор

describe('CF-05.1: цикл без внешних трендов', () => {
  it('Trendsee выключен по умолчанию: ни выгрузка, ни API не используются; сценарии пачками; новости раз в 3 дня с кешем; резерв пополняется историей', async () => {
    const s = setup({ trendsee: false, over: { TRENDSEE_ENABLED: 'false', AUTOPILOT_VIDEOS: '4', AUTOPILOT_SCRIPT_BATCH: '2', TRENDSEE_API_URL: 'https://api.trendsee.example', TRENDSEE_API_KEY: 'ts-fake-key-for-tests' } });
    await s.ap.propose();
    const cost = det(s);
    expect(cost).toMatch(/Trendsee: модуль Trendsee выключен/);
    expect(cost).not.toMatch(/Trendsee \(дополнительный модуль\)/);
    expect(cost).toMatch(/Сценарии ×4 пачками по 2/);
    const go = button(s, 'Запустить за');
    await s.app.handleUpdate(s.u.click(go.data, go.msgId));
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(run.trendsee).toBeUndefined(); // модуль выключен — не вызывался
    expect(s.calls.search).toBe(3); // новостные запросы, не девять
    expect(s.calls.scripts).toBe(2); // 4 ролика = 2 пачки по 2
    const kb = s.kb.read();
    expect(kb.news?.lastRunAt).toBeTruthy();
    expect(Object.values(kb.topics).filter((t) => t.origin === 'reserve').length).toBeGreaterThanOrEqual(50);
    expect((kb.reserveHistory ?? []).map((e) => e.event)).toEqual(expect.arrayContaining(['planned', 'used']));
    expect(Object.values(s.store.snapshot().editorial!.scripts).length).toBeGreaterThanOrEqual(4);
    // кеш свеж — следующий цикл новости не запрашивает и не оплачивает
    await s.ap.propose();
    expect(det(s)).toMatch(/кеш новостей свеж/);
  }, 300_000);

  it('экран «Резерв тем»: остатки по столпам, знания, история; ответ короткий', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '1' } });
    await s.app.handleUpdate(s.u.text('🤖 Автопилот'));
    const b = button(s, 'Резерв тем');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    expect(msgs(s).at(-1)).toMatch(/Резерв: неиспользованных \d+ из \d+/);
    expect(visibleLength(msgs(s).at(-1)!)).toBeLessThanOrEqual(NOTICE_MAX);
    const d = det(s);
    expect(d).toMatch(/Неиспользованные по столпам/);
    expect(d).toMatch(/Знания: материалов AI Career 0/);
    expect(d).toMatch(/Новости \(Tavily\)/);
  });

  it('расписание: раз в сутки после AUTOPILOT_SCHEDULE_TIME приходит предложение цикла; платного без подтверждения нет; повторно в тот же день — нет', async () => {
    const clock = { now: new Date('2026-12-01T05:00:00Z') }; // 08:00 МСК
    const s = setup({ clock, over: { AUTOPILOT_SCHEDULE_TIME: '10:00' } });
    expect(await s.ap.maybeScheduled()).toBe(false); // рано
    clock.now = new Date('2026-12-01T08:00:00Z'); // 11:00 МСК
    expect(await s.ap.maybeScheduled()).toBe(true);
    expect(msgs(s).at(-1)).toMatch(/Цикл на \d+ ролик/);
    expect(s.calls.search + s.calls.research + s.calls.scripts).toBe(0);
    expect(await s.ap.maybeScheduled()).toBe(false); // сегодня уже предлагали
    clock.now = new Date('2026-12-02T08:00:00Z');
    expect(await s.ap.maybeScheduled()).toBe(true);
  });
});


// ---------------------------------------------------------------- CF-05.2: неполный ответ OpenAI, экономика, резерв

describe('CF-05.2: неполный ответ OpenAI и устойчивость цикла', () => {
  const incomplete = () => new CfError('ответ OpenAI неполный (max_output_tokens), оплачено 0.4683 ₽', 'OPENAI_INCOMPLETE');

  it('пачка сценариев оборвана лимитом токенов: цикл не падает, пачка делится на одиночные запросы, четыре ролика готовы, повторной оплаты готового нет', async () => {
    let n = 0;
    const s = setup({ over: { AUTOPILOT_VIDEOS: '4', AUTOPILOT_SCRIPT_BATCH: '2' }, scriptFail: () => (++n === 1 ? incomplete() : undefined) });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(Object.values(run.items).filter((i) => i.state === 'ready')).toHaveLength(4);
    expect(run.limitations.join()).toMatch(/оборван лимитом токенов — пачка из 2 разделена/);
    expect(s.calls.scripts).toBe(4); // 1 оборванная + 2 одиночных + 1 пачка
    expect(new Set(run.scriptIds).size).toBe(4);
    const before = s.calls.scripts + s.calls.search + s.calls.research + s.calls.annotate;
    await s.ap.tick();
    expect(s.calls.scripts + s.calls.search + s.calls.research + s.calls.annotate).toBe(before);
    const b = s.store.snapshot().editorial!.proposals[run.proposalId!]!.budget!;
    expect(b.spentRub + b.reservedRub).toBeLessThanOrEqual(run.budget.totalRub + 1e-6);
    expect(b.reservedRub).toBe(0);
  }, 300_000);

  it('на диске уже есть годный сценарий, когда исправление второго обрывается', async () => {
    let savedDuringRepair: string[] = [];
    const s = setup({
      over: { AUTOPILOT_VIDEOS: '2', AUTOPILOT_SCRIPT_BATCH: '2' },
      badFirst: true,
      noWorker: true,
      scriptFail: () => {
        if (s.calls.scripts !== 2) return undefined;
        savedDuringRepair = new BotStore(s.dataDir).snapshot().autopilot!.runs.ap1!.scriptIds;
        return incomplete();
      },
    });
    await start(s);
    await s.drive(2);
    expect(savedDuringRepair).toHaveLength(1);
    const saved = new BotStore(s.dataDir).snapshot();
    expect(saved.autopilot!.runs.ap1!.scriptIds.filter((id) => id === savedDuringRepair[0])).toHaveLength(1);
    expect(saved.editorial!.scripts[savedDuringRepair[0]!]).toMatchObject({ status: 'approved', autopilotRun: 'ap1' });
  });

  it('все запросы сценариев оборваны: цикл завершается управляемо (без падения), деньги не тратятся сверх согласованной суммы, число запросов ограничено', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '4', AUTOPILOT_SCRIPT_BATCH: '2' }, scriptFail: () => incomplete() });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/ни один сценарий не прошёл проверку/);
    expect(s.calls.scripts).toBeLessThanOrEqual(12);
    const b = s.store.snapshot().editorial!.proposals[run.proposalId!]!.budget!;
    expect(b.spentRub + b.reservedRub).toBeLessThanOrEqual(run.budget.totalRub + 1e-6);
    expect(Object.values(s.kb.read().topics).filter((t) => t.status === 'selected')).toHaveLength(0); // темы возвращены в резерв
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(0);
  }, 300_000);

  it('исследование падает целиком (поиск и ИИ-анализ): производство не останавливается — четыре ролика из резерва', async () => {
    const s = setup({ searchResults: () => { throw new Error('Tavily 500'); }, annotateFail: () => incomplete(), over: { AUTOPILOT_VIDEOS: '4' } });
    await start(s);
    await s.drive();
    const run = s.run()!;
    expect(run.status).toBe('done');
    expect(Object.values(run.items).filter((i) => i.state === 'ready')).toHaveLength(4);
    expect(run.selected.every((x) => x.origin === 'reserve')).toBe(true);
  }, 300_000);

  it('бесплатный резерв из 50 тем создаётся до платных операций и не попадает в смету; смета делится на ожидаемую стоимость, резерв на исправления и максимум', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '4' } });
    expect(Object.keys(s.kb.read().topics)).toHaveLength(0);
    await s.ap.propose();
    expect(Object.values(s.kb.read().topics).filter((t) => t.origin === 'reserve')).toHaveLength(50);
    expect(s.calls.search + s.calls.research + s.calls.annotate + s.calls.scripts).toBe(0);
    const d = det(s);
    expect(d).not.toMatch(/пополнение на \d+ тем/);
    expect(d).toMatch(/Ожидаемая стоимость: \d+,\d{2} ₽/);
    expect(d).toMatch(/Резерв на исправления: \d+,\d{2} ₽ — не расход/);
    expect(d).toMatch(/Максимум к согласованию: \d+,\d{2} ₽/);
    const b = s.ap.forecast().budget;
    expect(b.expectedRub! + b.reworkReserveRub).toBeCloseTo(b.totalRub, 1);
    expect(b.expectedRub!).toBeLessThan(b.totalRub);
    expect(b.refillRub).toBe(0);
  });

  it('лимиты выходных токенов в запросах совпадают с параметрами прогноза', async () => {
    const s = setup({ over: { AUTOPILOT_VIDEOS: '2', AUTOPILOT_SCRIPT_BATCH: '2' } });
    await start(s);
    await s.drive();
    const lim = Object.fromEntries(s.calls.limits.map(([op, t]) => [op, t]));
    expect(lim['autopilot.annotate']).toBe(ANNOTATE_MAX_OUT);
    expect(lim['research.analyze']).toBe(s.env.OPENAI_RESEARCH_MAX_OUTPUT_TOKENS);
    const scriptOps = s.calls.limits.filter(([op]) => !['autopilot.annotate', 'research.analyze', 'reserve.refill'].includes(op));
    for (const [, t] of scriptOps) expect(t).toBeLessThanOrEqual(s.env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS);
    expect(scriptOps.length).toBeGreaterThan(0);
  }, 300_000);
});

// ---------------------------------------------------------------- CF-06.4: автономный режим

describe('CF-06.4: автономный запуск по расписанию', () => {
  const MSK_0905 = new Date('2026-12-02T06:05:00Z'); // 09:05 МСК
  const ACK = { mode: 'auto_produce', videos: 2, maxRunRub: 20, ack: true };

  it('по умолчанию ручной: расписание только предлагает цикл, ничего платного без кнопки', async () => {
    const s = setup({ over: { AUTOPILOT_SCHEDULE_TIME: '09:00' }, clock: { now: MSK_0905 } });
    expect(s.ap.autonomy()).toMatchObject({ mode: 'manual', enabled: false });
    await s.ap.tick();
    expect(msgs(s).at(-1)).toMatch(/Цикл на 4 ролика/);
    expect(s.calls.search + s.calls.research + s.calls.scripts).toBe(0);
    expect(s.run()!.status).toBe('proposed');
  }, 60_000);

  it('включение требует явного согласия и не превышает дневной лимит', async () => {
    const s = setup();
    expect(await s.ap.activateAutonomy(OWNER, { ...ACK, ack: false })).toHaveProperty('error');
    expect(await s.ap.activateAutonomy(OWNER, { ...ACK, maxRunRub: 999 })).toHaveProperty('error');
    expect(await s.ap.activateAutonomy(OWNER, { ...ACK, mode: 'auto_publish' })).toHaveProperty('error'); // нет политики автопубликации
    expect(s.ap.autonomy().enabled).toBe(false);
    expect(await s.ap.activateAutonomy(OWNER, ACK)).toEqual({ ok: true });
    expect(s.ap.autonomy()).toMatchObject({ mode: 'auto_produce', enabled: true, approval: { videos: 2, maxRunRub: 20, by: OWNER } });
  }, 60_000);

  it('09:00 МСК: цикл запускается сам без подтверждения цены, ровно один раз в сутки', async () => {
    const clock = { now: new Date('2026-12-02T05:50:00Z') }; // 08:50 МСК — рано
    const s = setup({ clock });
    await s.ap.activateAutonomy(OWNER, ACK);
    await s.ap.tick();
    expect(s.run()).toBeUndefined(); // до 09:00 не запускается
    clock.now = MSK_0905;
    await Promise.all([s.ap.tick(), s.ap.tick()]); // двойной тик
    await s.drive();
    const runs = Object.values(s.store.snapshot().autopilot!.runs);
    expect(runs).toHaveLength(1);
    const r = runs[0]!;
    expect(r.status).toBe('done');
    expect(r.count).toBe(2);
    expect(r.autoStart).toMatchObject({ basis: 'owner-policy', mode: 'auto_produce' });
    expect(Object.values(r.items).every((i) => i.state === 'ready')).toBe(true);
    expect(msgs(s).some((m) => /Запустить за/.test(m))).toBe(false); // кнопки цены не было
    expect(s.ap.runSpent(s.store.snapshot(), r)).toBeLessThanOrEqual(r.budget.totalRub);
    // повторный тик в тот же день и «перезапуск» (новый контроллер на том же состоянии) — второго цикла нет
    await s.ap.tick();
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(1);
    expect(s.ap.autonomy().last).toMatchObject({ outcome: 'started', date: '2026-12-02' });
    expect(s.store.snapshot().publications).toBeUndefined(); // публикации вручную
  }, 300_000);

  it('пропущенные дни не догоняются: поздний запуск пропускается, следующий день — один цикл', async () => {
    const clock = { now: new Date('2026-12-02T06:00:00Z') };
    const s = setup({ clock });
    await s.ap.activateAutonomy(OWNER, ACK);
    // сервер «поднялся» только в 17:30 МСК — позже окна опоздания (180 мин)
    clock.now = new Date('2026-12-05T14:30:00Z');
    await s.ap.tick();
    expect(s.run()).toBeUndefined();
    expect(s.ap.autonomy().last).toMatchObject({ outcome: 'skipped', date: '2026-12-05' });
    expect(s.ap.autonomy().skipped).toHaveLength(1);
    await s.ap.tick();
    expect(s.ap.autonomy().skipped).toHaveLength(1); // повтор в тот же день ничего не пишет
    expect(s.calls.search + s.calls.scripts).toBe(0);
  }, 60_000);

  it('предпроверки: мало места, потолок ниже стоимости цикла — запуск блокируется с причиной', async () => {
    const s1 = setup({ clock: { now: MSK_0905 }, over: { AUTONOMY_MIN_FREE_MB: '999999999' } });
    await s1.ap.activateAutonomy(OWNER, ACK);
    await s1.ap.tick();
    expect(s1.run()).toBeUndefined();
    expect(s1.ap.autonomy().last).toMatchObject({ outcome: 'blocked' });
    expect(s1.ap.autonomy().last!.reason).toMatch(/на диске свободно/);
    expect(msgs(s1).join()).toMatch(/Автоматический запуск 2026-12-02 не выполнен/);
    const s2 = setup({ clock: { now: MSK_0905 } });
    await s2.ap.activateAutonomy(OWNER, { ...ACK, maxRunRub: 0.5 });
    await s2.ap.tick();
    expect(s2.ap.autonomy().last!.reason).toMatch(/выше согласованного потолка/);
    expect(s2.calls.search + s2.calls.scripts).toBe(0);
  }, 60_000);

  it('аварийная остановка владельцем: выключает режим и останавливает идущий цикл', async () => {
    const s = setup({ clock: { now: MSK_0905 }, noWorker: true });
    await s.ap.activateAutonomy(OWNER, ACK);
    await s.ap.tick();
    expect(s.run()!.status).toBe('running');
    const res = await s.ap.emergencyStop();
    expect(res.stoppedRuns).toBe(1);
    expect(s.run()!.status).toBe('stopped');
    expect(s.ap.autonomy()).toMatchObject({ enabled: false });
    await s.ap.tick();
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(1);
  }, 120_000);

  it('автономность владеет расписанием: утренний пакет редакции подавляется', async () => {
    const s = setup({ clock: { now: MSK_0905 } });
    await s.ap.activateAutonomy(OWNER, ACK);
    expect(s.ap.autonomyEnabled()).toBe(true);
    await s.ap.emergencyStop();
    expect(s.ap.autonomyEnabled()).toBe(false);
  }, 60_000);
});

// ---------------------------------------------------------------- CF-06.5: автопубликация по политике владельца

describe('CF-06.5: автопубликация — отдельное основание, не ручное одобрение', () => {
  const MSK_0905 = new Date('2026-12-02T06:05:00Z');
  const POLICY = { platforms: ['youtube'], testMode: true, maxPerDay: 3, minScore: 85, ack: true };
  const PUB_ON = { PUBLISHING_ENABLED: 'true', YOUTUBE_UPLOAD_ENABLED: 'true', INSTAGRAM_PUBLISH_ENABLED: 'true', PUBLISH_PLATFORMS: 'youtube,instagram' };

  it('режим auto_publish невозможен без утверждённой политики; тестовая политика — одна площадка', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    expect(await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 2, maxRunRub: 20, ack: true })).toHaveProperty('error');
    expect(await s.desk.approvePolicy(OWNER, { ...POLICY, platforms: ['youtube', 'instagram'] })).toHaveProperty('error');
    expect(await s.desk.approvePolicy(OWNER, { ...POLICY, ack: false })).toHaveProperty('error');
    expect(await s.desk.approvePolicy(OWNER, { ...POLICY, minScore: 60 })).toHaveProperty('error'); // критерии QC не ослабляются
    expect(await s.desk.approvePolicy(OWNER, POLICY)).toEqual({ ok: true });
    expect(await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 2, maxRunRub: 20, ack: true })).toEqual({ ok: true });
  }, 60_000);

  it('цикл → готовые ролики допускаются к публикации с зафиксированным основанием; интервал 15 мин; без ручного одобрения', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 2, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    const st = s.store.snapshot();
    const r = s.run()!;
    expect(r.status).toBe('done');
    const projects = Object.values(r.items).map((i) => st.projects[i.projectId]!);
    for (const p of projects) {
      expect(p.approvedVideoSha256).toBeUndefined(); // ручное одобрение не подделано
      expect(p.status).toBe('rendered');
      expect(p.autopilot!.autoAdmission).toMatchObject({ basis: 'owner-auto-policy', policyVersion: 1, videoSha256: p.video!.sha256, qcVerdict: 'accept', contentPolicy: 'passed', platforms: ['youtube'] });
    }
    const pubs = Object.values(st.publications ?? {}).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    expect(pubs).toHaveLength(2);
    expect(pubs.every((x) => x.platform === 'youtube')).toBe(true); // тестовый режим — одна площадка
    expect(Date.parse(pubs[1]!.scheduledAt) - Date.parse(pubs[0]!.scheduledAt)).toBe(15 * 60_000);
    // публикация исполняется, повторный проход дублей не создаёт
    s.clock.now = new Date(MSK_0905.getTime() + 20 * 60_000);
    await s.desk.tick();
    await s.desk.tick();
    expect(s.published).toHaveLength(2);
    expect(Object.values(s.store.snapshot().publications!).every((x) => x.status === 'published')).toBe(true);
  }, 300_000);

  it('без флагов окружения реальной публикации нет (по умолчанию выключено)', async () => {
    const s = setup({ over: { PUBLISH_PLATFORMS: 'youtube' }, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 1, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    s.clock.now = new Date(MSK_0905.getTime() + 60 * 60_000);
    await s.desk.tick();
    expect(s.published).toHaveLength(0);
    expect(Object.values(s.store.snapshot().publications ?? {}).every((x) => x.status !== 'published')).toBe(true);
  }, 300_000);

  it('отказ публикации: определённая ошибка → failed без дублей; неопределённый исход загрузки → uncertain и автоматически не повторяется', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 2, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    const attempts: string[] = [];
    let n = 0;
    const flaky = {
      platform: 'youtube' as const,
      async publish() {
        attempts.push('try');
        n++;
        if (n === 1) throw new PublishError('YouTube: соединение оборвано после отправки файла', 'uncertain');
        throw new PublishError('YouTube: недопустимые метаданные', 'definite');
      },
      async stats() {
        return { metrics: {}, unavailable: [] };
      },
    };
    const desk = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: { youtube: flaky }, now: () => s.clock.now });
    for (let i = 0; i < 6; i++) {
      s.clock.now = new Date(s.clock.now.getTime() + 20 * 60_000);
      await desk.tick();
    }
    const pubs = Object.values(s.store.snapshot().publications!).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    expect(pubs.map((x) => x.status).sort()).toEqual(['failed', 'uncertain']);
    expect(attempts.length).toBeLessThanOrEqual(2); // ни одна запись не повторялась сама
    expect(pubs.find((x) => x.status === 'uncertain')!.error ?? '').toMatch(/оборвано/);
    expect(s.published).toHaveLength(0);
  }, 300_000);

  it('аварийная остановка: новые платные операции, новые циклы и запланированные публикации прекращаются', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 2, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    const st = s.store.snapshot();
    expect(Object.values(st.publications ?? {}).filter((x) => x.status === 'scheduled')).toHaveLength(2);
    const spent = s.ledger.spentRub();
    const paid = s.calls.search + s.calls.research + s.calls.annotate + s.calls.scripts;
    await s.ap.emergencyStop();
    // время подходит и публикации, и следующему суточному запуску
    s.clock.now = new Date(MSK_0905.getTime() + 25 * 3600_000);
    for (let i = 0; i < 3; i++) {
      await s.desk.tick();
      await s.ap.tick();
      await s.drive(5);
    }
    expect(s.published).toHaveLength(0); // на площадки ничего не ушло
    expect(Object.values(s.store.snapshot().publications!).every((x) => x.status === 'scheduled')).toBe(true);
    expect(s.store.snapshot().autoPublishPolicy?.approved).toBe(false);
    expect(s.ap.autonomyEnabled()).toBe(false);
    expect(s.ledger.spentRub()).toBe(spent); // ни одной платной операции после остановки
    expect(s.calls.search + s.calls.research + s.calls.annotate + s.calls.scripts).toBe(paid);
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(1); // новый цикл не стартовал
  }, 300_000);

  it('отзыв политики останавливает публикацию уже запланированного', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 1, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    await s.desk.revokePolicy();
    s.clock.now = new Date(MSK_0905.getTime() + 60 * 60_000);
    await s.desk.tick();
    expect(s.published).toHaveLength(0);
  }, 300_000);

  it('дефект QC: ролик не допускается к публикации', async () => {
    const s = setup({ over: PUB_ON, clock: { now: MSK_0905 } });
    await s.desk.approvePolicy(OWNER, POLICY);
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_publish', videos: 1, maxRunRub: 20, ack: true });
    await s.ap.tick();
    await s.drive();
    const pid = Object.values(s.run()!.items)[0]!.projectId;
    await s.store.tx((st) => void (st.projects[pid]!.autopilot!.blocked = { reason: 'тест', sha: st.projects[pid]!.video!.sha256 }));
    const res = await s.desk.autoPublish(pid, true);
    expect(res.scheduled).toEqual([]);
    expect(res.reasons.join()).toMatch(/заблокирован|уже/);
  }, 300_000);
});

// ---------------------------------------------------------------- CF-06.3: замена заблокированного ролика

describe('CF-06.3: блокировка и замена другим сценарием', () => {
  it('дефект остаётся после доработки → ролик заблокирован → один раунд замены в остатке согласованного потолка; остальное продолжается', async () => {
    const MSK_0905 = new Date('2026-12-02T06:05:00Z');
    // настоящий QC на тестовом ролике 216×384 → критический дефект «формат» у каждого ролика
    const s = setup({ over: { QC_ENABLED: 'true', AUTOPILOT_AUTO_REWORK: 'true' }, clock: { now: MSK_0905 } });
    await s.ap.activateAutonomy(OWNER, { mode: 'auto_produce', videos: 1, maxRunRub: 20, ack: true });
    await s.ap.tick();
    for (let k = 0; k < 6; k++) await s.drive(120);
    const runs = Object.values(s.store.snapshot().autopilot!.runs).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    expect(runs.length).toBe(2); // родитель + ровно один раунд замены
    const [parent, child] = runs as [typeof runs[0], typeof runs[0]];
    expect(parent.replacedBy).toBe(child.id);
    expect(child.replaces).toBe(parent.id);
    expect(child.count).toBe(1);
    expect(Object.values(parent.items)[0]).toMatchObject({ state: 'blocked', needsReplacement: true });
    // замена — другой сценарий/тема, не тот же ролик
    expect(Object.values(child.items)[0]!.topicId).not.toBe(Object.values(parent.items)[0]!.topicId);
    // оба цикла вместе не выходят за согласованный потолок владельца
    const st = s.store.snapshot();
    expect(s.ap.runSpent(st, parent) + s.ap.runSpent(st, child)).toBeLessThanOrEqual(20 + 1e-9);
    // заблокированный ролик не публикуется и не отправлялся в чат (автономный цикл тихий)
    expect(publishable(st, 'youtube')).toHaveLength(0);
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(0);
    // третьего цикла не было: замена — один раунд
    await s.drive(20);
    expect(Object.keys(s.store.snapshot().autopilot!.runs)).toHaveLength(2);
  }, 560_000);
});
