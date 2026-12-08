import { mockQcConfig } from './visualQaFixture.js';
import { passedReview } from './visualQaFixture.js';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256File } from '../src/bot/compare.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { visibleLength } from '../src/bot/ui.js';
import { Ledger } from '../src/core/ledger.js';
import { EditorialController } from '../src/editorial/controller.js';
import { planCycle } from '../src/editorial/library.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { InstagramPublisher, type PlatformPublisher, PublishError, YouTubePublisher } from '../src/publish/platforms.js';
import { PublishDesk, readiness, schedule } from '../src/publish/queue.js';
import { FAKE, testEnv } from './helpers.js';

const OWNER = 777000111;
const PRICES = { OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', TAVILY_API_KEY: FAKE.tavily, TAVILY_PRICE_USD_PER_CREDIT: '0.008', OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', PAID_OPERATIONS_ALLOWED: 'true' };
const PUB_ON = { PUBLISHING_ENABLED: 'true', INSTAGRAM_PUBLISH_ENABLED: 'true', YOUTUBE_UPLOAD_ENABLED: 'true', INSTAGRAM_ACCESS_TOKEN: 'IGQ-fake-token-for-tests-only' };

function setup(over: Record<string, string> = {}) {
  const clock = { now: new Date('2026-12-01T09:00:00Z') };
  const env = testEnv({ ...mockQcConfig, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', ...PRICES, ...over });
  const tg = new MockTelegram();
  const now = () => clock.now;
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  return { env, tg, store, messenger, ledger, clock, now, u: new UpdateFactory(OWNER) };
}
type S = ReturnType<typeof setup>;
const texts = (s: S) => s.tg.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => String(c.params.text));
const lastButton = (s: S, label: string) => {
  for (const c of [...s.tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
};

// ---------------------------------------------------------------- цикл на 4 ролика

const SRC = [
  { url: 'https://www.rbc.ru/a', title: 'Совещания', content: 'Основатель компании Иван Петров заявил: «сотрудники должны работать семьдесят часов в неделю», и это обсуждают.', published_date: '2026-11-30' },
  { url: 'https://vc.ru/b', title: 'Отчёты', content: 'Сотрудники тратят часы на отчёты и почту.', published_date: '2026-11-30' },
];
const P = { audience: 'сотрудники', evidence: 'по данным источника', trigger: 'усталость', humorPotential: 4, productLink: 'ИИ экономит время', speaker: '', quote: '', quoteUrl: '', employeeAngle: '', agendaKind: '' };
const PROBLEMS = [
  ...['Совещания без решений', 'Отчёты никто не читает', 'Почта съедает утро', 'Задачи в последний момент'].map((t, i) => ({ ...P, title: t, description: `${t}: знакомая сотрудникам ситуация.`, sourceUrls: [SRC[i % 2]!.url], score: 90 - i, direction: 'pains' })),
  { ...P, title: 'Основатель призвал работать 70 часов', description: 'Высказывание предпринимателя о рабочей неделе.', sourceUrls: [SRC[0]!.url], score: 60, direction: 'agenda', agendaKind: 'founder_quote', speaker: 'Иван Петров', quote: 'сотрудники должны работать семьдесят часов в неделю', quoteUrl: SRC[0]!.url, employeeAngle: 'Часы не равны результату: договаривайтесь о целях, а не о переработках.' },
];

describe('CF-04: цикл на 4 экспертных сценария', () => {
  it('план: три практические темы + один инфоповод; без инфоповода — четыре практические', () => {
    const ed = emptyEditorial();
    const mk = (id: string, score: number, agenda = false) => ({ id, title: id, score, status: 'new', origin: 'research', direction: agenda ? 'agenda' : 'pains' }) as never;
    Object.assign(ed.problems, { a: mk('a', 90), b: mk('b', 80), c: mk('c', 70), d: mk('d', 60), e: mk('e', 50), n: mk('n', 10, true) });
    expect(planCycle(ed)).toEqual({ items: ['a', 'b', 'c', 'n'].map((problemId) => ({ problemId, angle: 'main' })), agenda: true });
    delete ed.problems.n;
    expect(planCycle(ed).items.map((x) => x.problemId)).toEqual(['a', 'b', 'c', 'd']);
    expect(planCycle(ed).agenda).toBe(false);
  });

  it('стоимость показывается до запуска; кнопка запускает исследование и ровно 4 сценария; пакет на утверждение', async () => {
    const s = setup({ VOICE_PRODUCTION_ENABLED: 'false' });
    const calls: string[] = [];
    let next = 0;
    const editorial = new EditorialController({
      env: s.env,
      store: s.store,
      messenger: s.messenger,
      ledger: s.ledger,
      ownerChatId: OWNER,
      now: s.now,
      search: async (o) => {
        calls.push(`search:${o.query}`);
        o.onUsage?.({ credits: 1, costRub: 0.8 });
        return SRC;
      },
      generate: async (o) => {
        calls.push(`gen:${o.task}`);
        if (o.task === 'research') return { text: JSON.stringify({ problems: PROBLEMS }), costRub: 0.3 };
        const n = (JSON.parse(o.input) as { problems: unknown[] }).problems.length;
        // разные сценарии для разных тем (проверка не пропускает повторы)
        const out = Array.from({ length: n }, () => EXPERT_PLAN_FIXTURES[next++ % EXPERT_PLAN_FIXTURES.length]);
        return { text: JSON.stringify({ scripts: out }), costRub: 0.5 };
      },
    });
    const app = new BotApp({ env: s.env, store: s.store, messenger: s.messenger, ledger: s.ledger, editorial, now: s.now });
    await editorial.propose('cycle', {});
    const offer = texts(s).at(-1)!;
    expect(offer).toMatch(/Цикл на 4 ролика.*≈ <b>\d+,\d{2} ₽<\/b>/s);
    expect(visibleLength(offer)).toBeLessThanOrEqual(250);
    expect(calls).toHaveLength(0); // ничего платного до подтверждения
    const go = lastButton(s, 'Запустить за');
    await app.handleUpdate(s.u.click(go.data, go.msgId));
    await editorial.runJobs();
    expect(calls.filter((c) => c === 'gen:research')).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('search:'))).toHaveLength(9); // короткое исследование, не недельное
    expect(calls.filter((c) => c === 'gen:scripts').length).toBeLessThanOrEqual(4); // 2 запроса по 2 сценария + не больше одного исправления на запрос
    const ed = s.store.snapshot().editorial!;
    const scripts = Object.values(ed.scripts);
    expect(scripts).toHaveLength(4);
    expect(scripts.every((x) => x.versions[0]!.expert)).toBe(true); // экспертный формат GENNADY 3.0
    expect(scripts.filter((x) => ed.problems[x.problemId]!.direction === 'agenda')).toHaveLength(1);
    const pkg = Object.values(ed.packages)[0]!;
    expect(pkg.scriptIds).toHaveLength(4);
    expect(texts(s).some((t) => /📰/.test(t))).toBe(true);
    // повторное нажатие не запускает второй цикл
    await app.handleUpdate(s.u.click(go.data, go.msgId));
    await editorial.runJobs();
    expect(calls.filter((c) => c === 'gen:research')).toHaveLength(1);
    // утверждение пакета → мультфильмы для производства
    const pa = lastButton(s, 'Утвердить все');
    await app.handleUpdate(s.u.click(pa.data, pa.msgId));
    expect(Object.values(s.store.snapshot().projects).filter((p) => p.status === 'script_approved')).toHaveLength(4);
  });
});

// ---------------------------------------------------------------- публикация и статистика

function fakePublisher(platform: 'youtube' | 'instagram', log: string[], opts: { fail?: 'definite' | 'uncertain' } = {}): PlatformPublisher {
  return {
    platform,
    async publish(i) {
      log.push(`${platform}:${i.title}`);
      if (opts.fail) throw new PublishError('отказ площадки', opts.fail);
      return { externalId: `${platform}-${log.length}`, url: `https://${platform}.example/${log.length}` };
    },
    async stats(): Promise<{ metrics: Record<string, number>; unavailable: string[] }> {
      return platform === 'youtube' ? { metrics: { views: 120, likes: 7 }, unavailable: ['YouTube Analytics: данных ещё нет (задержка до 72 ч)'] } : { metrics: { views: 80, reach: 60 }, unavailable: [] };
    },
  };
}

async function approvedVideos(s: S, n: number) {
  return s.store.tx(async (st) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const p = s.store.createProject(st, { title: `Ролик ${i + 1}`, episode: (await import('../src/bot/catalog.js')).loadEpisode('ai-more-work'), source: 'catalog' } as never);
      const file = path.join(s.env.CF_DATA_DIR, `v${i}.mp4`);
      writeFileSync(file, `video-${i}`);
      const sha = await sha256File(file);
      p.video = { ...passedReview(sha), file, sha256: sha, bytes: 7, version: 1, scriptHash: 'h', platform: 'youtube', renderMs: 1, frames: 1, durationSec: 50 };
      p.status = 'video_approved';
      p.approvedVideoSha256 = sha;
      p.packageId = 'pk1';
      ids.push(p.id);
    }
    return ids;
  });
}

