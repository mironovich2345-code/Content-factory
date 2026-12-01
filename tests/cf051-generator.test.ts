import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type KbFile, emptyStrategy, PILLARS } from '../src/autopilot/types.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { checkHonesty, inventedClaims } from '../src/generator/facts.js';
import { BUILTIN_CARDS, cardFromMaterial, loadAiCareer, loadKnowledge, selectCards } from '../src/generator/knowledge.js';
import { ANGLES, PILLAR_ANGLES, PILLAR_SHARE, pillarQuotas } from '../src/generator/matrix.js';
import { cachedUrls, newsDue, newsQueries, NEWS_KEEP_DAYS, storeNews } from '../src/generator/news.js';
import { planText, scriptQuality } from '../src/generator/quality.js';
import { refillCostEstimate, refillInput } from '../src/generator/refill.js';
import { addTopics, isUnused, markUsed, needsRefill, nextAngle, planAngle, releaseAngle, reserveStats, reusable, seedReserve, unusedCount, validateTopic } from '../src/generator/reserve.js';
import { SEED_TOPICS } from '../src/generator/seed.js';
import { nearest, signature, similarity, SCRIPT_REPEAT, TOPIC_REPEAT } from '../src/generator/semantic.js';
import { testEnv, tmpDir } from './helpers.js';

const NOW = '2026-12-01T09:00:00Z';
const emptyKb = (): KbFile => ({ schema: 1, seq: 0, topics: {}, snapshots: {}, strategy: emptyStrategy(NOW), strategyHistory: [], videos: {}, recommendations: [] });
const nextId = (kb: KbFile) => `kt${++kb.seq}`;
const seeded = () => {
  const kb = emptyKb();
  seedReserve(kb, NOW, nextId);
  return kb;
};

// ---------------------------------------------------------------- матрица

