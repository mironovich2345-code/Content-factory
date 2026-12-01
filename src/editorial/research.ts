import { z } from 'zod';
import type { Env } from '../config/env.js';
import { estimateOpenAiRub, estimateTavilyRub } from '../adapters/pricing.js';
import { modelFor } from '../adapters/openaiModels.js';
import { isDemoOrigin } from './types.js';
import type { TavilyResult, TavilySearchOptions } from '../adapters/tavily.js';
import type { GenerateOptions } from '../adapters/openai.js';
import type { EditorialState, Problem, ProblemInput } from './types.js';

/**
 * Weekly Research Agent (CF-03.2).
 *
 * 1. Tavily: поиск обсуждений за неделю по набору запросов (боли сотрудников, ИИ на работе, тренды, конкуренты).
 * 2. OpenAI: из найденного — список конкретных проблем со структурой и оценкой (structured output).
 * 3. Код: дедупликация с уже сохранёнными проблемами, отбор N самых перспективных, остальные — в архив.
 *
 * Trendsee предусмотрен как дополнительный источник (адаптер-заглушка), без подключения платной интеграции.
 */

export const RESEARCH_QUERIES: readonly string[] = [
  'сотрудники жалуются на переработки и выгорание офис',
  'нет повышения зарплаты при росте нагрузки сотрудники',
  'бессмысленные совещания в компаниях исследование',
  'руководитель присваивает результаты сотрудника',
  'ИИ заменит офисных сотрудников опасения работников',
  'как сотрудники используют ChatGPT в работе тренды',
  'рутина отчёты офисные сотрудники тратят время',
  'конкуренция с коллегами за повышение карьера',
  'переписка с начальником вечером после работы',
  'навыки работы с нейросетями работодатели требуют',
  'тренды вирусных роликов про офисную жизнь',
  'менеджеры среднего звена проблемы 2026',
];

export interface ResearchSource {
  name: string;
  /** Платный источник требует отдельного согласования владельца. */
  paid: boolean;
  enabled: boolean;
  search(query: string): Promise<TavilyResult[]>;
}

/** Trendsee — дополнительный адаптер. Не подключён: нужна договорённость и согласование платной интеграции. */
export const trendseeSource: ResearchSource = {
  name: 'Trendsee',
  paid: true,
  enabled: false,
  async search() {
    throw new Error('Trendsee не подключён (CF-03.2: адаптер предусмотрен, интеграция — по согласованию)');
  },
};

const ProblemZ = z.object({
  title: z.string().min(3).max(120),
  description: z.string().min(10).max(600),
  audience: z.string().min(3).max(200),
  sourceUrls: z.array(z.string()).max(5),
  evidence: z.string().min(3).max(600),
  trigger: z.string().min(3).max(100),
  humorPotential: z.number(),
  productLink: z.string().min(3).max(300),
  score: z.number(),
});
const ProblemsZ = z.object({ problems: z.array(ProblemZ).max(40) });

const s = { type: 'string' } as const;
export const PROBLEMS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['problems'],
  properties: {
    problems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'description', 'audience', 'sourceUrls', 'evidence', 'trigger', 'humorPotential', 'productLink', 'score'],
        properties: {
          title: s,
          description: s,
          audience: s,
          sourceUrls: { type: 'array', items: s },
          evidence: s,
          trigger: s,
          humorPotential: { type: 'number' },
          productLink: s,
          score: { type: 'number' },
        },
      },
    },
  },
};

