import { existsSync, readFileSync } from 'node:fs';
import type { Env } from '../config/env.js';
import { redact, registerSecret } from '../core/redact.js';

/**
 * Trendsee — источник популярных роликов конкурентов (CF-05).
 *
 * ВАЖНО: публичной документации API Trendsee и интеграции Growth Club в доступных репозиториях найти не удалось,
 * поэтому контракт НЕ выдуман: адрес, путь и ключ задаются настройками (TRENDSEE_API_URL, TRENDSEE_VIDEOS_PATH,
 * TRENDSEE_API_KEY, TRENDSEE_AUTH_HEADER), а ответ приводится к единому виду терпимым разборщиком (имена полей
 * views / view_count / plays и т. д.). Бесплатная альтернатива — JSON-выгрузка Trendsee на Volume (TRENDSEE_IMPORT_FILE).
 *
 * Правила: цена запроса неизвестна → платный запрос не выполняется (неизвестное ≠ 0); любая недоступность —
 * не ошибка цикла, а явное ограничение в отчёте; статистика конкурентов берётся ТОЛЬКО из ответа источника.
 */

export interface CompetitorVideo {
  id: string;
  platform: string;
  author: string;
  url?: string;
  views: number;
  likes: number;
  comments: number;
  shares?: number;
  durationSec?: number;
  publishedAt?: string;
  caption: string;
  /** Текст первых секунд (если источник его отдаёт); иначе хук оценивается по началу подписи. */
  hookText?: string;
  hashtags: string[];
}

export interface TrendseeStatus {
  state: 'ok' | 'unavailable' | 'degraded' | 'empty';
  source: 'api' | 'import' | 'none';
  reason?: string;
  n: number;
  costRub: number;
  fetchedAt: string;
  requests: number;
}

