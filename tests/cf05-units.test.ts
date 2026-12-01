import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeCompetitors, classifyHook, factsDigest, guardHypotheses, MIN_GROUP } from '../src/autopilot/analyzer.js';
import { INSTAGRAM_FALLBACK_CTA, composeAllCaptions, platformCta, YOUTUBE_PROFILE_CTA } from '../src/autopilot/cta.js';
import { analyzeOwn, applyStable, durationBucket, syncStats } from '../src/autopilot/feedback.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { allocateSlots, type Candidate, categorize, selectTopics, slotDirective } from '../src/autopilot/strategy.js';
import { extractItems, normalizeVideo, TrendseeClient } from '../src/autopilot/trendsee.js';
import { type KbFile, type KbTopic, type VideoRecord, emptyStrategy, type Category } from '../src/autopilot/types.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { type Publication } from '../src/publish/queue.js';
import { testEnv, tmpDir } from './helpers.js';

const now = '2026-12-01T09:00:00Z';

// ---------------------------------------------------------------- Trendsee

describe('CF-05: Trendsee — источник данных', () => {
  const vid = (i: number, o: Record<string, unknown> = {}) => ({ id: `v${i}`, username: `blog${i % 4}`, view_count: 1000 * (i + 1), like_count: 50 * i, comment_count: 5 * i, duration: 20 + i * 4, caption: i % 2 ? 'Почему ИИ врёт в отчётах?' : '3 ошибки с ИИ на работе', taken_at: `2026-11-${10 + i}`, ...o });

  it('терпимый разбор разных названий полей; запись без автора или просмотров отбрасывается', () => {
    expect(normalizeVideo({ shortcode: 'x', owner: { username: 'a' }, plays: '1 200', like_count: 3, duration_ms: 31000, caption: 'Текст #офис #ии' })).toMatchObject({ id: 'x', author: 'a', views: 1200, likes: 3, durationSec: 31, hashtags: ['#офис', '#ии'] });
    expect(normalizeVideo({ username: 'a' })).toBeUndefined();
    expect(normalizeVideo({ views: 10 })).toBeUndefined();
    expect(extractItems({ data: [1, 2] })).toEqual([1, 2]);
    expect(extractItems({ foo: 1 })).toEqual([]);
  });

  it('без настроек Trendsee недоступен — явная причина, а не ошибка; цена API неизвестна → запрос не выполняется', async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      return new Response('{}');
    }) as typeof fetch;
    const none = await new TrendseeClient(testEnv({}), f).fetchVideos();
    expect(none.status).toMatchObject({ state: 'unavailable', source: 'none' });
    const noPrice = await new TrendseeClient(testEnv({ TRENDSEE_API_URL: 'https://api.trendsee.example', TRENDSEE_API_KEY: 'ts-key-fake-for-tests' }), f).fetchVideos();
    expect(noPrice.status.state).toBe('unavailable');
    expect(noPrice.status.reason).toMatch(/цена запроса Trendsee неизвестна/);
    expect(calls).toBe(0);
    expect(new TrendseeClient(testEnv({ TRENDSEE_API_URL: 'https://x', TRENDSEE_API_KEY: 'k' })).forecastRub()).toMatchObject({ mode: 'api', note: expect.stringMatching(/не выполняется/) });
  });

  it('API: платный запрос с известной ценой, ключ в заголовке, ошибки → «degraded» без исключения', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const ok = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ items: [vid(1), vid(2), { bad: true }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const env = testEnv({ TRENDSEE_API_URL: 'https://api.trendsee.example/', TRENDSEE_API_KEY: 'ts-key-fake-for-tests', TRENDSEE_PRICE_RUB_PER_REQUEST: '0.5', TRENDSEE_COMPETITORS: 'a,b' });
    let spent = 0;
    const r = await new TrendseeClient(env, ok).fetchVideos({ remainingRub: () => 5, spend: async (v) => void (spent += v) });
    expect(r.videos).toHaveLength(2);
    expect(r.status).toMatchObject({ state: 'ok', source: 'api', costRub: 0.5, requests: 1 });
    expect(spent).toBe(0.5);
    expect(seen[0]!.url).toContain('https://api.trendsee.example/videos?competitors=a%2Cb');
    expect(seen[0]!.headers.Authorization).toBe('Bearer ts-key-fake-for-tests');
    // не хватает бюджета — запрос не уходит
    const noBudget = await new TrendseeClient(env, ok).fetchVideos({ remainingRub: () => 0.1, spend: async () => {} });
    expect(noBudget.status.reason).toMatch(/не хватает согласованной суммы/);
    expect(seen).toHaveLength(1);
    // отказ сервиса
    const bad = await new TrendseeClient(env, (async () => new Response('x', { status: 500 })) as typeof fetch).fetchVideos();
    expect(bad.status).toMatchObject({ state: 'degraded', reason: 'Trendsee ответил HTTP 500' });
    const down = await new TrendseeClient(env, (async () => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch).fetchVideos();
    expect(down.status.state).toBe('degraded');
  });

  it('выгрузка Trendsee на Volume — бесплатный источник', async () => {
    const file = path.join(tmpDir(), 'trendsee.json');
    writeFileSync(file, JSON.stringify({ videos: [vid(1), vid(2), vid(3)] }));
    const c = new TrendseeClient(testEnv({ TRENDSEE_IMPORT_FILE: file }));
    expect(c.forecastRub()).toMatchObject({ rub: 0, mode: 'import' });
    const r = await c.fetchVideos();
    expect(r.status).toMatchObject({ state: 'ok', source: 'import', n: 3, costRub: 0 });
    writeFileSync(file, '{"videos":[{"x":1}]}');
    expect((await c.fetchVideos()).status.state).toBe('empty');
  });
});

