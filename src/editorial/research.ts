import { z } from 'zod';
import { parseItemsLenient, withLimitHints } from '../generator/sanitize.js';
import type { Env } from '../config/env.js';
import { estimateOpenAiRub, estimateTavilyRub } from '../adapters/pricing.js';
import { modelFor } from '../adapters/openaiModels.js';
import { isDemoOrigin } from './types.js';
import type { TavilyResult, TavilySearchOptions } from '../adapters/tavily.js';
import type { GenerateOptions } from '../adapters/openai.js';
import type { AgendaInfo, EditorialState, Problem, ProblemInput } from './types.js';
import { AGENDA_KINDS, AGENDA_QUERIES, agendaQuota, type AgendaKind, isAgendaProblem, pickWithAgenda, verifyAgenda } from './agenda.js';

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
  // GENNADY 3.1: «Повестка» (для обычных проблем — direction "pains", остальные поля пустые)
  direction: z.enum(['pains', 'agenda']).default('pains'),
  agendaKind: z.string().max(40).default(''),
  speaker: z.string().max(120).default(''),
  quote: z.string().max(400).default(''),
  quoteUrl: z.string().max(500).default(''),
  employeeAngle: z.string().max(400).default(''),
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
        required: ['title', 'description', 'audience', 'sourceUrls', 'evidence', 'trigger', 'humorPotential', 'productLink', 'score', 'direction', 'agendaKind', 'speaker', 'quote', 'quoteUrl', 'employeeAngle'],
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
          direction: { type: 'string', enum: ['pains', 'agenda'] },
          agendaKind: { type: 'string', enum: ['', ...AGENDA_KINDS] },
          speaker: s,
          quote: s,
          quoteUrl: s,
          employeeAngle: s,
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
Не обещай сохранения работы, повышения или роста зарплаты. До 30 проблем, отсортируй по оценке.
Обычные проблемы: direction="pains", agendaKind, speaker, quote, quoteUrl, employeeAngle — пустые строки.
Отдельное направление «Повестка» (direction="agenda", до 8 тем; результаты с пометкой agenda=true):
- agendaKind="founder_quote" — высказывание известного предпринимателя или руководителя: speaker (имя и фамилия),
  quote — ДОСЛОВНЫЙ фрагмент из content источника (не пересказ, не перевод от себя), quoteUrl — ссылка, где он есть;
