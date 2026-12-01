import { openAsBlob, statSync } from 'node:fs';
import type { Env } from '../config/env.js';
import type { Ledger } from '../core/ledger.js';
import { redact, registerSecret } from '../core/redact.js';
import type { Platform } from '../core/publishing.js';

/**
 * CF-04: публикация роликов и статистика через официальные API площадок.
 *
 * YouTube Data API v3: resumable upload (videos.insert, ≈1600 единиц квоты из 10 000 в сутки), статистика —
 * videos.list (statistics) и YouTube Analytics API (отчёт по видео; данные приходят с задержкой 24–72 ч).
 * Instagram Graph API: Reels через resumable upload на rupload.facebook.com (без публичной ссылки на файл),
 * ожидание обработки контейнера, media_publish, permalink; статистика — /{media}/insights (только Reels-метрики,
 * которые API действительно вернул). Ограничения площадок не обходятся: при отказе API — честная ошибка.
 *
 * Ошибки делятся на два вида:
 *  - definite — публикации точно нет (отказ до загрузки/публикации): можно повторить вручную;
 *  - uncertain — запрос мог дойти (тайм-аут или обрыв после отправки): автоматического повтора НЕТ (защита от дублей).
 */

export class PublishError extends Error {
  constructor(
    message: string,
    readonly kind: 'definite' | 'uncertain',
  ) {
    super(message);
  }
}

export interface PublishInput {
  file: string;
  title: string;
  caption: string;
  tags: string[];
}

export interface PublishOutput {
  externalId: string;
  url: string;
  /** Предупреждение площадки (например, YouTube оставил видео приватным). */
  warning?: string;
}

export interface StatsOutput {
  /** Только показатели, которые API реально вернул. */
  metrics: Record<string, number>;
  /** Показатели, которые API не отдал, и почему. */
  unavailable: string[];
}

export interface PlatformPublisher {
  readonly platform: Platform;
  publish(input: PublishInput): Promise<PublishOutput>;
  stats(externalId: string, publishedAt: string): Promise<StatsOutput>;
}

export type FetchFn = typeof fetch;

async function call(fetchFn: FetchFn, url: string, init: RequestInit, timeoutMs: number, label: string, stage: 'before' | 'after'): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: ctl.signal });
  } catch (e) {
    // до отправки данных (или для чтения) — точно ничего не создано; после — неизвестно
    throw new PublishError(`${label}: ${redact(String((e as Error).message ?? e)).slice(0, 160)}`, stage === 'before' ? 'definite' : 'uncertain');
  } finally {
    clearTimeout(timer);
  }
}

async function jsonOrThrow<T>(res: Response, label: string, kind: 'definite' | 'uncertain'): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new PublishError(`${label}: HTTP ${res.status} ${redact(text).slice(0, 240)}`, res.status >= 500 ? kind : 'definite');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PublishError(`${label}: нечитаемый ответ`, kind);
  }
}

// ---------------------------------------------------------------- YouTube

export const YT_STAT_METRICS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'likes', 'comments', 'shares', 'subscribersGained'] as const;

export class YouTubePublisher implements PlatformPublisher {
  readonly platform = 'youtube' as const;
  constructor(
    private readonly env: Env,
    private readonly accessToken: () => Promise<string>,
    private readonly fetchFn: FetchFn = fetch,
    private readonly ledger?: Ledger,
  ) {}

