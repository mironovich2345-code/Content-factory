import { videoReviewBlock } from '../qc/gate.js';
import { humanError, qt } from './ui.js';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import type { BotApp } from './handlers.js';
import type { BotStore } from './store.js';
import { esc, type Messenger, TelegramUploadError, type UploadDiagnostics } from './telegram.js';
import type { BotState, Project } from './types.js';

/**
 * Очередь доставки готовых видео (CF-03.2.2), отдельная от очереди производства.
 *
 * Пилот Railway (задача j7): рендер за 97 с прошёл, а sendVideo дважды упал по тайм-ауту 180 с и при этом держал
 * воркер рендера — следующие мультфильмы не делались. Теперь:
 *  - рендер только ставит видео в очередь доставки и сразу берётся за следующую задачу;
 *  - очередь доставки хранится на Volume (state.json → deliveries) и переживает перезапуск;
 *  - повторная отправка использует уже сохранённый MP4, рендер не запускается;
 *  - отказ Telegram (4xx, нет соединения) — сообщения точно нет: повтор с паузой, при ошибках файла/видео —
 *    резервная отправка документом (sendDocument);
 *  - неизвестный исход (тайм-аут, обрыв во время передачи, 5xx) НЕ считается неудачей: видео могло дойти, поэтому
 *    автоматического повтора нет (защита от дублей) — владелец получает кнопку «Получить готовое видео»;
 *  - устаревшая версия (сценарий изменён, видео заменено) не отправляется.
 */

export type DeliveryStatus = 'queued' | 'sending' | 'delivered' | 'failed' | 'unknown' | 'cancelled';

export const DELIVERY_LABEL: Record<DeliveryStatus, string> = {
  queued: '📦 Видео готово — в очереди отправки',
  sending: '📤 Отправляется',
  delivered: '✅ Доставлено',
  failed: '⚠️ Ошибка доставки',
  unknown: '❔ Результат отправки неизвестен — видео могло прийти',
  cancelled: '⚪ Не отправлено: версия устарела',
};

export interface Delivery {
  id: string;
  projectId: string;
  sha256: string;
  file: string;
  method: 'video' | 'document';
  status: DeliveryStatus;
  requestedBy: 'auto' | 'owner';
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  diag?: UploadDiagnostics;
  telegramFileId?: string;
  createdAt: string;
  updatedAt: string;
  history: { at: string; status: DeliveryStatus; note?: string }[];
}

/** Паузы между повторами после отказа Telegram (сообщения точно нет). */
export const DELIVERY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000];
/** Ошибки, при которых пробуем отправить файл документом (без обработки видео на стороне Telegram). */
const DOCUMENT_FALLBACK_RE = /file|video|too big|too large|entity|wrong|failed to|dimensions|duration|unsupported/i;

const deliveries = (s: BotState) => (s.deliveries ??= {});

export function setStatus(d: Delivery, status: DeliveryStatus, at: string, note?: string): void {
  d.status = status;
  d.updatedAt = at;
  d.history.push({ at, status, note });
  if (d.history.length > 30) d.history.splice(0, d.history.length - 30);
}

/** Последняя доставка текущего видео мультфильма. */
export function latestDelivery(s: Pick<BotState, 'deliveries'>, p: Project): Delivery | undefined {
  if (!p.video) return undefined;
  return Object.values(s.deliveries ?? {})
    .filter((d) => d.projectId === p.id && d.sha256 === p.video!.sha256)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || Number(b.id.slice(1)) - Number(a.id.slice(1)))[0];
}

/** Можно ли отправлять это видео (актуальная версия, не отклонено). */
export function deliverable(p: Project | undefined, sha256: string): string | undefined {
  if (!p?.video) return 'видео не найдено';
  if (p.supersededAt) return 'версия устарела: сценарий изменён';
  if (p.video.sha256 !== sha256) return 'видео заменено другим файлом';
  if (p.status !== 'rendered' && p.status !== 'video_approved') return `мультфильм в статусе ${p.status}`;
  return videoReviewBlock(p.video);
}

/**
 * Поставить видео в очередь доставки (внутри транзакции). Дубли: пока доставка этого файла в очереди или
 * отправляется, новая не создаётся. Автоматическая доставка уже доставленного файла не повторяется;
 * запрос владельца («Получить готовое видео») создаёт новую отправку.
 */
export function enqueueDelivery(
  s: BotState,
  p: Project,
  opts: { requestedBy: 'auto' | 'owner'; method?: 'video' | 'document'; now: string; seq: () => number },
): { delivery?: Delivery; created: boolean; reason?: string } {
  const why = deliverable(p, p.video?.sha256 ?? '');
  if (why) return { created: false, reason: why };
  const sha = p.video!.sha256;
  const same = Object.values(deliveries(s)).filter((d) => d.projectId === p.id && d.sha256 === sha);
  const active = same.find((d) => d.status === 'queued' || d.status === 'sending');
  if (active) return { delivery: active, created: false, reason: DELIVERY_LABEL[active.status] };
  if (opts.requestedBy === 'auto' && same.some((d) => d.status === 'delivered')) return { created: false, reason: 'уже доставлено' };
  // если файл видео ранее отклонялся Telegram — сразу документом
  const fileRejected = same.some((d) => d.method === 'document');
  const id = `d${opts.seq()}`;
  const d: Delivery = {
    id,
    projectId: p.id,
    sha256: sha,
    file: p.video!.file,
    method: opts.method ?? (fileRejected ? 'document' : 'video'),
    status: 'queued',
    requestedBy: opts.requestedBy,
    attempts: 0,
    createdAt: opts.now,
    updatedAt: opts.now,
    history: [{ at: opts.now, status: 'queued', note: opts.requestedBy === 'owner' ? 'запрос владельца' : 'после рендера' }],
  };
  deliveries(s)[id] = d;
  return { delivery: d, created: true };
}