export const RESEARCH_INSTRUCTIONS = `Ты — исследователь редакции коротких сатирических мультфильмов про офисного кота Геннадия.
Аудитория: сотрудники компаний, специалисты, менеджеры и руководители среднего звена.
Продукт (в роликах не называется): обучение применению ИИ, чтобы стать ценнее для компании.
Из результатов поиска выдели конкретные острые рабочие проблемы сотрудников (не общие темы).
Для каждой: название, описание, аудитория, ссылки на источники ТОЛЬКО из переданных результатов, доказательства актуальности
(что именно говорят источники), эмоциональный триггер, потенциал для юмора 1–5, связь с навыками ИИ, оценка 0–100
(актуальность × острота × юмор × связь с продуктом). Не выдумывай факты и ссылки. Не повторяй темы из списка уже известных.
Не обещай сохранения работы, повышения или роста зарплаты. До 30 проблем, отсортируй по оценке.`;

export function researchCostEstimate(env: Env, queries = RESEARCH_QUERIES.length): { tavilyRub: number; openaiRub: number; totalRub: number } {
  const tavilyRub = estimateTavilyRub(env, queries);
  // вход: ~5 результатов × 700 символов на запрос + инструкции
  const openaiRub = estimateOpenAiRub(env, RESEARCH_INSTRUCTIONS + 'x'.repeat(queries * 5 * 700 + 3000), env.OPENAI_RESEARCH_MAX_OUTPUT_TOKENS, modelFor(env, 'research'));
  return { tavilyRub, openaiRub, totalRub: tavilyRub + openaiRub };
}