  async publish(input: PublishInput): Promise<PublishOutput> {
    const at = await this.accessToken().catch((e: unknown) => {
      throw new PublishError(`YouTube: авторизация — ${redact(String((e as Error).message)).slice(0, 160)}`, 'definite');
    });
    registerSecret(at);
    const size = statSync(input.file).size;
    const meta = {
      snippet: { title: input.title.slice(0, 100), description: input.caption.slice(0, 5000), tags: input.tags.map((t) => t.replace(/^#/, '')).slice(0, 15), categoryId: this.env.YOUTUBE_CATEGORY_ID, defaultLanguage: 'ru' },
      status: { privacyStatus: this.env.YOUTUBE_PRIVACY, selfDeclaredMadeForKids: false },
    };
    // 1) сессия загрузки: ещё ничего не создано
    const init = await call(
      this.fetchFn,
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      { method: 'POST', headers: { Authorization: `Bearer ${at}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(size) }, body: JSON.stringify(meta) },
      60_000,
      'YouTube: сессия загрузки',
      'before',
    );
    if (!init.ok) await jsonOrThrow(init, 'YouTube: сессия загрузки', 'definite');
    const location = init.headers.get('location');
    if (!location) throw new PublishError('YouTube: нет адреса загрузки в ответе', 'definite');
    // 2) сам файл: после отправки видео может появиться на канале даже при обрыве
    const put = await call(this.fetchFn, location, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: await openAsBlob(input.file) }, this.env.TELEGRAM_UPLOAD_TIMEOUT_MS, 'YouTube: загрузка файла', 'after');
    const v = await jsonOrThrow<{ id: string; status?: { privacyStatus?: string; uploadStatus?: string } }>(put, 'YouTube: загрузка файла', 'uncertain');
    this.ledger?.record({ provider: 'youtube', operation: 'youtube.videos.insert', status: 'ok', paid: false, estimatedCostRub: 0, videoId: v.id });
    const out: PublishOutput = { externalId: v.id, url: `https://youtube.com/shorts/${v.id}` };
    if (this.env.YOUTUBE_PRIVACY === 'public' && v.status?.privacyStatus && v.status.privacyStatus !== 'public') {
      out.warning = `YouTube оставил видео «${v.status.privacyStatus}» (проект API без аудита Google публикует только приватно)`;
    }
    return out;
  }

  async stats(id: string, publishedAt: string): Promise<StatsOutput> {
    const at = await this.accessToken();
    const metrics: Record<string, number> = {};
    const unavailable: string[] = [];
    const get = async <T>(url: string, label: string) => jsonOrThrow<T>(await call(this.fetchFn, url, { headers: { Authorization: `Bearer ${at}` } }, this.env.HTTP_TIMEOUT_MS, label, 'before'), label, 'definite');
    const v = await get<{ items?: { statistics?: Record<string, string> }[] }>(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(id)}`, 'YouTube: videos.list');
    const st = v.items?.[0]?.statistics;
    if (!st) unavailable.push('статистика видео: видео не найдено или недоступно');
    else for (const [k, name] of [['viewCount', 'views'], ['likeCount', 'likes'], ['commentCount', 'comments']] as const) if (st[k] !== undefined) metrics[name] = Number(st[k]);
    // Analytics: удержание и досмотры (если данные уже готовы)
    try {
      const q = new URLSearchParams({ ids: 'channel==MINE', startDate: publishedAt.slice(0, 10), endDate: new Date().toISOString().slice(0, 10), metrics: YT_STAT_METRICS.join(','), filters: `video==${id}` });
      const a = await get<{ columnHeaders?: { name: string }[]; rows?: number[][] }>(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, 'YouTube Analytics');
      const row = a.rows?.[0];
      if (!row) unavailable.push('YouTube Analytics: данных ещё нет (задержка до 72 ч)');
      else
        (a.columnHeaders ?? []).forEach((h, i) => {
          if (typeof row[i] === 'number' && !(h.name in metrics && ['views', 'likes', 'comments'].includes(h.name))) metrics[h.name] = row[i]!;
        });
    } catch (e) {
      unavailable.push(`YouTube Analytics: ${(e as Error).message.slice(0, 120)}`);
    }
    return { metrics, unavailable };
  }
}

// ---------------------------------------------------------------- Instagram

/** Метрики Reels в Instagram Graph API (актуальные; устаревшие plays/impressions не запрашиваются). */
export const IG_REELS_METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions', 'ig_reels_avg_watch_time'] as const;

export class InstagramPublisher implements PlatformPublisher {
  readonly platform = 'instagram' as const;
  constructor(
    private readonly env: Env,
    private readonly fetchFn: FetchFn = fetch,
    private readonly ledger?: Ledger,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    registerSecret(env.INSTAGRAM_ACCESS_TOKEN);
  }

  private base() {
    return `https://graph.facebook.com/${this.env.META_GRAPH_API_VERSION}`;
  }

  private token(): string {
    if (!this.env.INSTAGRAM_ACCESS_TOKEN) throw new PublishError('Instagram: не задан INSTAGRAM_ACCESS_TOKEN', 'definite');
    return this.env.INSTAGRAM_ACCESS_TOKEN;
  }

  async publish(input: PublishInput): Promise<PublishOutput> {
    const tk = this.token();
    const auth = { Authorization: `Bearer ${tk}` };
    const size = statSync(input.file).size;
    const ig = encodeURIComponent(this.env.INSTAGRAM_ACCOUNT_ID);
    // 1) контейнер Reels (resumable): публикации ещё нет
    const c = await jsonOrThrow<{ id: string; uri?: string }>(
      await call(this.fetchFn, `${this.base()}/${ig}/media`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ media_type: 'REELS', upload_type: 'resumable', caption: input.caption.slice(0, 2200), share_to_feed: true }) }, this.env.HTTP_TIMEOUT_MS, 'Instagram: контейнер', 'before'),
      'Instagram: контейнер',
      'definite',
    );
    const uri = c.uri ?? `https://rupload.facebook.com/ig-api-upload/${this.env.META_GRAPH_API_VERSION}/${c.id}`;
    // 2) файл в контейнер: всё ещё не опубликовано (публикует только media_publish)
    const up = await call(this.fetchFn, uri, { method: 'POST', headers: { Authorization: `OAuth ${tk}`, offset: '0', file_size: String(size) }, body: await openAsBlob(input.file) }, this.env.TELEGRAM_UPLOAD_TIMEOUT_MS, 'Instagram: загрузка файла', 'before');
    await jsonOrThrow(up, 'Instagram: загрузка файла', 'definite');
    // 3) ожидание обработки
    const deadline = Date.now() + this.env.INSTAGRAM_PROCESS_TIMEOUT_SEC * 1000;
    for (;;) {
      const s = await jsonOrThrow<{ status_code?: string; status?: string }>(await call(this.fetchFn, `${this.base()}/${c.id}?fields=status_code,status`, { headers: auth }, this.env.HTTP_TIMEOUT_MS, 'Instagram: статус', 'before'), 'Instagram: статус', 'definite');
      if (s.status_code === 'FINISHED') break;
      if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new PublishError(`Instagram отклонил видео: ${s.status ?? s.status_code}`, 'definite');
      if (Date.now() > deadline) throw new PublishError('Instagram: обработка видео не завершилась вовремя', 'definite');
      await this.sleep(5000);
    }
    // 4) публикация: после отправки запроса пост может появиться даже при обрыве
    const pub = await jsonOrThrow<{ id: string }>(
      await call(this.fetchFn, `${this.base()}/${ig}/media_publish`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ creation_id: c.id }) }, this.env.HTTP_TIMEOUT_MS, 'Instagram: публикация', 'after'),
      'Instagram: публикация',
      'uncertain',
    );
    this.ledger?.record({ provider: 'instagram', operation: 'instagram.media_publish', status: 'ok', paid: false, estimatedCostRub: 0, videoId: pub.id });
    let url = `https://www.instagram.com/${this.env.INSTAGRAM_EXPECTED_USERNAME}/`;
    try {
      const m = await jsonOrThrow<{ permalink?: string }>(await call(this.fetchFn, `${this.base()}/${pub.id}?fields=permalink`, { headers: auth }, this.env.HTTP_TIMEOUT_MS, 'Instagram: ссылка', 'before'), 'Instagram: ссылка', 'definite');
      if (m.permalink) url = m.permalink;
    } catch {
      /* ссылка на профиль вместо поста — публикация уже состоялась */
    }
    return { externalId: pub.id, url };
  }