describe('CF-05.1: редакционная матрица', () => {
  it('пять столпов, доли в сумме дают 1, у каждого есть углы раскрытия', () => {
    expect(PILLARS).toHaveLength(5);
    expect(Object.values(PILLAR_SHARE).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    for (const p of PILLARS) {
      expect(PILLAR_ANGLES[p].length).toBeGreaterThanOrEqual(2);
      for (const a of PILLAR_ANGLES[p]) expect(ANGLES[a].brief.length).toBeGreaterThan(10);
    }
  });

  it('квоты: ровно n, каждый столп представлен, большая доля у практики ИИ', () => {
    for (const n of [5, 12, 30, 120]) {
      const q = pillarQuotas(n);
      expect(Object.values(q).reduce((a, b) => a + b, 0)).toBe(n);
      for (const p of PILLARS) expect(q[p]).toBeGreaterThanOrEqual(1);
    }
    const q = pillarQuotas(100);
    const max = Math.max(...Object.values(q));
    expect(q.practical_ai).toBe(max);
  });
});

// ---------------------------------------------------------------- знания AI Career

describe('CF-05.1: экспертные знания AI Career', () => {
  const article = { id: 'a1', title: 'Как проверять ответы ИИ', status: 'published', tags: ['проверка'], summary: 'Проверка ответа ИИ перед отправкой.', sections: [{ heading: 'Типичные ошибки', list: ['Верить ответу без проверки'] }, { heading: 'Шаги', list: ['Сверить цифры с источником'] }] };
  const scenario = { id: 's1', title: 'Отчёт руководителю', problem: 'Нужен отчёт за час', steps: ['Собрать данные', 'Попросить черновик'], risks: ['Выдуманные цифры'], tags: [] };

  it('карточка собирается из статьи и сценария; черновики и неизвестные форматы пропускаются', () => {
    const a = cardFromMaterial(article)!;
    expect(a).toMatchObject({ id: 'a1', kind: 'article', source: 'ai-career' });
    expect(a.pitfalls.join()).toMatch(/Верить ответу без проверки/);
    expect(a.practice.join()).toMatch(/Сверить цифры/);
    expect(cardFromMaterial(scenario)).toMatchObject({ kind: 'scenario', problem: 'Нужен отчёт за час' });
    expect(cardFromMaterial({ ...article, status: 'draft' })).toBeUndefined();
    expect(cardFromMaterial({ foo: 1 })).toBeUndefined();
    expect(cardFromMaterial(null)).toBeUndefined();
  });

  it('загрузчик читает каталог рекурсивно, битые файлы пропускает и перечисляет; названия продукта в карточках нет', () => {
    const dir = tmpDir();
    mkdirSync(path.join(dir, 'articles'), { recursive: true });
    writeFileSync(path.join(dir, 'articles', 'a1.json'), JSON.stringify(article));
    writeFileSync(path.join(dir, 's1.json'), JSON.stringify(scenario));
    writeFileSync(path.join(dir, 'broken.json'), '{ не json');
    const r = loadAiCareer(dir);
    expect(r.cards.map((c) => c.id).sort()).toEqual(['a1', 's1']);
    expect(r.skipped.join()).toMatch(/broken\.json/);
    const k = loadKnowledge(dir);
    expect(k.fromAiCareer).toBe(2);
    expect(k.cards.length).toBe(2 + BUILTIN_CARDS.length);
  });

  it('без каталога работают встроенные карточки; подбор по столпу и ключевым словам', () => {
    const k = loadKnowledge(undefined);
    expect(k.fromAiCareer).toBe(0);
    expect(k.cards.length).toBe(BUILTIN_CARDS.length);
    expect(BUILTIN_CARDS.length).toBeGreaterThanOrEqual(10);
    expect(selectCards(k.cards, { pillar: 'practical_ai', n: 3 }).length).toBeGreaterThan(0);
    expect(loadKnowledge('/нет/такого/каталога').cards.length).toBeGreaterThanOrEqual(BUILTIN_CARDS.length);
  });
});

// ---------------------------------------------------------------- честность

describe('CF-05.1: нельзя выдумывать исследования, статистику, новости и цитаты', () => {
  it('ловит выдуманные утверждения и не путает слова («вопрос» ≠ «опрос»)', () => {
    expect(checkHonesty('Исследования показывают, что ИИ экономит время')).not.toHaveLength(0);
    expect(checkHonesty('По данным опроса, 70% сотрудников устали')).not.toHaveLength(0);
    expect(checkHonesty('Эксперты считают, что это лучший способ')).not.toHaveLength(0);
    expect(checkHonesty('Недавно запустили новую функцию, и все в восторге')).not.toHaveLength(0);
    expect(inventedClaims('Это вопрос времени').length).toBe(0);
  });

  it('гипотетическая ситуация и практический совет допустимы; цитата допустима только при подтверждённом источнике', () => {
    expect(checkHonesty('Представьте: коллега просит отчёт за час. Что делать? Проверьте цифры и спросите источник.')).toEqual([]);
    const q = '«Работайте больше всех и всегда» — заявил основатель';
    expect(checkHonesty(q)).not.toHaveLength(0);
    expect(checkHonesty(q, { allowSourced: true })).toEqual([]);
  });
});

// ---------------------------------------------------------------- смысловые повторы

describe('CF-05.1: смысловые повторы (не только заголовки)', () => {
  it('перефраз той же проблемы с другими словами опознаётся как повтор, разные проблемы — нет', () => {
    const a = 'Коллега вставляет в нейросеть клиентскую базу, чтобы быстрее составить письмо. Нельзя отправлять персональные данные клиентов в публичный ИИ.';
    const b = 'Сотрудник загружает список клиентов в чат-бот ради быстрого письма. Персональные данные клиентов в публичную нейросеть отправлять нельзя.';
    const c = 'Совещание на два часа без повестки. Заранее пишите цель встречи и ожидаемое решение.';
    expect(similarity(signature(a), signature(b))).toBeGreaterThan(TOPIC_REPEAT);
    expect(similarity(signature(a), signature(c))).toBeLessThan(TOPIC_REPEAT);
    expect(nearest(b, [{ id: 'x', text: a }, { id: 'y', text: c }], TOPIC_REPEAT)?.id).toBe('x');
    expect(nearest(c, [{ id: 'x', text: a }], TOPIC_REPEAT)).toBeUndefined();
  });

  it('четыре разных готовых сценария различимы по смыслу', () => {
    const sig = EXPERT_PLAN_FIXTURES.map((p) => signature(planText(p)));
    for (let i = 0; i < sig.length; i++) for (let j = i + 1; j < sig.length; j++) expect(similarity(sig[i]!, sig[j]!)).toBeLessThan(SCRIPT_REPEAT);
  });

  it('новая тема, повторяющая существующую по смыслу, отклоняется с причиной и не попадает в резерв', () => {
    const kb = seeded();
    const first = SEED_TOPICS[0]!;
    const dup = { pillar: first.pillar, title: `Снова: ${first.title}`, situation: first.situation, takeaway: first.takeaway };
    expect(validateTopic(kb, dup)).toMatch(/повтор по смыслу/);
    const res = addTopics(kb, [dup], NOW, nextId);
    expect(res.added).toHaveLength(0);
    expect(res.rejected[0]!.reason).toMatch(/повтор по смыслу/);
  });
});

// ---------------------------------------------------------------- резерв

describe('CF-05.1: резерв из 50 тем и его история', () => {
  it('первоначальный резерв — ровно 50 тем по всем столпам, все неиспользованы, у каждой ≥ 2 углов; повторное заполнение ничего не добавляет', () => {
    const kb = seeded();
    expect(SEED_TOPICS).toHaveLength(50);
    const st = reserveStats(kb);
    expect(st).toMatchObject({ total: 50, unused: 50, planned: 0, used: 0, rejected: 0 });
    for (const p of PILLARS) expect(st.byPillar[p]).toBeGreaterThanOrEqual(5);
    for (const t of Object.values(kb.topics)) {
      expect(t.origin).toBe('reserve');
      expect((t.angles ?? []).length).toBeGreaterThanOrEqual(2);
      expect(t.sources).toHaveLength(0); // внешних источников нет — ничего не выдумано
    }
    expect(seedReserve(kb, NOW, nextId).added).toHaveLength(0);
    expect(Object.keys(kb.topics)).toHaveLength(50);
  });

  it('все 50 тем проходят проверки честности и различимы по смыслу друг от друга', () => {
    for (const s of SEED_TOPICS) expect(checkHonesty(`${s.title}. ${s.situation}. ${s.takeaway}`), s.title).toEqual([]);
    const sig = SEED_TOPICS.map((s) => signature(`${s.title}. ${s.situation}. ${s.takeaway}`));
    for (let i = 0; i < sig.length; i++) for (let j = i + 1; j < sig.length; j++) expect(similarity(sig[i]!, sig[j]!), `${SEED_TOPICS[i]!.title} / ${SEED_TOPICS[j]!.title}`).toBeLessThan(TOPIC_REPEAT);
  });

  it('история: запланирована → использована → отклонена; неиспользованные темы считаются верно', () => {
    const kb = seeded();
    const [a, b, c] = Object.keys(kb.topics) as [string, string, string];
    const angA = nextAngle(kb.topics[a]!)!;
    planAngle(kb, a, angA.id, 'ap1', NOW);
    expect(kb.topics[a]!.status).toBe('selected');
    expect(unusedCount(kb)).toBe(49);
    markUsed(kb, a, angA.id, 'sc1', 'ap1', NOW);
    expect(kb.topics[a]!.status).toBe('produced');
    expect(isUnused(kb.topics[a]!)).toBe(false);
    // угол возвращён в резерв
    const angB = nextAngle(kb.topics[b]!)!;
    planAngle(kb, b, angB.id, 'ap1', NOW);
    releaseAngle(kb, b, angB.id, 'ap1', NOW, false);
    expect(kb.topics[b]!.status).toBe('candidate');
    expect(isUnused(kb.topics[b]!)).toBe(true);
    // все углы отклонены — тема отклонена целиком
    for (const ang of kb.topics[c]!.angles!) {
      planAngle(kb, c, ang.id, 'ap1', NOW);
      releaseAngle(kb, c, ang.id, 'ap1', NOW, { reason: 'повтор по смыслу' });
    }
    expect(kb.topics[c]!.status).toBe('rejected');
    const st = reserveStats(kb);
    expect(st).toMatchObject({ used: 1, rejected: 1, unused: 48 });
    const events = kb.reserveHistory!.map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(['planned', 'used', 'released', 'angle_rejected', 'rejected']));
    expect(kb.reserveHistory!.every((e) => !!e.at && !!e.topicId)).toBe(true);
  });

  it('другой смысловой сценарий на той же проблеме: после кулдауна тема возвращается со вторым углом', () => {
    const kb = seeded();
    const id = Object.keys(kb.topics)[0]!;
    const first = nextAngle(kb.topics[id]!)!;
    planAngle(kb, id, first.id, 'ap1', '2026-12-01T09:00:00Z');
    markUsed(kb, id, first.id, 'sc1', 'ap1', '2026-12-01T09:00:00Z');
    const second = nextAngle(kb.topics[id]!)!;
    expect(second.id).not.toBe(first.id);
    expect(reusable(kb, new Date('2026-12-05T09:00:00Z'), 14)).toHaveLength(0); // кулдаун не прошёл
    expect(reusable(kb, new Date('2026-12-20T09:00:00Z'), 14).map((t) => t.id)).toEqual([id]);
  });

  it('автопополнение: порог — менее 10 неиспользованных тем', () => {
    const kb = seeded();
    expect(needsRefill(kb)).toBe(false);
    const ids = Object.keys(kb.topics);
    for (const id of ids.slice(0, 40)) {
      const ang = nextAngle(kb.topics[id]!)!;
      planAngle(kb, id, ang.id, 'ap1', NOW);
      markUsed(kb, id, ang.id, `sc-${id}`, 'ap1', NOW);
    }
    expect(unusedCount(kb)).toBe(10);
    expect(needsRefill(kb)).toBe(false); // ровно 10 — ещё не нужно
    const id = ids[40]!;
    const ang = nextAngle(kb.topics[id]!)!;
    planAngle(kb, id, ang.id, 'ap1', NOW);
    markUsed(kb, id, ang.id, 'sc-x', 'ap1', NOW);
    expect(unusedCount(kb)).toBe(9);
    expect(needsRefill(kb)).toBe(true);
  });

  it('пополнение: новые темы добавляются, дубли и выдумки отклоняются с причиной', () => {
    const kb = seeded();
    const res = addTopics(
      kb,
      [
        { pillar: 'work_situations', title: 'Чат с начальником в одиннадцать вечера', situation: 'Руководитель пишет поздно вечером, и сотрудник отвечает мгновенно, хотя срочности нет.', takeaway: 'Договоритесь о часах связи и срочных каналах заранее.' },
        { pillar: 'practical_ai', title: 'Исследования доказали пользу ИИ', situation: 'Исследования показывают, что ИИ ускоряет любую работу в три раза.', takeaway: 'Пользуйтесь ИИ везде и всегда без проверки.' },
      ],
      NOW,
      nextId,
    );
    expect(res.added).toHaveLength(1);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0]!.reason).toMatch(/исследован/i);
    expect(Object.keys(kb.topics)).toHaveLength(51);
  });

  it('запрос на пополнение содержит знания и запрет выдумывать; стоимость растёт с числом тем', () => {
    const kb = seeded();
    const env = testEnv({ OPENAI_PRICES: 'gpt-6-luna=0.10/0.50', USD_RUB_RATE: '100' });
    const input = refillInput(kb, BUILTIN_CARDS, 25);
    expect(input).toMatch(/existingTitles/);
    expect(input).toMatch(/quotas/);
    expect(refillCostEstimate(env, 25)).toBeGreaterThan(0);
    expect(refillCostEstimate(env, 25)).toBeGreaterThan(refillCostEstimate(env, 5));
  });
});