describe('CF-04: публикация утверждённого пакета с интервалом 15 минут', () => {
  it('без флагов публикации — предложение честно говорит, что невозможно, и кнопки «Опубликовать» нет', async () => {
    const s = setup();
    await approvedVideos(s, 2);
    const desk = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: {}, now: s.now });
    await desk.propose();
    expect(texts(s).at(-1)).toMatch(/Публикация пока невозможна/);
    expect(() => lastButton(s, 'Опубликовать')).toThrow();
    expect(readiness(s.env, 'youtube', false).join(' ')).toMatch(/PUBLISHING_ENABLED/);
  });

  it('пакет: расписание через 15 мин, ссылка после каждой публикации, без дублей; статистика 24 ч / 72 ч / 7 дней', async () => {
    const s = setup(PUB_ON);
    const ids = await approvedVideos(s, 4);
    const log: string[] = [];
    const desk = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: { youtube: fakePublisher('youtube', log), instagram: fakePublisher('instagram', log) }, now: s.now });
    const app = new BotApp({ env: s.env, store: s.store, messenger: s.messenger, ledger: s.ledger, publish: desk, now: s.now });
    // последнее утверждение в пакете → предложение публикации
    await desk.onVideoApproved(ids[3]!);
    const offer = texts(s).at(-1)!;
    expect(offer).toMatch(/📤 4 ролика → YouTube, Instagram\.\nСейчас и каждые 15 мин/);
    expect(visibleLength(offer)).toBeLessThanOrEqual(250);
    const go = lastButton(s, 'Опубликовать');
    await app.handleUpdate(s.u.click(go.data, go.msgId));
    await app.handleUpdate(s.u.click(go.data, go.msgId)); // повторное нажатие — без второго расписания
    await desk.tick();
    const pubs = Object.values(s.store.snapshot().publications!);
    expect(pubs).toHaveLength(8);
    expect([...new Set(pubs.map((p) => p.scheduledAt))].map((t) => (Date.parse(t) - s.clock.now.getTime()) / 60_000)).toEqual([0, 15, 30, 45]);
    expect(log).toEqual(['youtube:Ролик 1', 'instagram:Ролик 1']);
    const links = texts(s).filter((t) => t.startsWith('📤 «'));
    expect(links).toHaveLength(2);
    expect(links[0]).toMatch(/YouTube:\nhttps:\/\/youtube\.example\/1/);
    for (const m of [15, 30, 45]) {
      s.clock.now = new Date(Date.parse('2026-12-01T09:00:00Z') + m * 60_000);
      await desk.tick();
    }
    expect(log).toHaveLength(8);
    // повторно опубликовать нельзя: ни новым предложением, ни повтором
    await desk.propose();
    expect(texts(s).at(-1)).toMatch(/Нечего публиковать/);
    await desk.tick();
    expect(log).toHaveLength(8);

    // статистика: через 24 ч — одно короткое сообщение, только реально полученные показатели
    s.clock.now = new Date(Date.parse('2026-12-02T10:00:00Z'));
    await desk.tick();
    const st24 = texts(s).at(-1)!;
    expect(st24).toMatch(/📊 Статистика 24 ч: 4 ролик\(ов\)\.\nПросмотры: YouTube 480 · Instagram 320/);
    expect(visibleLength(st24)).toBeLessThanOrEqual(250);
    const pub = Object.values(s.store.snapshot().publications!).find((p) => p.platform === 'youtube')!;
    expect(pub.stats!.h24).toMatchObject({ metrics: { views: 120, likes: 7 }, unavailable: [expect.stringMatching(/задержка/)] });
    expect(pub.stats!.h72).toBeUndefined();
    s.clock.now = new Date(Date.parse('2026-12-04T10:00:00Z'));
    await desk.tick();
    s.clock.now = new Date(Date.parse('2026-12-08T10:00:00Z'));
    await desk.tick();
    const done = Object.values(s.store.snapshot().publications!);
    expect(done.every((p) => p.stats?.h24 && p.stats.h72 && p.stats.d7)).toBe(true);
    const n = texts(s).filter((t) => t.startsWith('📊')).length;
    await desk.tick();
    expect(texts(s).filter((t) => t.startsWith('📊')).length).toBe(n); // повторно не собирается
  });

  it('отказ площадки — ручной повтор; неизвестный исход и перезапуск — без автоповтора', async () => {
    const s = setup(PUB_ON);
    await approvedVideos(s, 1);
    const log: string[] = [];
    const yt = fakePublisher('youtube', log, { fail: 'definite' });
    const desk = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: { youtube: yt, instagram: fakePublisher('instagram', log, { fail: 'uncertain' }) }, now: s.now });
    const app = new BotApp({ env: s.env, store: s.store, messenger: s.messenger, ledger: s.ledger, publish: desk, now: s.now });
    await desk.propose();
    const go = lastButton(s, 'Опубликовать');
    await app.handleUpdate(s.u.click(go.data, go.msgId));
    await desk.tick();
    const pubs = () => Object.values(s.store.snapshot().publications!);
    expect(pubs().map((p) => p.status).sort()).toEqual(['failed', 'uncertain']);
    expect(texts(s).some((t) => /статус неизвестен.*автоповтора нет/.test(t))).toBe(true);
    await desk.tick();
    expect(log).toHaveLength(2); // никаких автоповторов
    // ручной повтор отказа — успешно
    (yt as { publish: PlatformPublisher['publish'] }).publish = async () => ({ externalId: 'yt-ok', url: 'https://youtube.example/ok' });
    const failed = pubs().find((p) => p.status === 'failed')!;
    await app.handleUpdate(s.u.click(`pb|retry|${failed.id}`, 1));
    await desk.tick();
    expect(s.store.snapshot().publications![failed.id]!.status).toBe('published');
    // перезапуск во время загрузки → «неизвестно»
    await s.store.tx((st) => void (Object.values(st.publications!).find((p) => p.platform === 'instagram')!.status = 'publishing'));
    expect(await desk.recover()).toHaveLength(1);
    expect(pubs().find((p) => p.platform === 'instagram')!.status).toBe('uncertain');
  });

  it('файл изменился после утверждения — публикация отклоняется (sha256)', async () => {
    const s = setup(PUB_ON);
    const [id] = await approvedVideos(s, 1);
    const log: string[] = [];
    const desk = new PublishDesk({ env: s.env, store: s.store, messenger: s.messenger, ownerChatId: OWNER, publishers: { youtube: fakePublisher('youtube', log), instagram: fakePublisher('instagram', log) }, now: s.now });
    const app = new BotApp({ env: s.env, store: s.store, messenger: s.messenger, ledger: s.ledger, publish: desk, now: s.now });
    await desk.propose();
    const go = lastButton(s, 'Опубликовать');
    await app.handleUpdate(s.u.click(go.data, go.msgId));
    writeFileSync(s.store.snapshot().projects[id!]!.video!.file, 'подменённый файл');
    await desk.tick();
    expect(log).toHaveLength(0);
    expect(texts(s).filter((t) => /изменился после утверждения/.test(t))).toHaveLength(2);
  });

  it('расписание: ролик i в слоте start + i × 15 мин на обе площадки', () => {
    const sl = schedule([{ id: 'a' }, { id: 'b' }] as never, ['youtube', 'instagram'], 0, 15);
    expect(sl.map((x) => `${x.projectId}:${x.platform}:${Date.parse(x.at) / 60_000}`)).toEqual(['a:youtube:0', 'a:instagram:0', 'b:youtube:15', 'b:instagram:15']);
  });
});

