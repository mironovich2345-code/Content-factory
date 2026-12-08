import { randomBytes } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '../config/env.js';
import { isOwner } from '../adapters/telegram.js';
import { MissingConfigError, PublishingDisabledError } from '../core/errors.js';
import { httpJson } from '../core/http.js';
import { redact, registerSecret } from '../core/redact.js';

/**
 * Транспорт Telegram Bot API для бота. Интерфейс позволяет подменить его mock-реализацией в тестах
 * и при сборке скриншотов экранов.
 */

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}
export type InlineKeyboard = InlineButton[][];
export interface ReplyKeyboard {
  keyboard: { text: string; web_app?: { url: string } }[][];
  resize_keyboard: true;
  is_persistent: true;
}
export type ReplyMarkup = { inline_keyboard: InlineKeyboard } | ReplyKeyboard;

export interface TgChat {
  id: number;
  type: string;
}
export interface TgFrom {
  id: number;
  is_bot?: boolean;
  first_name?: string;
}
export interface TgMessage {
  message_id: number;
  chat: TgChat;
  from?: TgFrom;
  text?: string;
  date: number;
  video?: { file_id: string };
  document?: { file_id: string; file_name?: string; file_size?: number };
  caption?: string;
}
export interface TgCallbackQuery {
  id: string;
  from: TgFrom;
  message?: TgMessage;
  data?: string;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export interface FileUpload {
  method: 'sendVideo' | 'sendDocument' | 'sendPhoto';
  field: 'video' | 'document' | 'photo';
  file: string;
  params: Record<string, unknown>;
}

export interface TgTransport {
  call<T>(method: string, params: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T>;
  upload(req: FileUpload): Promise<TgMessage>;
  /** CF-07: скачать файл, присланный боту (getFile + загрузка). Не больше maxBytes. */
  download?(fileId: string, maxBytes: number): Promise<Buffer>;
}

/** Реальный транспорт: HTTPS к api.telegram.org. Токен маскируется во всех ошибках. */
export class HttpTelegramTransport implements TgTransport {
  constructor(
    private readonly env: Env,
    /** Адрес Bot API (для тестов — локальный сервер). */
    private readonly apiBase = 'https://api.telegram.org',
  ) {
    registerSecret(env.TELEGRAM_BOT_TOKEN);
  }

  private base(): string {
    if (!this.env.TELEGRAM_BOT_TOKEN) throw new MissingConfigError(['TELEGRAM_BOT_TOKEN']);
    return `${this.apiBase}/bot${this.env.TELEGRAM_BOT_TOKEN}`;
  }

  async call<T>(method: string, params: Record<string, unknown>, opts: { timeoutMs?: number } = {}): Promise<T> {
    const res = await httpJson<{ ok: boolean; result: T; description?: string }>({
      url: `${this.base()}/${method}`,
      method: 'POST',
      body: params,
      timeoutMs: opts.timeoutMs ?? this.env.HTTP_TIMEOUT_MS,
      // Сетевые сбои (fetch failed), 429 и 5xx повторяются с паузой. Для sendMessage это редко может дать дубль
      // сообщения — это лучше, чем потерянный статус рендера.
      retries: 2,
      label: `telegram.${method}`,
    });
    if (!res.data.ok) throw new Error(redact(`telegram.${method}: ${res.data.description ?? 'ok=false'}`));
    return res.data.result;
  }

  async download(fileId: string, maxBytes: number): Promise<Buffer> {
    const info = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
    if (!info.file_path) throw new Error('telegram.getFile: нет file_path');
    if ((info.file_size ?? 0) > maxBytes) throw new Error(`файл больше ${Math.round(maxBytes / 1024 / 1024)} МБ`);
    const r = await fetch(`${this.apiBase}/file/bot${this.env.TELEGRAM_BOT_TOKEN}/${info.file_path}`, { signal: AbortSignal.timeout(this.env.HTTP_TIMEOUT_MS) });
    if (!r.ok) throw new Error(redact(`telegram.download: HTTP ${r.status}`));
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`файл больше ${Math.round(maxBytes / 1024 / 1024)} МБ`);
    return buf;
  }

