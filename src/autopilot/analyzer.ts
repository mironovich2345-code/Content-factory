import type { CompetitorVideo } from './trendsee.js';
import type { CompetitorFacts, HookType } from './types.js';

/**
 * Анализ популярных роликов конкурентов (CF-05): ТОЛЬКО детерминированные факты, посчитанные кодом по данным источника.
 * Ничего не додумывается: если данных мало (меньше MIN_GROUP роликов в группе) — медиана не выводится, а в
 * ограничения добавляется пометка. Чужие тексты и сценарии не сохраняются: для хука хранится только его ТИП.
 */
export const MIN_GROUP = 3;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** Граница слова для кириллицы (\b в JavaScript работает только с латиницей). */
const w = (alt: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, 'u');

/** Тип хука по первой фразе (правила по порядку приоритета). */
export function classifyHook(text: string | undefined): HookType {
  const t = (text ?? '').trim();
  if (!t) return 'other';
  const first = t.split(/(?<=[.!?…])\s+/)[0]!.slice(0, 160).toLowerCase().replace(/ё/g, 'е');
  if (/\?/.test(first)) return 'question';
  if (/^(не |нет\b|никогда|хватит|перестан|ошибк|запомни|стоп)/.test(first)) return 'negation';
  if (/\d/.test(first) || w('два|три|четыре|пять|шесть|семь|десять|сто|тысяч').test(first)) return 'number';
  if (w('но|зато|вместо|хотя|наоборот').test(first)) return 'contrast';
  if (w('вчера|однажды|мой коллега|когда я|представь|случай').test(first)) return 'story';
  if (w('ты|вы|тебе|тебя|твой|твоя|вам|вас').test(first)) return 'address';
  return 'claim';
}

/** Формат подачи по подписи и хештегам (грубая классификация; без оснований — «не определён»). */
export function guessFormat(v: Pick<CompetitorVideo, 'caption' | 'hashtags'>): string {
  const t = `${v.caption} ${v.hashtags.join(' ')}`.toLowerCase().replace(/ё/g, 'е');
  if (/(шаг|инструкци|как сделать|чек-?лист|пошагов|\b\d\.|способ)/.test(t)) return 'инструкция / шаги';
  if (/(ошибк|не делай|никогда)/.test(t)) return 'разбор ошибок';
  if (/(новост|заявил|вышл[аои]|запустил|представил)/.test(t)) return 'новость / разбор';
  if (/(юмор|мем|смешн|когда ты|pov|ситуаци)/.test(t)) return 'комедийная сценка';
  return 'не определён';
}

const STOP = new Set(['это', 'как', 'что', 'для', 'или', 'при', 'про', 'все', 'всё', 'его', 'они', 'так', 'уже', 'вот', 'тут', 'чтобы', 'если', 'когда', 'есть']);