- agendaKind="ai_news" — новость ИИ, меняющая офисную работу; agendaKind="work_case" — резонансная рабочая ситуация.
Для каждой темы employeeAngle — что это значит для наёмного сотрудника и как ему действовать (не для инвесторов и
владельцев бизнеса). Не высмеивай реальных людей и не приписывай им слов. Если цитаты дословно нет в источнике — не
включай тему.`;

/** Запросы недельного исследования: боли сотрудников + «Повестка» (если направление включено). */
export function researchQueries(env: Env): string[] {
  return [...RESEARCH_QUERIES, ...(env.EDITORIAL_AGENDA_SHARE > 0 ? AGENDA_QUERIES : [])];
}

/** CF-04: укороченный поиск для цикла на 4 ролика — 6 запросов о болях сотрудников и 3 об инфоповодах. */
export function cycleQueries(env: Env): string[] {
  return [...RESEARCH_QUERIES.slice(0, 6), ...(env.EDITORIAL_AGENDA_SHARE > 0 ? AGENDA_QUERIES.slice(0, 3) : [])];
}

export function researchCostEstimate(env: Env, queries = researchQueries(env).length): { tavilyRub: number; openaiRub: number; totalRub: number } {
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
export function mergeProblems(ed: EditorialState, found: ProblemInput[], meta: { week: string; origin: Problem['origin']; now: string }, poolSize: number, agendaShare = 0): { added: number; merged: number } {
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
    // резерв под «Повестку»: лучшие темы направления остаются в пуле, даже если их оценка ниже
    const keep = new Set(pickWithAgenda(active, poolSize, agendaQuota(poolSize, agendaShare), isAgendaProblem));
    for (const x of active) if (!keep.has(x)) x.status = 'archived';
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
): Promise<{ problems: ProblemInput[]; found: number; costRub: number; errors: string[]; rejected: number; stale: number; agenda?: number; raw?: number }> {
  const errors: string[] = [];
  const results: (TavilyResult & { query: string; agenda: boolean })[] = [];
  const agendaSet = new Set<string>(AGENDA_QUERIES);
  for (const q of d.queries ?? researchQueries(d.env)) {
    try {
      // «Повестка» ищется по новостям: только там Tavily возвращает дату публикации (CF-04.1)
      const r = await d.search({ query: q, depth: 'basic', maxResults: 5, timeRange: 'week', allowPaid: true, ...(agendaSet.has(q) ? { topic: 'news' as const } : {}) });
      results.push(...r.map((x) => ({ ...x, query: q, agenda: agendaSet.has(q) })));
    } catch (e) {
      errors.push(`Tavily «${q}»: ${(e as Error).message.slice(0, 160)}`);
      // лимит бюджета — дальше не продолжаем
      if (/лимит|PAID_OPERATIONS|стоп|тариф|остаток|согласованн/i.test((e as Error).message)) break;
    }
  }
  const all = [...new Map(results.map((r) => [r.url, r])).values()];
  // Актуальность (CF-04.1). Обычный поиск Tavily не возвращает published_date, поэтому раньше отбрасывалось ВСЁ.
  //  - дата есть: свежая (не старше FRESH_DAYS) — принимается, старая — отбрасывается;
  //  - даты нет, запрос обычный: ответ получен с фильтром time_range=week → принимается как «по фильтру поиска»;
  //  - даты нет, запрос «Повестки» (новости): отбрасывается — для инфоповода дата обязательна.
  const noDate: string[] = [];
  const unique = all.filter((r) => {
    if (r.published_date) return isFresh(r.published_date, today);
    if (r.agenda) return false;
    noDate.push(r.url);
    return true;
  });
  const dateless = new Set(noDate);
  const stale = all.length - unique.length;
  if (stale) errors.push(`отброшено материалов старше ${FRESH_DAYS} дней или инфоповодов без даты: ${stale}`);
  if (dateless.size) errors.push(`материалов без даты принято по фильтру поиска «за неделю»: ${dateless.size}`);
  if (!unique.length) {
    const why = all.length ? `получено ${all.length} материалов, все отброшены как устаревшие или без даты` : errors.some((e) => /Tavily/.test(e)) ? 'запросы поиска завершились ошибкой' : 'поиск не вернул ни одного материала';
    return { problems: [], found: 0, costRub: 0, errors: [...errors, `поиск не дал свежих материалов: ${why}`], rejected: 0, stale, raw: all.length };
  }
  const input = JSON.stringify({
    date: today,
    knownProblems: known.map((k) => k.title),
    ownPublicationsStats: d.ownStats ?? 'данных пока нет (публикации — этап CF-05)',
    results: unique.map((r) => ({ url: r.url, title: r.title, date: r.published_date ?? '', query: r.query, agenda: r.agenda, content: r.content.slice(0, 700) })),
  });
  const out = await d.generate({
    instructions: RESEARCH_INSTRUCTIONS,
    input,
    allowPaid: true,
    jsonSchema: { name: 'problems', schema: withLimitHints(PROBLEMS_JSON_SCHEMA, ProblemsZ) },
    maxOutputTokens: d.env.OPENAI_RESEARCH_MAX_OUTPUT_TOKENS,
    operation: 'research.analyze',
    task: 'research',
  });
  // CF-06.1: поэлементный разбор — длинная строка обрезается по слову, негодный элемент отбрасывается, остальные сохраняются
  const rawList = (safeJson(out.text) as { problems?: unknown } | null)?.problems;
  const lenient = parseItemsLenient(ProblemZ, Array.isArray(rawList) ? rawList.slice(0, 40) : rawList, 'проблема');
  if (!lenient.items.length) throw new Error(`ответ анализа не соответствует схеме: ${lenient.errors[0] ?? 'нет пригодных проблем'}`);
  if (lenient.repaired) errors.push(`анализ: исправлено проблем ${lenient.repaired} (длина полей: ${[...new Set(lenient.repairs.map((r) => r.path.replace(/^\[\d+\]\.?/, '')))].join(', ')})`);
  if (lenient.dropped) errors.push(`анализ: отброшено проблем ${lenient.dropped} (${lenient.errors.slice(0, 2).join('; ')})`);
  const parsed = { data: { problems: lenient.items } };
  const byUrl = new Map(unique.map((u) => [u.url, u]));
  // «Повестка» проверяется кодом: проверяемый источник, дословная цитата, вывод для сотрудника
  let agendaRejected = 0;
  const reasons = new Map<string, number>();
  const verified = parsed.data.problems.flatMap((p): { p: typeof p; agenda?: AgendaInfo }[] => {
    if (p.direction !== 'agenda') return [{ p }];
    if (d.env.EDITORIAL_AGENDA_SHARE <= 0) return [];
    const kind = (AGENDA_KINDS as readonly string[]).includes(p.agendaKind) ? (p.agendaKind as AgendaKind) : 'work_case';
    const v = verifyAgenda({ kind, speaker: p.speaker, quote: p.quote, quoteUrl: p.quoteUrl, employeeAngle: p.employeeAngle, sourceUrls: p.sourceUrls }, byUrl);
    if (!v.ok) {
      agendaRejected++;
      reasons.set(v.reason, (reasons.get(v.reason) ?? 0) + 1);
      return [];
    }
    return [{ p, agenda: v.info }];
  });
  if (agendaRejected) errors.push(`«Повестка»: отклонено тем ${agendaRejected} (${[...reasons].map(([r, n]) => `${r} — ${n}`).join('; ')})`);
  const problems: ProblemInput[] = verified.map(({ p, agenda }) => ({
    title: p.title,
    description: p.description,
    audience: p.audience,
    // источники — только реально найденные ссылки (защита от выдуманных URL)
    sources: p.sourceUrls.filter((u) => byUrl.has(u)).map((u) => ({ url: u, title: byUrl.get(u)!.title, date: byUrl.get(u)!.published_date ?? today, dateBasis: byUrl.get(u)!.published_date ? ('published' as const) : ('search-filter' as const) })),
    evidence: p.evidence,
    trigger: p.trigger,
    humorPotential: p.humorPotential,
    productLink: p.productLink,
    score: p.score,
    ...(agenda ? { direction: 'agenda' as const, agenda } : {}),
  }));
  const withSources = problems.filter((p) => p.sources.length > 0);
  const rejected = problems.length - withSources.length;
  if (rejected) errors.push(`отброшено проблем без подтверждённых свежих источников: ${rejected}`);
  return { problems: withSources, found: unique.length, costRub: out.costRub, errors, rejected: rejected + agendaRejected, stale, agenda: withSources.filter((p) => p.direction === 'agenda').length };
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