  /**
   * Загрузка файла. Файл не читается в память целиком: fs.openAsBlob отдаёт Blob, который fetch читает потоково.
   * Тайм-аут — TELEGRAM_UPLOAD_TIMEOUT_MS (по умолчанию 600 с). Ошибка классифицируется:
   *  - definite — Telegram ответил отказом или соединение не установилось: сообщения точно нет;
   *  - uncertain — тайм-аут, обрыв во время передачи, 5xx, нечитаемый ответ: видео могло дойти.
   */
  async upload(req: FileUpload): Promise<TgMessage> {
    const bytes = statSync(req.file).size;
    const type = req.field === 'video' ? 'video/mp4' : req.field === 'photo' ? 'image/png' : 'application/octet-stream';
    const body = multipartStream(req.params, req.field, req.file, path.basename(req.file), type, bytes);
    const timeoutMs = this.env.TELEGRAM_UPLOAD_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    const fail = (kind: UploadErrorKind, reason: string, extra: Partial<UploadDiagnostics> = {}): never => {
      // сколько файла успело уйти и сколько ждали ответа — главное для поиска причины тайм-аутов
      const sentAll = body.progress.sent >= body.length;
      throw new TelegramUploadError(redact(`telegram.${req.method}: ${reason}`), kind, {
        method: req.method,
        bytes,
        ms: Date.now() - started,
        timeoutMs,
        sentBytes: body.progress.sent,
        uploadMs: body.progress.doneAt ? body.progress.doneAt - started : undefined,
        waitedResponseMs: sentAll && body.progress.doneAt ? Date.now() - body.progress.doneAt : undefined,
        ...extra,
      });
    };
    let r: Response;
    try {
      r = await fetch(`${this.base()}/${req.method}`, {
        method: 'POST',
        body: body.stream,
        headers: { 'content-type': `multipart/form-data; boundary=${body.boundary}`, 'content-length': String(body.length) },
        signal: controller.signal,
        // потоковое тело запроса (файл не читается в память целиком)
        duplex: 'half',
      } as RequestInit & { duplex: 'half' });
    } catch (e) {
      clearTimeout(timer);
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const code = err.cause?.code ?? (err.name === 'AbortError' ? 'ABORT_TIMEOUT' : undefined);
      // соединение не установлено — запрос до Telegram не дошёл
      // ETIMEDOUT на этапе connect — соединение не установлено (CF-07.3: /getvideo падал с ETIMEDOUT без понятной причины)
      const connectTimeout = code === 'ETIMEDOUT' && (err.cause as { syscall?: string } | undefined)?.syscall === 'connect';
      if (connectTimeout || (code && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|CERT_|ERR_TLS)/.test(code))) {
        return fail('definite', `соединение не установлено (${code})`, { code });
      }
      const why = err.name === 'AbortError' ? `тайм-аут ${Math.round(timeoutMs / 1000)} с (AbortError)` : `${err.message}${code ? ` (${code})` : ''}`;
      return fail('uncertain', why, { code, errorName: err.name });
    }
    let data: { ok: boolean; result: TgMessage; description?: string; error_code?: number; parameters?: { retry_after?: number } } | undefined;
    try {
      data = (await r.json()) as typeof data;
    } catch (e) {
      clearTimeout(timer);
      return fail(r.ok ? 'uncertain' : r.status >= 500 ? 'uncertain' : 'definite', `ответ не прочитан (HTTP ${r.status}): ${(e as Error).message}`, { status: r.status });
    }
    clearTimeout(timer);
    if (data?.ok) return data.result;
    // Ответ с отказом получен: 4xx — сообщения нет; 5xx — сервер мог успеть обработать файл
    return fail(r.status >= 500 ? 'uncertain' : 'definite', `${data?.description ?? 'ok=false'} (HTTP ${r.status})`, { status: r.status, description: data?.description, retryAfterSec: data?.parameters?.retry_after });
  }
}

export type UploadErrorKind = 'definite' | 'uncertain';
export interface UploadDiagnostics {
  method: string;
  bytes: number;
  ms: number;
  timeoutMs: number;
  /** Передано байт тела запроса (multipart) до ошибки. */
  sentBytes?: number;
  /** Время передачи всего тела, мс (если передано целиком). */
  uploadMs?: number;
  /** Сколько ждали ответ после полной передачи файла, мс. */
  waitedResponseMs?: number;
  status?: number;
  description?: string;
  code?: string;
  errorName?: string;
  retryAfterSec?: number;
}

/**
 * multipart/form-data потоком: поля, затем файл кусками из fs.createReadStream, с точной длиной (Content-Length).
 * Ведёт счётчик переданных байт — по нему видно, застряла ли загрузка на передаче или на ожидании ответа.
 */
export function multipartStream(
  params: Record<string, unknown>,
  field: string,
  file: string,
  filename: string,
  type: string,
  fileBytes: number,
): { stream: ReadableStream<Uint8Array>; length: number; boundary: string; progress: { sent: number; doneAt?: number } } {
  const boundary = `----cf${randomBytes(12).toString('hex')}`;
  const enc = (s: string) => Buffer.from(s, 'utf8');
  const head: Buffer[] = [];
  for (const [k, v] of Object.entries(params)) {
    const val = typeof v === 'string' ? v : JSON.stringify(v);
    head.push(enc(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${val}\r\n`));
  }
  head.push(enc(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename.replace(/"/g, '')}"\r\nContent-Type: ${type}\r\n\r\n`));
  const tail = enc(`\r\n--${boundary}--\r\n`);
  const length = head.reduce((a, b) => a + b.length, 0) + fileBytes + tail.length;
  const progress: { sent: number; doneAt?: number } = { sent: 0 };
  let fileIter: AsyncIterator<Buffer> | undefined;
  let stage: 'head' | 'file' | 'tail' | 'done' = 'head';
  let hi = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const push = (b: Buffer) => {
        progress.sent += b.length;
        ctrl.enqueue(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
      };
      if (stage === 'head') {
        push(head[hi++]!);
        if (hi >= head.length) stage = 'file';
        return;
      }
      if (stage === 'file') {
        fileIter ??= createReadStream(file, { highWaterMark: 256 * 1024 })[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
        const n = await fileIter.next();
        if (!n.done) {
          push(n.value);
          return;
        }
        stage = 'tail';
      }
      if (stage === 'tail') {
        push(tail);
        stage = 'done';
        progress.doneAt = Date.now();
        ctrl.close();
      }
    },
    async cancel() {
      await fileIter?.return?.();
    },
  });
  return { stream, length, boundary, progress };
}

