import type { StatPoint } from '../publish/queue.js';
import type { Publication } from '../publish/queue.js';
import { CATEGORY_LABEL, type Category, HOOK_LABEL, type HookType, type KbFile, type MetricMap, type Recommendation, type Strategy, type StrategyChange, type VideoRecord, type VideoTraits } from './types.js';

/**
 * Анализатор собственных публикаций (CF-05).
 *
 * Каждому ролику присваиваются характеристики (тема, хук, продолжительность, визуальный формат, CTA, версия стратегии,
 * слот эксперимента). Они сопоставляются с метриками, которые РЕАЛЬНО вернули API площадок (просмотры, удержание, реакции,
 * подписки; конверсии — только если данные есть). Правила осторожности:
 *  - вывод по группе — только при n ≥ minSample роликов в группе и в остальных; по одному ролику выводов нет;
 *  - это корреляции, а не причины — так и формулируется;
 *  - изменение стратегии применяется автоматически только для «устойчивых» выводов (n ≥ 2×minSample и согласие точек
 *    24 ч и 72 ч), всё остальное остаётся рекомендацией; каждое изменение пишется в историю с доказательствами.
 */

export const durationBucket = (sec: number): string => (sec < 35 ? 'до 35 с' : sec < 50 ? '35–50 с' : sec <= 60 ? '50–60 с' : 'больше 60 с');

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Собирает метрики публикаций в записи роликов (по площадкам и точкам). Возвращает, сколько записей изменилось. */
export function syncStats(kb: KbFile, pubs: Publication[]): number {
  let changed = 0;
  for (const p of pubs) {
    const v = kb.videos[p.projectId];
    if (!v || p.status !== 'published') continue;
    if (p.publishedAt && v.publishedAt !== p.publishedAt && !v.publishedAt) {
      v.publishedAt = p.publishedAt;
      changed++;
    }
    for (const [point, rec] of Object.entries(p.stats ?? {}) as [StatPoint, { metrics: MetricMap }][]) {
      if (!rec || !Object.keys(rec.metrics).length) continue;
      const by = ((v.stats[p.platform] ??= {}) as Partial<Record<StatPoint, MetricMap>>);
      if (JSON.stringify(by[point]) !== JSON.stringify(rec.metrics)) {
        by[point] = rec.metrics;
        changed++;
      }
    }
  }
  return changed;
}

/** Индекс эффективности: просмотры ролика на точке / медиана просмотров своих роликов на этой площадке и точке. */
export function performanceIndex(videos: VideoRecord[], platform: 'youtube' | 'instagram', point: StatPoint): Map<string, number> {
  const rows = videos.map((v) => ({ id: v.projectId, views: v.stats[platform]?.[point]?.views })).filter((r): r is { id: string; views: number } => typeof r.views === 'number');
  const out = new Map<string, number>();
  if (rows.length < 2) return out;
  const med = median(rows.map((r) => r.views));
  if (med <= 0) return out;
  for (const r of rows) out.set(r.id, r.views / med);
  return out;
}

/** Метрики ролика на последней доступной точке (максимум по площадкам для объёмных, среднее — для долей). */
function latestMetrics(v: VideoRecord): MetricMap {
  const out: Record<string, number[]> = {};
  for (const by of Object.values(v.stats)) {
    for (const pt of ['d7', 'h72', 'h24'] as const) {
      const m = by?.[pt];
      if (!m) continue;
      for (const [k, x] of Object.entries(m)) (out[k] ??= []).push(x);
      break;
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, xs]) => [k, xs.reduce((a, b) => a + b, 0) / xs.length]));
}

/**
 * Вторичные показатели группы против остальных — только те, что РЕАЛЬНО пришли из API и есть минимум у minSample роликов
 * с каждой стороны: вовлечённость (реакции / просмотры), удержание, подписки. Конверсий API площадок не отдают —
 * их в выводах нет (пока не подключены данные ChatPlace).
 */