// ---------------------------------------------------------------- новости

describe('CF-05.1: Tavily периодически, с кешем', () => {
  const env = testEnv({});
  const item = (i: number) => ({ url: `https://news.example/${i}`, title: `Новость ${i}`, content: 'Текст новости.', published_date: '2026-11-30' });

  it('новости не запрашиваются ежедневно: 3 запроса, кадаенс NEWS_EVERY_DAYS, пока кеш свеж — поиска нет', () => {
    expect(newsQueries(env)).toHaveLength(3);
    expect(newsQueries(testEnv({ NEWS_QUERIES_PER_RUN: '2' }))).toHaveLength(2);
    expect(newsQueries(testEnv({ EDITORIAL_AGENDA_SHARE: '0' }))).toHaveLength(0);
    const kb = emptyKb();
    expect(newsDue(kb, new Date(NOW), env).due).toBe(true);
    storeNews(kb, [item(1)], new Date(NOW));
    expect(newsDue(kb, new Date('2026-12-02T09:00:00Z'), env)).toMatchObject({ due: false });
    expect(newsDue(kb, new Date('2026-12-03T08:00:00Z'), env).due).toBe(false);
    expect(newsDue(kb, new Date('2026-12-04T10:00:00Z'), env).due).toBe(true);
    expect(newsDue(kb, new Date('2026-12-10T09:00:00Z'), testEnv({ EDITORIAL_AGENDA_SHARE: '0' })).due).toBe(false);
  });

  it('кеш: дедупликация по адресу, устаревшие записи вычищаются, адреса доступны для проверки фактов', () => {
    const kb = emptyKb();
    expect(storeNews(kb, [item(1), item(2), item(1)], new Date(NOW))).toBe(2);
    expect(storeNews(kb, [item(2), item(3)], new Date(NOW))).toBe(1);
    expect(cachedUrls(kb)).toHaveLength(3);
    const later = new Date(Date.parse(NOW) + (NEWS_KEEP_DAYS + 1) * 86_400_000);
    storeNews(kb, [item(4)], later);
    expect(cachedUrls(kb)).toEqual(['https://news.example/4']);
  });
});