  async stats(id: string): Promise<StatsOutput> {
    const tk = this.token();
    const metrics: Record<string, number> = {};
    const unavailable: string[] = [];
    const fetchMetrics = async (list: readonly string[]) => {
      const r = await call(this.fetchFn, `${this.base()}/${encodeURIComponent(id)}/insights?metric=${list.join(',')}`, { headers: { Authorization: `Bearer ${tk}` } }, this.env.HTTP_TIMEOUT_MS, 'Instagram: insights', 'before');
      return jsonOrThrow<{ data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>(r, 'Instagram: insights', 'definite');
    };
    const take = (d: Awaited<ReturnType<typeof fetchMetrics>>) => {
      for (const m of d.data ?? []) {
        const v = m.total_value?.value ?? m.values?.[0]?.value;
        if (typeof v === 'number') metrics[m.name] = v;
      }
    };
    try {
      take(await fetchMetrics(IG_REELS_METRICS));
    } catch {
      // одна неподдерживаемая метрика ломает весь запрос — запрашиваем по одной и честно отмечаем недоступные
      for (const m of IG_REELS_METRICS) {
        try {
          take(await fetchMetrics([m]));
        } catch (e) {
          unavailable.push(`${m}: ${(e as Error).message.replace(/^Instagram: insights: /, '').slice(0, 80)}`);
        }
      }
    }
    for (const m of IG_REELS_METRICS) if (!(m in metrics) && !unavailable.some((u) => u.startsWith(`${m}:`))) unavailable.push(`${m}: API не вернул значение`);
    return { metrics, unavailable };
  }
}