export function secondaryText(group: VideoRecord[], rest: VideoRecord[], minSample: number): string[] {
  const g = group.map(latestMetrics);
  const r = rest.map(latestMetrics);
  const eng = (m: MetricMap) => (m.views && m.views > 0 ? ((m.likes ?? 0) + (m.comments ?? 0) + (m.shares ?? 0) + (m.saved ?? 0)) / m.views : undefined);
  const out: string[] = [];
  const cmp = (label: string, f: (m: MetricMap) => number | undefined, fmt: (x: number) => string) => {
    const a = g.map(f).filter((x): x is number => x !== undefined);
    const b = r.map(f).filter((x): x is number => x !== undefined);
    if (a.length >= minSample && b.length >= minSample) out.push(`${label} ${fmt(median(a))} против ${fmt(median(b))}`);
  };
  cmp('вовлечённость', eng, (x) => `${Math.round(x * 1000) / 10}%`);
  cmp('удержание (YouTube)', (m) => m.averageViewPercentage, (x) => `${Math.round(x)}%`);
  cmp('подписки на ролик', (m) => m.subscribersGained, (x) => `${Math.round(x * 10) / 10}`);
  return out;
}

type Dim = Recommendation['dimension'];
const dimValue = (t: VideoTraits, d: Dim): string => (d === 'category' ? t.category : d === 'hookType' ? t.hookType : d === 'duration' ? durationBucket(t.durationSec) : d === 'visualFormat' ? t.visualFormat : d === 'cta' ? t.cta : String(t.slot));
const DIMS: Dim[] = ['category', 'hookType', 'duration', 'visualFormat', 'cta', 'slot'];

export function valueLabel(d: Dim, v: string): string {
  if (d === 'category') return CATEGORY_LABEL[v as Category] ?? v;
  if (d === 'hookType') return HOOK_LABEL[v as HookType] ?? v;
  return v;
}
const DIM_LABEL: Record<Dim, string> = { category: 'категория', hookType: 'тип хука', duration: 'продолжительность', visualFormat: 'визуальный формат', cta: 'CTA', slot: 'слот эксперимента' };

export interface OwnAnalysis {
  /** Ролики, по которым есть хотя бы одна точка статистики. */
  videosWithData: number;
  minSample: number;
  /** Достаточно ли данных для любых выводов. */
  enough: boolean;
  recommendations: Omit<Recommendation, 'id' | 'at'>[];
  /** Что мешает выводам (для честного отчёта). */
  notes: string[];
}

const POINTS: StatPoint[] = ['h24', 'h72', 'd7'];