// ---------------------------------------------------------------- ворота качества

describe('CF-05.1: качество сценария — хук, проблема, объяснение, решение, CTA, 45–60 с', () => {
  const fx = () => structuredClone(EXPERT_PLAN_FIXTURES[0]!);

  it('готовые сценарии проходят ворота', () => {
    for (const p of EXPERT_PLAN_FIXTURES) expect(scriptQuality(p), p.title).toEqual([]);
  });

  it('слабый хук с приветствием отклоняется', () => {
    const p = fx();
    p.segments[0]!.text = 'Привет, друзья! Сегодня я расскажу про совещания.';
    expect(scriptQuality(p).join()).toMatch(/слабый хук|хук/);
  });

  it('слишком длинный хук отклоняется', () => {
    const p = fx();
    p.segments[0]!.text = 'Когда на очередном длинном совещании руководитель снова рассказывает всем одно и то же уже третий час подряд, никто не понимает зачем?';
    expect(scriptQuality(p).join()).toMatch(/хук длиннее/);
  });

  it('выдуманное исследование или статистика в сценарии отклоняются; сценарий без решения или без итога — тоже', () => {
    const p = fx();
    p.segments[2]!.text = 'По данным исследований, 73% сотрудников тратят полдня на письма.';
    expect(scriptQuality(p).length).toBeGreaterThan(0);
    const noPractice = fx();
    noPractice.segments = noPractice.segments.filter((s) => s.role !== 'practice');
    expect(scriptQuality(noPractice).length).toBeGreaterThan(0);
    const noEnd = fx();
    noEnd.segments = noEnd.segments.filter((s) => s.role !== 'conclusion');
    expect(scriptQuality(noEnd).length).toBeGreaterThan(0);
  });

  it('повтор готового сценария по смыслу отклоняется', () => {
    const p = fx();
    const existing = [{ id: 'sc-old', text: planText(p) }];
    expect(scriptQuality(p, { existing }).join()).toMatch(/повтор/);
    expect(scriptQuality(EXPERT_PLAN_FIXTURES[1]!, { existing })).toEqual([]);
  });
});