// ---------------------------------------------------------------- анализ конкурентов

describe('CF-05: анализ конкурентов — только факты', () => {
  it('тип хука по первой фразе', () => {
    expect(classifyHook('Почему ИИ врёт? Разберём.')).toBe('question');
    expect(classifyHook('Не делай так с ИИ.')).toBe('negation');
    expect(classifyHook('3 ошибки в отчётах')).toBe('number');
    expect(classifyHook('Все хвалят ИИ, но он ошибается')).toBe('contrast');
    expect(classifyHook('Вчера мой коллега сдал отчёт за минуту')).toBe('story');
    expect(classifyHook('Ты тратишь на отчёты час')).toBe('address');
    expect(classifyHook('ИИ экономит время')).toBe('claim');
    expect(classifyHook('')).toBe('other');
  });

  const videos = Array.from({ length: 12 }, (_, i) => ({
    id: `v${i}`,
    platform: 'instagram',
    author: `a${i % 3}`,
    views: 1000 * (i + 1),
    likes: 40 * (i + 1),
    comments: 4 * (i + 1),
    durationSec: i < 6 ? 28 : 45,
    caption: i % 2 ? 'Почему ИИ врёт? #ии #работа' : '3 шага к отчёту #ии #работа',
    hashtags: ['#ии', '#работа'],
    publishedAt: `2026-11-${10 + i}`,
  }));

  it('факты считаются кодом по данным источника; группы меньше порога не получают медиан', () => {
    const f = analyzeCompetitors(videos);
    expect(f).toMatchObject({ n: 12, authors: 3, period: { from: '2026-11-10', to: '2026-11-21' }, views: { median: 6500, max: 12000 } });
    expect(f.engagementRate!.median).toBeCloseTo(0.044, 3);
    expect(f.duration.median).toBe(36.5);
    expect(f.hooks.find((h) => h.type === 'question')).toMatchObject({ n: 6, medianViews: 7000 });
    expect(f.topTerms.map((t) => t.term)).toContain('#ии');
    expect(f.topVideos[0]).toMatchObject({ views: 12000 });
    const small = analyzeCompetitors(videos.slice(0, 4));
    expect(small.hooks.every((h) => h.medianViews === null || h.n >= MIN_GROUP)).toBe(true);
    expect(small.limitations.join()).toMatch(/выборка мала/);
    expect(analyzeCompetitors([]).limitations[0]).toMatch(/нет данных/);
    const lines = factsDigest(f);
    expect(lines[0]).toMatch(/Выборка Trendsee: 12 роликов/);
    expect(lines.some((l) => /Хук «question»/.test(l))).toBe(true);
  });

  it('текст конкурентов не сохраняется: в фактах только типы и числа', () => {
    expect(JSON.stringify(analyzeCompetitors(videos))).not.toContain('Почему ИИ врёт?');
  });

  it('гипотеза с выдуманным числом отбрасывается; малые числа и числа из фактов допускаются', () => {
    const facts = 'Просмотры: медиана 6500, максимум 12000. Хук question: 6 роликов.';
    const r = guardHypotheses(
      [{ text: 'Хук-вопрос получает на 40% больше просмотров' }, { text: 'Три шага и вопрос в начале — подходящая структура' }, { text: 'Медиана 6500 — ориентир для первых роликов' }, { text: 'Конкуренты набирают 250000 просмотров' }],
      facts,
    );
    expect(r.kept.map((h) => h.text)).toEqual(['Три шага и вопрос в начале — подходящая структура', 'Медиана 6500 — ориентир для первых роликов']);
    expect(r.dropped).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- стратегия

const topic = (id: string, category: Category, potential: number, extra: Partial<KbTopic> = {}): Candidate => ({
  topic: { id, title: id, category, direction: category === 'newsbreak' ? 'agenda' : 'pains', audience: 'сотрудники', hook: '', hookType: 'claim', format: '', arguments: [], potential, facts: [], hypotheses: [], sources: [], productLink: '', trendSignals: [], status: 'candidate', strategyVersion: 1, createdAt: now, updatedAt: now, ...extra },
  problemScore: potential,
});

describe('CF-05: редакционная стратегия', () => {
  it('категоризация по правилам; инфоповод — всегда newsbreak', () => {
    expect(categorize({ title: 'Как написать отчёт за 5 минут с помощью промпта' })).toBe('practical');
    expect(categorize({ title: 'Сотрудники слепо доверяют ответам ChatGPT, ошибки в отчётах' })).toBe('ai_mistakes');
    expect(categorize({ title: 'Нет повышения зарплаты при росте нагрузки' })).toBe('career');
    expect(categorize({ title: 'Бессмысленные совещания' })).toBe('office');
    expect(categorize({ title: 'Что угодно', direction: 'agenda' })).toBe('newsbreak');
  });

  it('выбор четырёх лучших с разнообразием: не больше двух из категории, инфоповод включается', () => {
    const s = emptyStrategy(now);
    const cands = [topic('a1', 'practical', 95), topic('a2', 'practical', 94), topic('a3', 'practical', 93), topic('b1', 'office', 70), topic('c1', 'career', 65), topic('n1', 'newsbreak', 60), topic('d1', 'ai_mistakes', 55)];
    const sel = selectTopics(cands, 4, s);
    expect(sel.chosen).toHaveLength(4);
    const cats = sel.chosen.map((c) => c.topic.category);
    expect(cats.filter((c) => c === 'practical').length).toBeLessThanOrEqual(2);
    expect(new Set(cats).size).toBeGreaterThanOrEqual(3);
    expect(cats).toContain('newsbreak');
    expect(sel.reserve.length).toBe(3);
  });

  it('недостаток тем: выбирается сколько есть, с пометкой; одна категория — пометка об ограниченном разнообразии', () => {
    const s = emptyStrategy(now);
    expect(selectTopics([topic('x', 'office', 80), topic('y', 'office', 70)], 4, s)).toMatchObject({ notes: [expect.stringMatching(/выбрано 2 из 4/)] });
    expect(selectTopics([], 4, s).chosen).toHaveLength(0);
    const mono = selectTopics(Array.from({ length: 6 }, (_, i) => topic(`m${i}`, 'office', 80 - i)), 4, s);
    expect(mono.chosen).toHaveLength(2); // не больше двух из одной категории
  });

  it('слоты 70/20/10: за несколько циклов доли выдерживаются точно, за цикл — сумма равна числу роликов', () => {
    let s = emptyStrategy(now);
    const total = { proven: 0, variant: 0, experiment: 0 };
    for (let i = 0; i < 5; i++) {
      const { slots, debt } = allocateSlots(s, 4);
      expect(slots).toHaveLength(4);
      for (const k of slots) total[k]++;
      s = { ...s, allocDebt: debt };
    }
    expect(total).toEqual({ proven: 14, variant: 4, experiment: 2 }); // 20 роликов = 70/20/10
    expect(allocateSlots(emptyStrategy(now), 1).slots).toHaveLength(1);
  });

  it('указание сценаристу по слоту различается; эксперимент требует необычной подачи', () => {
    const s = emptyStrategy(now);
    const t = topic('x', 'practical', 80).topic;
    const d = (['proven', 'variant', 'experiment'] as const).map((k) => slotDirective(k, s, t));
    expect(new Set(d).size).toBe(3);
    expect(d[0]).toMatch(/Проверенный формат/);
    expect(d[1]).toMatch(/измени ОДИН элемент/);
    expect(d[2]).toMatch(/Эксперимент/);
  });
});

// ---------------------------------------------------------------- CTA и описания

describe('CF-05: отдельные CTA и описания для площадок', () => {
  it('YouTube — ссылка в профиле; Instagram — «КАК» только когда разрешено, иначе нейтральный призыв', () => {
    expect(platformCta(testEnv({}), 'youtube')).toEqual({ text: YOUTUBE_PROFILE_CTA, kind: 'profile-link' });
    expect(platformCta(testEnv({}), 'instagram')).toEqual({ text: INSTAGRAM_FALLBACK_CTA, kind: 'save' });
    // Instagram юридически недоступен для воронки — даже при подтверждённом ChatPlace «КАК» не добавляется
    expect(platformCta(testEnv({ CHATPLACE_CONFIRMED_PLATFORMS: 'instagram', DESCRIPTION_CTA_MATERIAL_CONFIRMED: 'true' }), 'instagram').kind).toBe('save');
  });

  it('описания обеих площадок собраны из сценария: разные, с хештегами и своим CTA, без цен и «бесплатно»', () => {
    const d = EXPERT_PLAN_FIXTURES[0]!.descriptions;
    const set = { youtube: { ...d.youtube }, instagram: { ...d.instagram } };
    const c = composeAllCaptions(testEnv({}), set);
    expect(c.errors).toEqual([]);
    expect(c.captions.youtube.caption).toContain(YOUTUBE_PROFILE_CTA);
    expect(c.captions.instagram.caption).toContain(INSTAGRAM_FALLBACK_CTA);
    expect(c.captions.instagram.caption.startsWith(set.instagram.title)).toBe(true);
    expect(c.captions.youtube.caption).not.toBe(c.captions.instagram.caption);
    expect(c.captions.youtube.tags.length).toBeGreaterThanOrEqual(3);
    for (const p of ['youtube', 'instagram'] as const) expect(c.captions[p].caption).not.toMatch(/₽|бесплатн|1\s?993/i);
  });
});

// ---------------------------------------------------------------- база знаний

describe('CF-05: постоянная база знаний', () => {
  it('сохраняется на Volume, переживает перезапуск, запись атомарная; повреждённый файл не затирается молча', async () => {
    const dir = tmpDir();
    const kb = new KnowledgeBase(dir, () => new Date(now));
    expect(kb.read().strategy.version).toBe(1);
    const id = await kb.update((k) => {
      const tid = kb.nextId(k, 'kt');
      k.topics[tid] = topic('t', 'office', 50).topic;
      return tid;
    });
    expect(existsSync(kb.file)).toBe(true);
    expect(existsSync(`${kb.file}.tmp`)).toBe(false);
    const again = new KnowledgeBase(dir);
    expect(again.read().topics[id]).toBeDefined();
    writeFileSync(kb.file, '{не json');
    const broken = new KnowledgeBase(dir);
    expect(Object.keys(broken.read().topics)).toHaveLength(0);
    expect(existsSync(`${kb.file}.tmp`)).toBe(false);
  });

  it('параллельные обновления не теряются', async () => {
    const kb = new KnowledgeBase(tmpDir());
    await Promise.all(Array.from({ length: 8 }, () => kb.update((k) => void kb.nextId(k, 'x'))));
    expect(kb.read().seq).toBe(8);
  });
});

// ---------------------------------------------------------------- анализ собственных публикаций

function ownKb(n: number, fn: (i: number) => { traits: Partial<VideoRecord['traits']>; views: Record<string, number> }): KbFile {
  const kb: KbFile = { schema: 1, seq: 0, topics: {}, snapshots: {}, strategy: emptyStrategy(now), strategyHistory: [], videos: {}, recommendations: [] };
  for (let i = 0; i < n; i++) {
    const x = fn(i);
    kb.videos[`p${i}`] = {
      projectId: `p${i}`,
      traits: { topic: `t${i}`, category: 'office', hookType: 'claim', hook: '', durationSec: 50, visualFormat: 'presenter', cta: 'profile-link/save', strategyVersion: 1, slot: 'proven', look: 'chibi', ...x.traits },
      stats: { youtube: { h24: { views: x.views.h24! }, h72: { views: x.views.h72! } } },
    };
  }
  return kb;
}

describe('CF-05: анализатор собственных публикаций', () => {
  it('пока статистики нет или её мало — выводов нет, стратегия остаётся первоначальной', () => {
    expect(analyzeOwn(ownKb(0, () => ({ traits: {}, views: {} })), 5)).toMatchObject({ enough: false, recommendations: [] });
    const one = analyzeOwn(ownKb(1, () => ({ traits: {}, views: { h24: 5000, h72: 9000 } })), 5);
    expect(one.recommendations).toEqual([]);
    expect(one.notes[0]).toMatch(/нужно не меньше 10/);
    const few = ownKb(8, (i) => ({ traits: { hookType: i < 4 ? 'question' : 'claim' }, views: { h24: i < 4 ? 9000 : 1000, h72: i < 4 ? 20000 : 2000 } }));
    expect(analyzeOwn(few, 5).enough).toBe(false);
    expect(applyStable(few.strategy, [], now).change).toBeUndefined();
  });

  it('достаточная выборка: устойчивый вывод (n ≥ 2×порог, согласие 24 ч и 72 ч) меняет стратегию с историей; предварительный — только рекомендация', () => {
    const kb = ownKb(24, (i) => ({
      traits: { hookType: i < 12 ? 'question' : 'claim', category: i % 2 ? 'practical' : 'office' },
      views: { h24: i < 12 ? 9000 + i * 50 : 3000 + i * 20, h72: i < 12 ? 20000 : 7000 },
    }));
    const a = analyzeOwn(kb, 5);
    expect(a.enough).toBe(true);
    const hook = a.recommendations.find((r) => r.dimension === 'hookType' && r.value === 'question')!;
    expect(hook).toMatchObject({ action: 'increase', strength: 'stable', n: 12 });
    expect(hook.text).toMatch(/связь, а не доказанная причина/);
    // категории распределены поровну → различий нет
    expect(a.recommendations.some((r) => r.dimension === 'category')).toBe(false);
    const applied = applyStable(kb.strategy, a.recommendations, now);
    expect(applied.strategy.version).toBe(2);
    expect(applied.strategy.provenHookTypes[0]).toBe('question');
    expect(applied.change).toMatchObject({ from: 1, to: 2, auto: true, reason: expect.stringMatching(/устойчивые/) });
    expect(applied.change!.evidence[0]).toMatch(/12 роликам/);
    // предварительный (мало роликов в группе) — стратегию не меняет
    const small = ownKb(12, (i) => ({ traits: { hookType: i < 6 ? 'question' : 'claim' }, views: { h24: i < 6 ? 9000 : 3000, h72: i < 6 ? 20000 : 7000 } }));
    const sa = analyzeOwn(small, 5);
    expect(sa.recommendations.every((r) => r.strength === 'preliminary')).toBe(true);
    expect(applyStable(small.strategy, sa.recommendations, now).change).toBeUndefined();
  });

  it('вторичные показатели (вовлечённость, удержание, подписки) — только из реально полученных данных и при достаточной выборке', () => {
    const kb = ownKb(24, (i) => ({ traits: { hookType: i < 12 ? 'question' : 'claim' }, views: { h24: i < 12 ? 9000 : 3000, h72: i < 12 ? 20000 : 7000 } }));
    for (const v of Object.values(kb.videos)) {
      const q = v.traits.hookType === 'question';
      v.stats.youtube!.h72 = { views: v.stats.youtube!.h72!.views!, likes: q ? 2000 : 350, comments: q ? 200 : 35, averageViewPercentage: q ? 64 : 48 };
    }
    const a = analyzeOwn(kb, 5);
    const r = a.recommendations.find((x) => x.dimension === 'hookType' && x.value === 'question')!;
    expect(r.text).toMatch(/вовлечённость 11% против 5.5%/);
    expect(r.text).toMatch(/удержание \(YouTube\) 64% против 48%/);
    expect(r.text).not.toMatch(/подписки/); // API подписок не вернул — не выдумываем
    expect(a.notes.join()).toMatch(/данных о конверсиях нет/);
  });

  it('метрики публикаций сопоставляются с роликами только по фактически полученным точкам', () => {
    const kb = ownKb(2, () => ({ traits: {}, views: { h24: 1, h72: 1 } }));
    kb.videos.p0!.stats = {};
    const pub: Publication = { id: 'pub1', key: 'youtube:x', planId: 'pp1', projectId: 'p0', platform: 'youtube', videoSha256: 'x', title: 't', scheduledAt: now, status: 'published', attempts: 1, publishedAt: now, stats: { h24: { at: now, metrics: { views: 120 }, unavailable: ['retention: нет'] }, h72: { at: now, metrics: {}, unavailable: ['всё недоступно'] } } };
    expect(syncStats(kb, [pub])).toBeGreaterThan(0);
    expect(kb.videos.p0!.stats.youtube).toEqual({ h24: { views: 120 } }); // пустая точка не записывается
    expect(syncStats(kb, [pub])).toBe(0);
    expect(durationBucket(30)).toBe('до 35 с');
    expect(durationBucket(58)).toBe('50–60 с');
  });
});

// ---------------------------------------------------------------- CF-04.1: нулевой результат поиска

describe('CF-04.1: исследование не остаётся с нулём из-за отсутствия published_date', () => {
  const PR = { audience: 'сотрудники', evidence: 'по данным источника', trigger: 'усталость', humorPotential: 3, productLink: 'ИИ экономит время', score: 70, direction: 'pains', agendaKind: '', speaker: '', quote: '', quoteUrl: '', employeeAngle: '' };
  const run = async (results: (o: { topic?: string }) => unknown[], urlsOf = (u: string[]) => u) => {
    const asked: { topic?: string; timeRange?: string }[] = [];
    const r = await (await import('../src/editorial/research.js')).runResearch(
      {
        env: testEnv({ EDITORIAL_AGENDA_SHARE: '0.25' }),
        search: async (o) => {
          asked.push({ topic: o.topic, timeRange: o.timeRange });
          return results(o) as never;
        },
        generate: async (g) => {
          const urls = urlsOf((JSON.parse(g.input) as { results: { url: string }[] }).results.map((x) => x.url));
          return { text: JSON.stringify({ problems: urls.slice(0, 1).map((u) => ({ ...PR, title: 'Тема из обычного поиска', description: 'Описание темы сотрудников', sourceUrls: [u] })) }), costRub: 0 };
        },
        queries: ['обычный запрос', 'заявление основателя компании о сотрудниках и удалённой работе'],
      },
      [],
      '2026-12-01',
    );
    return { r, asked };
  };

  it('ответы обычного поиска без даты принимаются по фильтру «за неделю»; источник помечен', async () => {
    const { r, asked } = await run((o) => (o.topic === 'news' ? [] : [{ title: 'Статья', url: 'https://vc.ru/a', content: 'Текст статьи о совещаниях' }]));
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]!.sources[0]).toMatchObject({ url: 'https://vc.ru/a', dateBasis: 'search-filter', date: '2026-12-01' });
    expect(r.errors.join()).toMatch(/без даты принято по фильтру поиска «за неделю»: 1/);
    expect(asked.every((a) => a.timeRange === 'week')).toBe(true);
    expect(asked.some((a) => a.topic === 'news')).toBe(true); // «Повестка» ищется по новостям — там дата приходит
  });

  it('инфоповод без даты отбрасывается; со свежей датой — принимается как опубликованный', async () => {
    const undated = await run((o) => (o.topic === 'news' ? [{ title: 'Новость', url: 'https://rbc.ru/n', content: 'Текст' }] : []));
    expect(undated.r.problems).toHaveLength(0);
    expect(undated.r.errors.join()).toMatch(/получено 1 материалов, все отброшены как устаревшие или без даты/);
    const dated = await run((o) => (o.topic === 'news' ? [{ title: 'Новость', url: 'https://rbc.ru/n', content: 'Текст', published_date: '2026-11-30' }] : []));
    expect(dated.r.problems[0]!.sources[0]).toMatchObject({ dateBasis: 'published', date: '2026-11-30' });
  });

  it('ноль результатов объясняется причиной, а не молчанием', async () => {
    const empty = await run(() => []);
    expect(empty.r.errors.join()).toMatch(/поиск не дал свежих материалов: поиск не вернул ни одного материала/);
    const old = await run(() => [{ title: 'Старое', url: 'https://x.ru/old', content: 'c', published_date: '2025-01-01' }]);
    expect(old.r.errors.join()).toMatch(/получено 1 материалов, все отброшены/);
  });
});