/** Сопоставление характеристик с результатами. Выводы только при достаточной выборке. */
export function analyzeOwn(kb: KbFile, minSample: number): OwnAnalysis {
  const all = Object.values(kb.videos);
  const withData = all.filter((v) => Object.values(v.stats).some((by) => Object.keys(by ?? {}).length));
  const notes: string[] = [];
  if (withData.length < minSample * 2) {
    notes.push(`роликов с данными ${withData.length}; для выводов нужно не меньше ${minSample * 2} (по ${minSample} в сравниваемых группах) — действует первоначальная стратегия`);
    return { videosWithData: withData.length, minSample, enough: false, recommendations: [], notes };
  }
  const recs: OwnAnalysis['recommendations'] = [];
  // индекс по каждой площадке и точке; ролик оценивается средним индексом по доступным (площадка, точка)
  const idx = new Map<string, Record<string, number[]>>();
  const perPoint: Record<string, Map<string, number>> = {};
  for (const pl of ['youtube', 'instagram'] as const) for (const pt of POINTS) perPoint[`${pl}:${pt}`] = performanceIndex(withData, pl, pt);
  for (const v of withData) {
    const byPoint: Record<string, number[]> = {};
    for (const [k, m] of Object.entries(perPoint)) {
      const i = m.get(v.projectId);
      if (i !== undefined) (byPoint[k.split(':')[1]!] ??= []).push(i);
    }
    idx.set(v.projectId, byPoint);
  }
  const score = (v: VideoRecord, pt?: StatPoint): number | undefined => {
    const byPoint = idx.get(v.projectId) ?? {};
    const xs = pt ? (byPoint[pt] ?? []) : Object.values(byPoint).flat();
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined;
  };
  for (const d of DIMS) {
    const groups = new Map<string, VideoRecord[]>();
    for (const v of withData) groups.set(dimValue(v.traits, d), [...(groups.get(dimValue(v.traits, d)) ?? []), v]);
    if (groups.size < 2) continue;
    for (const [value, g] of groups) {
      const rest = withData.filter((v) => !g.includes(v));
      const gs = g.map((v) => score(v)).filter((x): x is number => x !== undefined);
      const rs = rest.map((v) => score(v)).filter((x): x is number => x !== undefined);
      if (gs.length < minSample || rs.length < minSample) continue;
      const ratio = median(gs) / Math.max(1e-9, median(rs));
      const action = ratio >= 1.25 ? 'increase' : ratio <= 0.8 ? 'decrease' : undefined;
      if (!action) continue;
      // согласие точек: на 24 ч и 72 ч направление одно и то же
      const agree = (['h24', 'h72'] as const).every((pt) => {
        const a = g.map((v) => score(v, pt)).filter((x): x is number => x !== undefined);
        const b = rest.map((v) => score(v, pt)).filter((x): x is number => x !== undefined);
        if (a.length < minSample || b.length < minSample) return false;
        const r = median(a) / Math.max(1e-9, median(b));
        return action === 'increase' ? r > 1.1 : r < 0.9;
      });
      const stable = gs.length >= 2 * minSample && agree;
      recs.push({
        dimension: d,
        value,
        action,
        strength: stable ? 'stable' : 'preliminary',
        ratio: Math.round(ratio * 100) / 100,
        n: gs.length,
        text: `${DIM_LABEL[d]} «${valueLabel(d, value)}»: просмотры ${action === 'increase' ? 'выше' : 'ниже'} медианы остальных роликов в ${Math.round(ratio * 100) / 100} раза по ${gs.length} роликам (${stable ? 'устойчиво' : 'предварительно'})${(() => {
          const sec = secondaryText(g, rest, minSample);
          return sec.length ? `; ${sec.join('; ')}` : '';
        })()}. Это связь, а не доказанная причина.`,
      });
    }
  }
  if (!recs.length) notes.push('при достаточной выборке заметных различий между группами не найдено');
  notes.push('данных о конверсиях нет: API площадок их не отдают (подключение данных ChatPlace — отдельный этап)');
  return { videosWithData: withData.length, minSample, enough: true, recommendations: recs, notes };
}

/**
 * Применение устойчивых выводов к стратегии: веса категорий ±10 % (в пределах 0,6–1,4), порядок проверенных типов хуков.
 * Если устойчивых выводов нет — стратегия не меняется и версия не растёт. Возвращает запись истории (или undefined).
 */
export function applyStable(strategy: Strategy, recs: OwnAnalysis['recommendations'], now: string): { strategy: Strategy; change?: StrategyChange } {
  const stable = recs.filter((r) => r.strength === 'stable');
  if (!stable.length) return { strategy };
  const next: Strategy = structuredClone(strategy);
  const evidence: string[] = [];
  for (const r of stable) {
    if (r.dimension === 'category') {
      const w = next.categoryWeights[r.value as Category];
      if (w !== undefined) next.categoryWeights[r.value as Category] = Math.round(Math.min(1.4, Math.max(0.6, w * (r.action === 'increase' ? 1.1 : 0.9))) * 100) / 100;
    } else if (r.dimension === 'hookType') {
      const h = r.value as HookType;
      const without = next.provenHookTypes.filter((x) => x !== h);
      next.provenHookTypes = r.action === 'increase' ? [h, ...without].slice(0, 3) : without.length ? without : next.provenHookTypes;
    } else if (r.dimension === 'visualFormat' && r.action === 'increase') {
      next.provenFormats = [r.value, ...next.provenFormats.filter((f) => f !== r.value)].slice(0, 3);
    } else continue;
    evidence.push(r.text);
  }
  if (!evidence.length) return { strategy };
  next.version = strategy.version + 1;
  next.createdAt = now;
  next.notes = [`v${next.version}: скорректировано по устойчивым выводам (${evidence.length}).`, ...strategy.notes].slice(0, 6);
  return { strategy: next, change: { at: now, from: strategy.version, to: next.version, reason: 'устойчивые выводы по собственным публикациям', evidence, auto: true } };
}