export function analyzeCompetitors(videos: CompetitorVideo[]): CompetitorFacts {
  const limitations: string[] = [];
  if (!videos.length) {
    return { n: 0, authors: 0, period: null, views: null, engagementRate: null, duration: { median: null, buckets: [] }, hooks: [], formats: [], topTerms: [], topVideos: [], limitations: ['нет данных о роликах конкурентов'] };
  }
  const views = videos.map((v) => v.views);
  const er = videos.filter((v) => v.views > 0).map((v) => (v.likes + v.comments) / v.views);
  const dates = videos.map((v) => v.publishedAt).filter((d): d is string => !!d && !Number.isNaN(Date.parse(d))).sort();
  if (dates.length < videos.length) limitations.push(`у ${videos.length - dates.length} из ${videos.length} роликов нет даты публикации`);
  if (videos.length < 10) limitations.push(`выборка мала: ${videos.length} роликов — выводы предварительные`);

  const withDur = videos.filter((v) => v.durationSec !== undefined);
  if (withDur.length < videos.length) limitations.push(`у ${videos.length - withDur.length} роликов нет продолжительности`);
  const buckets = [
    { label: 'до 20 с', test: (d: number) => d < 20 },
    { label: '20–35 с', test: (d: number) => d >= 20 && d < 35 },
    { label: '35–50 с', test: (d: number) => d >= 35 && d < 50 },
    { label: '50–60 с', test: (d: number) => d >= 50 && d <= 60 },
    { label: 'больше 60 с', test: (d: number) => d > 60 },
  ].map((b) => {
    const g = withDur.filter((v) => b.test(v.durationSec!));
    return { label: b.label, n: g.length, medianViews: g.length >= MIN_GROUP ? median(g.map((v) => v.views)) : null };
  });

  const hookSrc = videos.map((v) => ({ v, type: v.hookText || v.caption ? classifyHook(v.hookText ?? v.caption) : null }));
  if (hookSrc.some((h) => h.v.hookText === undefined && h.type)) limitations.push('текст первых секунд источником не отдаётся — тип хука оценён по началу подписи');
  const hookGroups = new Map<HookType, number[]>();
  for (const h of hookSrc) if (h.type) hookGroups.set(h.type, [...(hookGroups.get(h.type) ?? []), h.v.views]);
  const hooks = [...hookGroups].map(([type, vs]) => ({ type, n: vs.length, medianViews: vs.length >= MIN_GROUP ? median(vs) : null })).sort((a, b) => b.n - a.n);

  const fmtGroups = new Map<string, number[]>();
  for (const v of videos) fmtGroups.set(guessFormat(v), [...(fmtGroups.get(guessFormat(v)) ?? []), v.views]);
  const formats = [...fmtGroups].map(([format, vs]) => ({ format, n: vs.length, medianViews: vs.length >= MIN_GROUP ? median(vs) : null })).sort((a, b) => b.n - a.n);

  const termCount = new Map<string, number>();
  for (const v of videos) {
    const terms = new Set([...v.hashtags.map((h) => h.toLowerCase()), ...v.caption.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 4 && !STOP.has(w))]);
    for (const t of terms) termCount.set(t, (termCount.get(t) ?? 0) + 1);
  }
  const topTerms = [...termCount].filter(([, n]) => n >= MIN_GROUP).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([term, n]) => ({ term, n }));

  const topVideos = [...videos]
    .sort((a, b) => b.views - a.views)
    .slice(0, 5)
    .map((v) => ({ author: v.author, ...(v.url ? { url: v.url } : {}), views: v.views, engagementRate: v.views > 0 ? round((v.likes + v.comments) / v.views) : null, durationSec: v.durationSec !== undefined ? round(v.durationSec, 1) : null, hookType: v.hookText || v.caption ? classifyHook(v.hookText ?? v.caption) : null }));

  return {
    n: videos.length,
    authors: new Set(videos.map((v) => v.author)).size,
    period: dates.length ? { from: dates[0]!.slice(0, 10), to: dates.at(-1)!.slice(0, 10) } : null,
    views: { median: median(views)!, p75: quantile(views, 0.75), max: Math.max(...views) },
    engagementRate: er.length ? { median: round(median(er)!) } : null,
    duration: { median: withDur.length ? round(median(withDur.map((v) => v.durationSec!))!, 1) : null, buckets },
    hooks,
    formats,
    topTerms,
    topVideos,
    limitations,
  };
}

/** Короткое текстовое описание фактов — для запроса к ИИ и для отчёта (каждая строка — проверяемый факт). */
export function factsDigest(f: CompetitorFacts): string[] {
  if (!f.n) return [];
  const out = [`Выборка Trendsee: ${f.n} роликов, ${f.authors} авторов${f.period ? `, ${f.period.from} — ${f.period.to}` : ''}.`];
  if (f.views) out.push(`Просмотры: медиана ${Math.round(f.views.median)}, 75-й процентиль ${Math.round(f.views.p75)}, максимум ${f.views.max}.`);
  if (f.engagementRate) out.push(`Вовлечённость (лайки + комментарии к просмотрам): медиана ${f.engagementRate.median}.`);
  if (f.duration.median !== null) out.push(`Продолжительность: медиана ${f.duration.median} с.`);
  for (const b of f.duration.buckets) if (b.medianViews !== null) out.push(`Длительность ${b.label}: ${b.n} роликов, медиана просмотров ${Math.round(b.medianViews)}.`);
  for (const h of f.hooks) if (h.medianViews !== null) out.push(`Хук «${h.type}»: ${h.n} роликов, медиана просмотров ${Math.round(h.medianViews)}.`);
  for (const x of f.formats) if (x.medianViews !== null && x.format !== 'не определён') out.push(`Формат «${x.format}»: ${x.n} роликов, медиана просмотров ${Math.round(x.medianViews)}.`);
  if (f.topTerms.length) out.push(`Частые термины: ${f.topTerms.map((t) => `${t.term} (${t.n})`).join(', ')}.`);
  return out;
}

/** Числа из текста (для защиты от выдуманной статистики). */
export const numbersIn = (s: string): string[] => [...s.matchAll(/\d[\d\s.,]*\d|\d/g)].map((m) => m[0].replace(/[\s,]/g, '').replace(/\.$/, ''));

/**
 * Гипотеза не должна содержать чисел, которых нет в проверяемых фактах: так ИИ не может «придумать» статистику
 * конкурентов. Допускаются малые числа (≤ 10: «3 шага», «5 минут» — это формулировка, а не статистика).
 */
export function guardHypotheses<T extends { text: string }>(hyps: T[], factText: string): { kept: T[]; dropped: T[] } {
  const allowed = new Set(numbersIn(factText));
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const h of hyps) {
    const bad = numbersIn(h.text).some((n) => !allowed.has(n) && !(Number(n) <= 10 && !n.includes('.')));
    (bad ? dropped : kept).push(h);
  }
  return { kept, dropped };
}