// ---------------------------------------------------------------- адаптеры площадок (имитация API, без сети)

function fakeFetch(routes: [RegExp, (init: RequestInit) => Response | Promise<Response>][]) {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string> });
    const r = routes.find(([re]) => re.test(u));
    if (!r) return new Response('{"error":"not found"}', { status: 404 });
    return r[1](init);
  }) as typeof fetch;
  return { f, calls };
}
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('CF-04: адаптеры YouTube и Instagram (имитация API)', () => {
  it('YouTube: resumable upload, ссылка на Shorts; приватный статус без аудита — предупреждение', async () => {
    const s = setup();
    const file = path.join(s.env.CF_DATA_DIR, 'v.mp4');
    writeFileSync(file, 'mp4');
    const { f, calls } = fakeFetch([
      [/upload\/youtube\/v3\/videos\?uploadType=resumable/, () => new Response('', { status: 200, headers: { Location: 'https://upload.example/session1' } })],
      [/upload\.example\/session1/, () => json({ id: 'abc123', status: { privacyStatus: 'private', uploadStatus: 'uploaded' } })],
      [/youtube\/v3\/videos\?part=statistics/, () => json({ items: [{ statistics: { viewCount: '10', likeCount: '2', commentCount: '1' } }] })],
      [/youtubeanalytics/, () => json({ columnHeaders: [{ name: 'views' }, { name: 'averageViewDuration' }], rows: [] })],
    ]);
    const yt = new YouTubePublisher(s.env, async () => 'ya29.fake-access-token', f);
    const r = await yt.publish({ file, title: 'Заголовок', caption: 'Описание #Shorts', tags: ['#офис'] });
    expect(r).toMatchObject({ externalId: 'abc123', url: 'https://youtube.com/shorts/abc123', warning: expect.stringMatching(/аудита/) });
    expect(calls[0]!.headers['X-Upload-Content-Type']).toBe('video/mp4');
    expect(calls[1]!.method).toBe('PUT');
    const st = await yt.stats('abc123', '2026-12-01T09:00:00Z');
    expect(st.metrics).toEqual({ views: 10, likes: 2, comments: 1 });
    expect(st.unavailable.join(' ')).toMatch(/задержка/);
  });

  it('YouTube: отказ сессии — точно не опубликовано; обрыв при загрузке файла — неизвестно', async () => {
    const s = setup();
    const file = path.join(s.env.CF_DATA_DIR, 'v.mp4');
    writeFileSync(file, 'mp4');
    const deny = fakeFetch([[/uploadType=resumable/, () => json({ error: { message: 'quotaExceeded' } }, 403)]]);
    await expect(new YouTubePublisher(s.env, async () => 't', deny.f).publish({ file, title: 't', caption: 'c', tags: [] })).rejects.toMatchObject({ kind: 'definite' });
    const cut = fakeFetch([
      [/uploadType=resumable/, () => new Response('', { headers: { Location: 'https://upload.example/s2' } })],
      [/upload\.example\/s2/, () => Promise.reject(new Error('socket hang up'))],
    ]);
    await expect(new YouTubePublisher(s.env, async () => 't', cut.f).publish({ file, title: 't', caption: 'c', tags: [] })).rejects.toMatchObject({ kind: 'uncertain' });
  });

  it('Instagram: контейнер Reels → загрузка → обработка → публикация → ссылка; insights по одной при неподдерживаемой метрике', async () => {
    const s = setup(PUB_ON);
    const file = path.join(s.env.CF_DATA_DIR, 'v.mp4');
    writeFileSync(file, 'mp4');
    let polls = 0;
    const { f, calls } = fakeFetch([
      [/\/media_publish$/, () => json({ id: 'm1' })],
      [/\/media$/, () => json({ id: 'c1', uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/c1' })],
      [/rupload\.facebook\.com/, () => json({ success: true })],
      [/\/c1\?fields=status_code/, () => json({ status_code: ++polls < 2 ? 'IN_PROGRESS' : 'FINISHED' })],
      [/\/m1\?fields=permalink/, () => json({ permalink: 'https://www.instagram.com/reel/XYZ/' })],
      [/\/m1\/insights\?metric=views,/, () => json({ error: { message: 'metric not supported' } }, 400)],
      [/\/m1\/insights\?metric=(views|reach|likes)$/, () => json({ data: [{ name: 'views', values: [{ value: 55 }] }] })],
      [/\/m1\/insights/, () => json({ error: { message: 'unsupported' } }, 400)],
    ]);
    const ig = new InstagramPublisher(s.env, f, undefined, async () => {});
    const r = await ig.publish({ file, title: 'T', caption: 'Подпись', tags: [] });
    expect(r).toEqual({ externalId: 'm1', url: 'https://www.instagram.com/reel/XYZ/' });
    expect(calls.find((c) => /rupload/.test(c.url))!.headers.offset).toBe('0');
    expect(polls).toBe(2);
    const st = await ig.stats('m1');
    expect(Object.keys(st.metrics)).toEqual(['views']);
    expect(st.unavailable.some((u) => u.startsWith('saved:'))).toBe(true);
  });

  it('Instagram: отказ обработки — точно не опубликовано; без токена — отказ до запросов', async () => {
    const s = setup(PUB_ON);
    const file = path.join(s.env.CF_DATA_DIR, 'v.mp4');
    writeFileSync(file, 'mp4');
    const { f } = fakeFetch([
      [/\/media$/, () => json({ id: 'c1' })],
      [/rupload/, () => json({ success: true })],
      [/\/c1\?fields=status_code/, () => json({ status_code: 'ERROR', status: 'видео слишком длинное' })],
    ]);
    await expect(new InstagramPublisher(s.env, f, undefined, async () => {}).publish({ file, title: 'T', caption: 'c', tags: [] })).rejects.toMatchObject({ kind: 'definite', message: expect.stringMatching(/отклонил/) });
    await expect(new InstagramPublisher(testEnv({}), f).publish({ file, title: 'T', caption: 'c', tags: [] })).rejects.toMatchObject({ kind: 'definite' });
  });
});

describe('CF-04: образ А в производстве', () => {
  it('образ по умолчанию — А; раскадровки подгоняются, чтобы субтитры не закрывали большую голову', async () => {
    const { applyLook } = await import('../src/video/engine/lookFit.js');
    const { loadEpisode } = await import('../src/bot/catalog.js');
    const { checkEpisode } = await import('../src/video/engine/validate.js');
    const { compileExpert } = await import('../src/expert/script.js');
    const { planToScript } = await import('../src/expert/plan.js');
    expect(testEnv({}).GENNADY_LOOK).toBe('chibi');
    const eps = [loadEpisode('ai-more-work'), loadEpisode('tasks-200'), loadEpisode('urgent-2347'), ...EXPERT_PLAN_FIXTURES.map((p, i) => compileExpert(planToScript(p, `f${i}`)))];
    for (const ep of eps) {
      const r = applyLook(ep, 'chibi');
      expect(r.fallback, ep.id).toBeUndefined();
      expect(r.episode.look).toBe('chibi');
      expect(checkEpisode(r.episode).errors).toEqual(checkEpisode(ep).errors);
    }
    // эталон: в первой сцене голова не помещалась — масштаб подобран автоматически
    // после подъёма Геннадия в «сцену» (CF-06.2) голова помещается без подгонки; подгонка, если нужна, названа явно
    expect(applyLook(loadEpisode('ai-more-work'), 'chibi').adjusted.every((a) => /^\d\d-/.test(a))).toBe(true);
    // явно классический и уже заданный образ не меняются
    expect(applyLook(loadEpisode('ai-more-work'), 'classic').episode.look).toBeUndefined();
  });
});
