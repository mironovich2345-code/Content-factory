import type { Env } from '../config/env.js';
import type { KbFile, NewsItem } from '../autopilot/types.js';
import { AGENDA_QUERIES } from '../editorial/agenda.js';

/**
 * Периодические новостные исследования (CF-05.1). Tavily используется не ежедневно: «Повестка» (инфоповоды) и проверка
 * внешних фактов обновляются раз в NEWS_EVERY_DAYS дней по небольшому набору запросов; результаты кешируются, и пока кеш
 * свеж, повторных запросов нет. Нет свежих новостей — выпускается практический контент из резерва.
 */
export const NEWS_KEEP_DAYS = 14;

export function newsQueries(env: Env): string[] {
  return env.EDITORIAL_AGENDA_SHARE > 0 ? AGENDA_QUERIES.slice(0, Math.max(1, env.NEWS_QUERIES_PER_RUN)) : [];
}

/** Пора ли обновлять новости: кеш пуст, устарел или запросы выключены (тогда никогда). */
export function newsDue(kb: KbFile, now: Date, env: Env): { due: boolean; reason: string } {
  if (!newsQueries(env).length) return { due: false, reason: 'инфоповоды выключены (EDITORIAL_AGENDA_SHARE=0)' };
  const last = kb.news?.lastRunAt ? Date.parse(kb.news.lastRunAt) : 0;
  if (!last) return { due: true, reason: 'новости ещё не собирались' };
  const age = (now.getTime() - last) / 86_400_000;
  return age >= env.NEWS_EVERY_DAYS ? { due: true, reason: `кеш новостей старше ${env.NEWS_EVERY_DAYS} дн.` } : { due: false, reason: `кеш новостей свеж (${age.toFixed(1)} дн. из ${env.NEWS_EVERY_DAYS}) — поиск не выполняется` };
}

/** Сохраняет результаты в кеш (дедупликация по адресу, не старше NEWS_KEEP_DAYS, не больше 60 записей). */
export function storeNews(kb: KbFile, items: { url: string; title: string; content: string; published_date?: string }[], now: Date): number {
  const at = now.toISOString();
  const cache = (kb.news ??= { items: [] });
  const known = new Set(cache.items.map((i) => i.url));
  let added = 0;
  for (const r of items) {
    if (known.has(r.url)) continue;
    cache.items.push({ url: r.url, title: r.title.slice(0, 200), date: r.published_date ?? at.slice(0, 10), content: r.content.slice(0, 700), at });
    known.add(r.url);
    added++;
  }
  const keep = now.getTime() - NEWS_KEEP_DAYS * 86_400_000;
  cache.items = cache.items.filter((i) => Date.parse(i.at) >= keep).slice(-60);
  cache.lastRunAt = at;
  return added;
}

/** Адреса проверенных источников из кеша (для проверки фактов сценария). */
export const cachedUrls = (kb: KbFile): string[] => (kb.news?.items ?? []).map((i: NewsItem) => i.url);