/**
 * После перезапуска: отправка, прерванная на середине, получает статус «неизвестно» (видео могло дойти).
 * Видео, не доставленные до появления очереди (например, p6 из пилота), тоже получают «неизвестно» —
 * прежние попытки оборвались тайм-аутом. Автоматической повторной отправки нет: дубль хуже вопроса.
 */
export function recoverDeliveries(s: BotState, now: string, seq: () => number): Delivery[] {
  const out: Delivery[] = [];
  for (const d of Object.values(deliveries(s))) {
    if (d.status !== 'sending') continue;
    setStatus(d, 'unknown', now, 'перезапуск сервера во время отправки');
    out.push(d);
  }
  for (const p of Object.values(s.projects)) {
    if (!p.video || p.video.delivered !== false) continue;
    if (Object.values(deliveries(s)).some((d) => d.projectId === p.id && d.sha256 === p.video!.sha256)) continue;
    if (deliverable(p, p.video.sha256)) continue;
    const id = `d${seq()}`;
    const d: Delivery = {
      id,
      projectId: p.id,
      sha256: p.video.sha256,
      file: p.video.file,
      method: 'video',
      status: 'unknown',
      requestedBy: 'auto',
      attempts: p.video.deliveryAttempts ?? 0,
      createdAt: now,
      updatedAt: now,
      lastError: 'прежние попытки отправки до появления очереди доставки не подтверждены',
      history: [{ at: now, status: 'unknown', note: 'видео до CF-03.2.2: доставка не подтверждена' }],
    };
    deliveries(s)[id] = d;
    out.push(d);
  }
  return out;
}

export interface DeliveryDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  app: BotApp;
  ownerChatId: number;
  backoffMs?: number[];
  maxAttempts?: number;
  log?: (l: string) => void;
  now?: () => Date;
}

const fmtMb = (b: number) => (b / 1048576).toFixed(1).replace('.', ',');

export class DeliveryWorker {
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly log: (l: string) => void;
  private readonly now: () => Date;

  constructor(private readonly d: DeliveryDeps) {
    this.log = d.log ?? (() => {});
    this.now = d.now ?? (() => new Date());
  }