// ---------- дедупликация ----------
const STOP = new Set(['и', 'в', 'на', 'не', 'с', 'по', 'за', 'а', 'но', 'что', 'как', 'о', 'от', 'для', 'к', 'у', 'из', 'же', 'это', 'когда', 'без']);
export function fingerprint(title: string): string {
  return [...new Set(title.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.slice(0, 5)))]
    .sort()
    .join(' ');
}
export function similarity(a: string, b: string): number {
  const A = new Set(a.split(' ').filter(Boolean));
  const B = new Set(b.split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
export const DUPLICATE_THRESHOLD = 0.5;

/**
 * Добавляет найденные проблемы в пул: дубликаты объединяются (источники сливаются, оценка — максимальная),
 * в активном пуле остаётся `poolSize` лучших неиспользованных, остальные архивируются (не удаляются).
 */
export function mergeProblems(ed: EditorialState, found: ProblemInput[], meta: { week: string; origin: Problem['origin']; now: string }, poolSize: number): { added: number; merged: number } {
  let added = 0;
  let merged = 0;
  for (const p of found) {
    // проблема без подтверждённого источника в пул не допускается
    if (!p.sources.length) continue;
    const fp = fingerprint(p.title);
    const demo = meta.origin === 'demo';
    const dup = Object.values(ed.problems).find((x) => isDemoOrigin(x) === demo && (x.fingerprint === fp || similarity(x.fingerprint, fp) >= DUPLICATE_THRESHOLD));
    if (dup) {
      merged++;
      dup.score = Math.max(dup.score, p.score);
      const urls = new Set(dup.sources.map((x) => x.url));
      for (const src of p.sources) if (!urls.has(src.url)) dup.sources.push(src);
      if (dup.status === 'archived') dup.status = 'new';
      continue;
    }
    ed.seq += 1;
    const id = `pr${ed.seq}`;
    ed.problems[id] = { ...p, id, week: meta.week, fingerprint: fp, status: 'new', origin: meta.origin, createdAt: meta.now, score: clamp(p.score, 0, 100), humorPotential: clamp(Math.round(p.humorPotential), 1, 5) };
    added++;
  }
  // пул считается отдельно для реальных и демо-проблем
  for (const demo of [false, true]) {
    const active = Object.values(ed.problems)
      .filter((x) => x.status === 'new' && isDemoOrigin(x) === demo)
      .sort((a, b) => b.score - a.score);
    for (const x of active.slice(poolSize)) x.status = 'archived';
  }
  return { added, merged };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));

export interface ResearchDeps {
  env: Env;
  search: (o: TavilySearchOptions) => Promise<TavilyResult[]>;
  generate: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
  /** Сводка по собственным публикациям (CF-05); до появления данных — пусто. */
  ownStats?: string;
  queries?: readonly string[];
  log?: (l: string) => void;
}

/** Источник считается свежим, если дата публикации известна и не старше FRESH_DAYS. */
export const FRESH_DAYS = 30;
export function isFresh(date: string | undefined, today: string, days = FRESH_DAYS): boolean {
  if (!date) return false;
  const t = Date.parse(date);
  if (Number.isNaN(t)) return false;
  const age = (Date.parse(`${today}T23:59:59Z`) - t) / 86_400_000;
  return age >= -1 && age <= days;
}

export async function runResearch(
  d: ResearchDeps,
  known: Problem[],
  today: string,
): Promise<{ problems: ProblemInput[]; found: number; costRub: number; errors: string[]; rejected: number; stale: number }> {
  const errors: string[] = [];
  const results: (TavilyResult & { query: string })[] = [];
  for (const q of d.queries ?? RESEARCH_QUERIES) {
    try {
      const r = await d.search({ query: q, depth: 'basic', maxResults: 5, timeRange: 'week', allowPaid: true });
      results.push(...r.map((x) => ({ ...x, query: q })));
    } catch (e) {
      errors.push(`Tavily «${q}»: ${(e as Error).message.slice(0, 160)}`);
      // лимит бюджета — дальше не продолжаем
      if (/лимит|PAID_OPERATIONS|стоп|тариф|остаток|согласованн/i.test((e as Error).message)) break;
    }
  }
  const all = [...new Map(results.map((r) => [r.url, r])).values()];
  // только актуальные материалы: дата публикации известна и не старше FRESH_DAYS дней
  const unique = all.filter((r) => isFresh(r.published_date, today));
  const stale = all.length - unique.length;
  if (stale) errors.push(`отброшено материалов без даты или старше ${FRESH_DAYS} дней: ${stale}`);
  if (!unique.length) return { problems: [], found: 0, costRub: 0, errors: [...errors, 'поиск не дал свежих материалов'], rejected: 0, stale };
  const input = JSON.stringify({
    date: today,
    knownProblems: known.map((k) => k.title),
    ownPublicationsStats: d.ownStats ?? 'данных пока нет (публикации — этап CF-05)',
    results: unique.map((r) => ({ url: r.url, title: r.title, date: r.published_date ?? '', query: r.query, content: r.content.slice(0, 700) })),
  });
  const out = await d.generate({
    instructions: RESEARCH_INSTRUCTIONS,
    input,
    allowPaid: true,
    jsonSchema: { name: 'problems', schema: PROBLEMS_JSON_SCHEMA },
    maxOutputTokens: d.env.OPENAI_RESEARCH_MAX_OUTPUT_TOKENS,
    operation: 'research.analyze',
    task: 'research',
  });
  const parsed = ProblemsZ.safeParse(safeJson(out.text));
  if (!parsed.success) throw new Error(`ответ анализа не соответствует схеме: ${parsed.error.issues[0]?.message ?? ''}`);
  const byUrl = new Map(unique.map((u) => [u.url, u]));
  const problems: ProblemInput[] = parsed.data.problems.map((p) => ({
    title: p.title,
    description: p.description,
    audience: p.audience,
    // источники — только реально найденные ссылки (защита от выдуманных URL)
    sources: p.sourceUrls.filter((u) => byUrl.has(u)).map((u) => ({ url: u, title: byUrl.get(u)!.title, date: byUrl.get(u)!.published_date ?? today })),
    evidence: p.evidence,
    trigger: p.trigger,
    humorPotential: p.humorPotential,
    productLink: p.productLink,
    score: p.score,
  }));
  const withSources = problems.filter((p) => p.sources.length > 0);
  const rejected = problems.length - withSources.length;
  if (rejected) errors.push(`отброшено проблем без подтверждённых свежих источников: ${rejected}`);
  return { problems: withSources, found: unique.length, costRub: out.costRub, errors, rejected, stale };
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