/** Ошибка загрузки файла с классификацией исхода и диагностикой (размер, время, скорость, статус, причина). */
export class TelegramUploadError extends Error {
  override name = 'TelegramUploadError';
  constructor(
    message: string,
    readonly kind: UploadErrorKind,
    readonly diag: UploadDiagnostics,
  ) {
    super(message);
  }
  get rateKbps(): number {
    return this.diag.ms > 0 ? Math.round(this.diag.bytes / 1024 / (this.diag.ms / 1000)) : 0;
  }
}

/**
 * Отправитель сообщений. Каждое исходящее сообщение проходит две проверки:
 * TELEGRAM_SEND_ENABLED=true и получатель — владелец (TELEGRAM_OWNER_ID). Чужим чатам бот не пишет.
 */
export class Messenger {
  constructor(
    private readonly env: Env,
    readonly transport: TgTransport,
  ) {}

  private assertAllowed(chatId: number): void {
    if (!this.env.TELEGRAM_SEND_ENABLED) throw new PublishingDisabledError('TELEGRAM_SEND_ENABLED не равен true');
    if (!isOwner(this.env, chatId)) throw new PublishingDisabledError('получатель не входит в allowlist владельца');
  }

  async send(chatId: number, text: string, markup?: ReplyMarkup): Promise<TgMessage> {
    this.assertAllowed(chatId);
    return this.transport.call<TgMessage>('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(markup ? { reply_markup: markup } : {}),
    });
  }

  async edit(chatId: number, messageId: number, text: string, markup?: { inline_keyboard: InlineKeyboard }): Promise<void> {
    this.assertAllowed(chatId);
    try {
      await this.transport.call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(markup ? { reply_markup: markup } : {}),
      });
    } catch (e) {
      // «message is not modified» — не ошибка (повторное обновление тем же текстом)
      if (!/not modified/i.test((e as Error).message)) throw e;
    }
  }

  /** Убирает кнопки у сообщения (после решения владельца). */
  async clearButtons(chatId: number, messageId: number): Promise<void> {
    this.assertAllowed(chatId);
    try {
      await this.transport.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    } catch {
      /* сообщение могло быть удалено или уже без кнопок */
    }
  }

  async sendFile(chatId: number, upload: Omit<FileUpload, 'params'> & { caption: string; markup?: ReplyMarkup }): Promise<TgMessage> {
    this.assertAllowed(chatId);
    return this.transport.upload({
      method: upload.method,
      field: upload.field,
      file: upload.file,
      params: {
        chat_id: String(chatId),
        caption: upload.caption,
        parse_mode: 'HTML',
        ...(upload.method === 'sendVideo' ? { supports_streaming: 'true' } : {}),
        ...(upload.markup ? { reply_markup: upload.markup } : {}),
      },
    });
  }

  /** CF-07.3: повторная отправка уже загруженного в Telegram файла по file_id — без повторной загрузки. */
  async sendByFileId(chatId: number, o: { method: 'sendVideo' | 'sendDocument'; fileId: string; caption: string; markup?: ReplyMarkup }): Promise<TgMessage> {
    this.assertAllowed(chatId);
    const field = o.method === 'sendVideo' ? 'video' : 'document';
    return this.transport.call<TgMessage>(o.method, { chat_id: String(chatId), [field]: o.fileId, caption: o.caption, parse_mode: 'HTML', ...(o.markup ? { reply_markup: o.markup } : {}) });
  }

  /** Ответ на нажатие кнопки (всплывающая подсказка). Не является сообщением в чат. */
  async answerCallback(id: string, text?: string): Promise<void> {
    try {
      await this.transport.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text: text.slice(0, 190) } : {}) });
    } catch {
      /* истёкший callback — не критично */
    }
  }
}

/** Делит длинный HTML-текст на части < 4096 символов по границам абзацев/строк. */
export function splitMessage(text: string, limit = 3900): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let cur = '';
  for (const block of text.split('\n')) {
    const piece = cur ? `${cur}\n${block}` : block;
    if (piece.length <= limit) {
      cur = piece;
      continue;
    }
    if (cur) parts.push(cur);
    if (block.length <= limit) cur = block;
    else {
      for (let i = 0; i < block.length; i += limit) parts.push(block.slice(i, i + limit));
      cur = '';
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