const num = (...v: unknown[]): number | undefined => {
  for (const x of v) {
    const n = typeof x === 'string' ? Number(x.replace(/\s/g, '')) : x;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
};
const str = (...v: unknown[]): string | undefined => v.find((x): x is string => typeof x === 'string' && x.trim().length > 0)?.trim();
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Приведение одной записи ответа к единому виду; запись без просмотров или автора отбрасывается. */
export function normalizeVideo(raw: unknown): CompetitorVideo | undefined {
  const r = rec(raw);
  const owner = rec(r.owner ?? r.author_info ?? r.channel);
  const views = num(r.views, r.view_count, r.viewCount, r.plays, r.play_count, r.video_view_count);
  const author = str(r.author, r.username, r.author_name, r.channel_title, owner.username, owner.name);
  if (views === undefined || !author) return undefined;
  const caption = str(r.caption, r.text, r.description, r.title) ?? '';
  const ms = num(r.duration_ms, r.durationMs);
  const durationSec = ms !== undefined ? ms / 1000 : num(r.duration, r.duration_sec, r.durationSec, r.video_duration, r.length);
  const tags = Array.isArray(r.hashtags) ? (r.hashtags as unknown[]).filter((x): x is string => typeof x === 'string') : [...caption.matchAll(/#[\p{L}\p{N}_]+/gu)].map((m) => m[0]);
  const id = str(r.id, r.video_id, r.code, r.shortcode, r.pk) ?? `${author}:${views}:${caption.slice(0, 12)}`;
  return {
    id,
    platform: str(r.platform, r.network) ?? 'instagram',
    author,
    ...(str(r.url, r.permalink, r.link) ? { url: str(r.url, r.permalink, r.link) } : {}),
    views,
    likes: num(r.likes, r.like_count, r.likeCount) ?? 0,
    comments: num(r.comments, r.comment_count, r.commentCount) ?? 0,
    ...(num(r.shares, r.share_count) !== undefined ? { shares: num(r.shares, r.share_count) } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(str(r.published_at, r.publishedAt, r.created_at, r.taken_at, r.date) ? { publishedAt: str(r.published_at, r.publishedAt, r.created_at, r.taken_at, r.date) } : {}),
    caption,
    ...(str(r.first_seconds_text, r.hook, r.hook_text, r.transcript_start) ? { hookText: str(r.first_seconds_text, r.hook, r.hook_text, r.transcript_start) } : {}),
    hashtags: tags,
  };
}

export function extractItems(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const b = rec(body);
  for (const k of ['items', 'data', 'videos', 'results', 'reels']) if (Array.isArray(b[k])) return b[k] as unknown[];
  return [];
}

export interface TrendseeBudget {
  remainingRub(): number;
  spend(rub: number): Promise<void>;
}

export class TrendseeClient {
  constructor(
    private readonly env: Env,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    registerSecret(env.TRENDSEE_API_KEY);
  }

  /** Стоимость одного прогона анализа, ₽: 0 для выгрузки, NaN — цена не задана (запрос не выполняется). */
  forecastRub(): { rub: number; mode: 'import' | 'api' | 'none'; note?: string } {
    if (this.env.TRENDSEE_IMPORT_FILE && existsSync(this.env.TRENDSEE_IMPORT_FILE)) return { rub: 0, mode: 'import', note: 'выгрузка Trendsee на Volume — бесплатно' };
    if (this.env.TRENDSEE_API_URL && this.env.TRENDSEE_API_KEY) {
      const price = this.env.TRENDSEE_PRICE_RUB_PER_REQUEST;
      return price === undefined ? { rub: 0, mode: 'api', note: 'цена запроса Trendsee не задана — API-запрос не выполняется' } : { rub: price, mode: 'api' };
    }
    return { rub: 0, mode: 'none', note: 'Trendsee не подключён (нет TRENDSEE_API_URL / TRENDSEE_API_KEY / выгрузки)' };
  }

  async fetchVideos(budget?: TrendseeBudget): Promise<{ videos: CompetitorVideo[]; status: TrendseeStatus }> {
    const at = this.now().toISOString();
    const status = (s: Partial<TrendseeStatus> & Pick<TrendseeStatus, 'state' | 'source'>): TrendseeStatus => ({ n: 0, costRub: 0, fetchedAt: at, requests: 0, ...s });
    const max = this.env.TRENDSEE_MAX_VIDEOS;
    try {
      if (this.env.TRENDSEE_IMPORT_FILE && existsSync(this.env.TRENDSEE_IMPORT_FILE)) {
        const items = extractItems(JSON.parse(readFileSync(this.env.TRENDSEE_IMPORT_FILE, 'utf8')));
        const videos = items.map(normalizeVideo).filter((v): v is CompetitorVideo => !!v).slice(0, max);
        if (!videos.length) return { videos, status: status({ state: 'empty', source: 'import', reason: 'в выгрузке Trendsee нет пригодных записей (нужны автор и просмотры)' }) };
        return { videos, status: status({ state: 'ok', source: 'import', n: videos.length }) };
      }
      if (!this.env.TRENDSEE_API_URL || !this.env.TRENDSEE_API_KEY) {
        return { videos: [], status: status({ state: 'unavailable', source: 'none', reason: 'Trendsee не подключён: нет адреса API/ключа и выгрузки' }) };
      }
      const price = this.env.TRENDSEE_PRICE_RUB_PER_REQUEST;
      if (price === undefined) {
        return { videos: [], status: status({ state: 'unavailable', source: 'api', reason: 'цена запроса Trendsee неизвестна (TRENDSEE_PRICE_RUB_PER_REQUEST) — неизвестная цена не считается нулевой, запрос не выполнялся' }) };
      }
      if (budget && price > budget.remainingRub() + 1e-9) {
        return { videos: [], status: status({ state: 'unavailable', source: 'api', reason: `для запроса Trendsee (${price} ₽) не хватает согласованной суммы` }) };
      }
      const q = new URLSearchParams();
      if (this.env.TRENDSEE_COMPETITORS) q.set('competitors', this.env.TRENDSEE_COMPETITORS);
      if (this.env.TRENDSEE_KEYWORDS) q.set('keywords', this.env.TRENDSEE_KEYWORDS);
      q.set('limit', String(max));
      const url = `${this.env.TRENDSEE_API_URL.replace(/\/$/, '')}${this.env.TRENDSEE_VIDEOS_PATH}?${q}`;
      const header = this.env.TRENDSEE_AUTH_HEADER;
      const key = this.env.TRENDSEE_API_KEY;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.env.HTTP_TIMEOUT_MS);
      let res: Response;
      try {
        res = await this.fetchFn(url, { headers: { Accept: 'application/json', [header]: header.toLowerCase() === 'authorization' ? `Bearer ${key}` : key }, signal: ctl.signal });
      } finally {
        clearTimeout(timer);
      }
      // запрос отправлен — стоимость засчитывается (даже при ошибке ответа: исход мог быть оплачен)
      await budget?.spend(price);
      if (!res.ok) return { videos: [], status: status({ state: 'degraded', source: 'api', requests: 1, costRub: price, reason: `Trendsee ответил HTTP ${res.status}` }) };
      const videos = extractItems(await res.json()).map(normalizeVideo).filter((v): v is CompetitorVideo => !!v).slice(0, max);
      if (!videos.length) return { videos, status: status({ state: 'empty', source: 'api', requests: 1, costRub: price, reason: 'Trendsee не вернул пригодных записей' }) };
      return { videos, status: status({ state: 'ok', source: 'api', requests: 1, costRub: price, n: videos.length }) };
    } catch (e) {
      return { videos: [], status: status({ state: 'degraded', source: this.env.TRENDSEE_IMPORT_FILE ? 'import' : 'api', reason: `Trendsee недоступен: ${redact(String((e as Error).message ?? e)).slice(0, 140)}` }) };
    }
  }
}