  wake(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  stop(): void {
    this.stopped = true;
  }

  async drain(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Поставить в очередь и разбудить (используется воркером рендера и кнопками). */
  async enqueue(projectId: string, requestedBy: 'auto' | 'owner', method?: 'video' | 'document'): Promise<{ delivery?: Delivery; created: boolean; reason?: string }> {
    const r = await this.d.store.tx((s): { delivery?: Delivery; created: boolean; reason?: string } => {
      const p = s.projects[projectId];
      if (!p) return { created: false, reason: 'мультфильм не найден' };
      const res = enqueueDelivery(s, p, { requestedBy, method, now: this.now().toISOString(), seq: () => ++s.seq });
      return { ...res, delivery: res.delivery && structuredClone(res.delivery) };
    });
    if (r.created) {
      this.log(`доставка ${r.delivery!.id}: ${projectId} поставлено в очередь (${requestedBy}, ${r.delivery!.method})`);
      void this.wake();
    }
    return r;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const nowIso = this.now().toISOString();
      const picked = await this.d.store.tx((s) => {
        const due = Object.values(s.deliveries ?? {})
          .filter((d) => d.status === 'queued' && (!d.nextAttemptAt || d.nextAttemptAt <= nowIso))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
        if (!due) return undefined;
        const p = s.projects[due.projectId];
        const why = deliverable(p, due.sha256);
        if (why) {
          setStatus(due, 'cancelled', nowIso, why);
          return { skip: true as const };
        }
        // статус «отправляется» записывается ДО запроса: если процесс упадёт, после перезапуска будет «неизвестно»
        due.attempts += 1;
        setStatus(due, 'sending', nowIso, `попытка ${due.attempts}, ${due.method === 'video' ? 'sendVideo' : 'sendDocument'}`);
        return { skip: false as const, d: structuredClone(due), p: structuredClone(p!) };
      });
      if (!picked) return;
      if (picked.skip) continue;
      await this.send(picked.d, picked.p);
    }
  }

  private async send(d: Delivery, p: Project): Promise<void> {
    const started = Date.now();
    const size = p.video?.bytes ?? 0;
    try {
      const fileId = await this.d.app.sendVideo(this.d.ownerChatId, p, d.method);
      const ms = Date.now() - started;
      await this.d.store.tx((s) => {
        const x = s.deliveries![d.id]!;
        x.telegramFileId = fileId;
        x.diag = { method: d.method === 'video' ? 'sendVideo' : 'sendDocument', bytes: size, ms, timeoutMs: this.d.env.TELEGRAM_UPLOAD_TIMEOUT_MS };
        delete x.nextAttemptAt;
        setStatus(x, 'delivered', this.now().toISOString(), `${fmtMb(size)} МБ за ${(ms / 1000).toFixed(1)} с`);
        const v = s.projects[d.projectId]?.video;
        if (v && v.sha256 === d.sha256) {
          v.delivered = true;
          v.deliveryAttempts = (v.deliveryAttempts ?? 0) + 1;
          if (fileId) v.telegramFileId = fileId;
        }
      });
      this.log(`доставка ${d.id}: доставлено (${d.method}), ${fmtMb(size)} МБ за ${(ms / 1000).toFixed(1)} с, ${ms ? Math.round(size / 1024 / (ms / 1000)) : 0} КБ/с`);
    } catch (e) {
      await this.onError(d, p, e, Date.now() - started);
    }
  }

  private async onError(d: Delivery, p: Project, e: unknown, ms: number): Promise<void> {
    const max = this.d.maxAttempts ?? 5;
    const backoff = this.d.backoffMs ?? DELIVERY_BACKOFF_MS;
    const up = e instanceof TelegramUploadError ? e : undefined;
    const msg = redact((e as Error)?.message ?? String(e)).slice(0, 300);
    const diag = up?.diag;
    this.log(
      `доставка ${d.id}: ошибка (${up?.kind ?? 'error'}) ${msg}; размер ${fmtMb(diag?.bytes ?? p.video?.bytes ?? 0)} МБ, время ${(ms / 1000).toFixed(1)} с` +
        `${diag?.status ? `, HTTP ${diag.status}` : ''}${diag?.code ? `, код ${diag.code}` : ''}` +
        `${diag?.sentBytes !== undefined ? `, передано ${fmtMb(diag.sentBytes)} МБ${diag.uploadMs !== undefined ? ` за ${(diag.uploadMs / 1000).toFixed(1)} с` : ''}` : ''}` +
        `${diag?.waitedResponseMs !== undefined ? `, файл передан целиком, ответ Telegram ждали ${(diag.waitedResponseMs / 1000).toFixed(1)} с` : ''}`,
    );
    const nowIso = this.now().toISOString();
    const outcome = await this.d.store.tx((s) => {
      const x = s.deliveries![d.id]!;
      x.lastError = msg;
      if (diag) x.diag = diag;
      if (up?.kind === 'uncertain') {
        setStatus(x, 'unknown', nowIso, msg);
        return 'unknown' as const;
      }
      if (!up) {
        setStatus(x, 'failed', nowIso, msg);
        return 'failed' as const;
      }
      // отказ Telegram: сообщения точно нет — повтор, при ошибке файла/видео — документом
      if (x.method === 'video' && (DOCUMENT_FALLBACK_RE.test(diag?.description ?? '') || x.attempts >= 2)) x.method = 'document';
      if (x.attempts >= max) {
        setStatus(x, 'failed', nowIso, msg);
        return 'failed' as const;
      }
      const wait = Math.max(backoff[Math.min(x.attempts - 1, backoff.length - 1)] ?? 0, (diag?.retryAfterSec ?? 0) * 1000);
      x.nextAttemptAt = new Date(this.now().getTime() + wait).toISOString();
      setStatus(x, 'queued', nowIso, `повтор через ${Math.round(wait / 1000)} с${x.method === 'document' ? ' документом' : ''}`);
      return 'retry' as const;
    });
    if (outcome === 'retry') return;
    const proj = this.d.store.snapshot().projects[d.projectId];
    // коротко и по делу: что с видео и что нажать; технические подробности — в «Подробнее»
    const text =
      outcome === 'unknown'
        ? `❔ Не знаю, дошло ли видео ${qt(p.title)}. Если его нет выше — нажмите «📥 Получить видео» (рендер не повторяется).`
        : `⚠️ Видео ${qt(p.title)} не отправилось: ${humanError('error', msg)} Нажмите «📥 Получить видео».`;
    const details = `Доставка ${d.id}: ${outcome === 'unknown' ? 'исход неизвестен' : 'ошибка'}${up?.diag.errorName === 'AbortError' ? ' (истёк тайм-аут ожидания ответа Telegram)' : ''}\n<code>${esc(msg)}</code>${diag?.status ? `\nHTTP ${diag.status}` : ''}${diag?.sentBytes !== undefined ? `\nПередано ${fmtMb(diag.sentBytes)} МБ из ${fmtMb(diag.bytes ?? 0)} МБ` : ''}`;
    const kb = [...(proj ? this.d.app.projectButtons(proj) : []), [await this.d.store.detailsButton(details)]];
    await this.d.messenger.send(this.d.ownerChatId, text, { inline_keyboard: kb }).catch((err: unknown) => this.log(`уведомление о доставке не отправлено: ${redact((err as Error).message)}`));
  }
}
