import { CATEGORIES, CATEGORY_LABEL, HOOK_LABEL, type Category, type HookType, type KbTopic, MIX, type Slot, type Strategy } from './types.js';

/**
 * Редакционная стратегия (CF-05): категории, выбор лучших тем с сохранением разнообразия и распределение
 * по слотам 70 % проверенные форматы / 20 % новые варианты / 10 % эксперименты.
 * Пока статистики собственных публикаций нет, действует первоначальная стратегия v1 (emptyStrategy).
 */

const RULES: [Category, RegExp][] = [
  ['ai_mistakes', /(ошибк.*(нейросет|(?<![\p{L}])ии(?![\p{L}])|chatgpt|\bai\b)|(нейросет|(?<![\p{L}])ии(?![\p{L}])|chatgpt).*(ошибк|врёт|врет|галлюцин|не провер|слепо|утечк)|доверя.*(?<![\p{L}])ии(?![\p{L}]))/iu],
  ['career', /(карьер|повышени|зарплат|собеседован|резюме|увольнен|продвижен|рост в компании|переговор)/i],
  ['practical', /(как (сделать|написать|составить|ускорить|настроить|использовать)|шаблон|инструкци|промпт|лайфхак|за \d+ минут|автоматизир|чек-?лист|совет)/i],
  ['office', /(совещани|планёрк|планерк|коллег|начальник|руководител|отчёт|отчет|переписк|чат|почт|дедлайн|переработк|выгорани|офис)/i],
];

export function categorize(p: { title: string; description?: string; direction?: string }): Category {
  if (p.direction === 'agenda') return 'newsbreak';
  const t = `${p.title} ${p.description ?? ''}`;
  for (const [c, re] of RULES) if (re.test(t)) return c;
  return 'office';
}

export interface Candidate {
  topic: KbTopic;
  /** Оценка проблемы из исследования, 0–100. */
  problemScore: number;
}

export function topicScore(c: Candidate, s: Strategy): number {
  const base = 0.6 * c.topic.potential + 0.4 * c.problemScore;
  const trend = Math.min(10, c.topic.trendSignals.length * 3);
  return (base + trend) * (s.categoryWeights[c.topic.category] ?? 1);
}

export interface Selection {
  chosen: Candidate[];
  /** Почему выбрано меньше запрошенного (или не выдержано разнообразие). */
  notes: string[];
  /** Запасные темы по убыванию оценки — на случай отказа сценария. */
  reserve: Candidate[];
}

/**
 * Выбор n тем: жадно по оценке с штрафом за повтор категории (−35 % за каждую уже выбранную) и мягким бонусом
 * категориям, которых не было в последних выпущенных роликах. Не больше двух тем одной категории; если есть
 * актуальный инфоповод с приемлемой оценкой (≥ 50) — он попадает в выбор.
 */
export function selectTopics(cands: Candidate[], n: number, s: Strategy, recent: Category[] = []): Selection {
  const notes: string[] = [];
  const pool = [...cands].sort((a, b) => topicScore(b, s) - topicScore(a, s));
  const chosen: Candidate[] = [];
  const count = (c: Category) => chosen.filter((x) => x.topic.category === c).length;
  while (chosen.length < n) {
    let best: { c: Candidate; v: number } | undefined;
    for (const c of pool) {
      if (chosen.includes(c) || count(c.topic.category) >= 2) continue;
      const fresh = recent.includes(c.topic.category) ? 1 : 1.05;
      const v = topicScore(c, s) * (1 - 0.35 * count(c.topic.category)) * fresh;
      if (!best || v > best.v) best = { c, v };
    }
    if (!best) break;
    chosen.push(best.c);
  }
  // актуальный инфоповод — в выбор (вместо слабейшей из дублирующихся категорий)
  const news = pool.find((c) => c.topic.category === 'newsbreak' && topicScore(c, s) >= 50);
  if (news && !chosen.includes(news) && chosen.length === n && !chosen.some((c) => c.topic.category === 'newsbreak')) {
    const dup = [...chosen].reverse().find((c) => count(c.topic.category) > 1) ?? chosen.at(-1)!;
    chosen[chosen.indexOf(dup)] = news;
  }
  if (chosen.length < n) notes.push(`тем недостаточно: выбрано ${chosen.length} из ${n}`);
  const distinct = new Set(chosen.map((c) => c.topic.category)).size;
  if (chosen.length >= 3 && distinct < 3) notes.push(`разнообразие ограничено: категорий ${distinct} (в пуле нет тем других направлений)`);
  return { chosen, notes, reserve: pool.filter((c) => !chosen.includes(c)) };
}

/**
 * Распределение слотов 70/20/10 между циклами. Доли накапливаются в allocDebt: например, при 4 роликах за цикл
 * за несколько циклов получается ровно 70/20/10, а не округление до 3/1/0 каждый раз.
 */
export function allocateSlots(s: Strategy, n: number): { slots: Slot[]; debt: Record<Slot, number> } {
  const debt = { ...s.allocDebt };
  const keys: Slot[] = ['proven', 'variant', 'experiment'];
  for (const k of keys) debt[k] += MIX[k] * n;
  const counts: Record<Slot, number> = { proven: 0, variant: 0, experiment: 0 };
  for (const k of keys) counts[k] = Math.floor(debt[k] + 1e-9);
  while (counts.proven + counts.variant + counts.experiment > n) {
    const k = [...keys].reverse().find((x) => counts[x] > 0)!;
    counts[k] -= 1;
  }
  while (counts.proven + counts.variant + counts.experiment < n) {
    const k = [...keys].sort((a, b) => debt[b] - counts[b] - (debt[a] - counts[a]))[0]!;
    counts[k] += 1;
  }
  for (const k of keys) debt[k] = Math.round((debt[k] - counts[k]) * 1e6) / 1e6;
  return { slots: [...Array(counts.proven).fill('proven'), ...Array(counts.variant).fill('variant'), ...Array(counts.experiment).fill('experiment')] as Slot[], debt };
}

/** Указание сценаристу по слоту: что именно в подаче держится проверенным, а что меняется. */
export function slotDirective(slot: Slot, s: Strategy, _topic?: Pick<KbTopic, 'hookType' | 'category'>): string {
  const proven = s.provenHookTypes.map((h) => HOOK_LABEL[h]).join(', ');
  if (slot === 'proven') return `Проверенный формат: хук — ${proven} (выбери подходящий теме), структура «хук → проблема → причина → практика → вывод», режимы presenter, infographic, instruction.`;
  if (slot === 'variant') {
    const other = (['question', 'number', 'contrast', 'negation', 'story', 'address', 'claim'] as HookType[]).filter((h) => !s.provenHookTypes.includes(h))[0] ?? 'contrast';
    return `Новый вариант: сохрани структуру проверенного формата, но измени ОДИН элемент — построй хук как «${HOOK_LABEL[other]}» (вместо ${proven}).`;
  }
  return 'Эксперимент: необычная подача — начни со сценки (mode=story) или с крупной типографики, нарушь типовой порядок режимов; структура и польза остаются, финальный призыв обязателен.';
}

export const categoryLabel = (c: Category) => CATEGORY_LABEL[c];
export { CATEGORIES };
