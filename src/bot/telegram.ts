import { readFileSync } from 'node:fs';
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
  keyboard: { text: string }[][];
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
  document?: { file_id: string };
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
  method: 'sendVideo' | 'sendDocument';
  field: 'video' | 'document';
  file: string;
  params: Record<string, unknown>;
}

export interface TgTransport {
  call<T>(method: string, params: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T>;
  upload(req: FileUpload): Promise<TgMessage>;
}

/** Реальный транспорт: HTTPS к api.telegram.org. Токен маскируется во всех ошибках. */
export class HttpTelegramTransport implements TgTransport {
  constructor(private readonly env: Env) {
    registerSecret(env.TELEGRAM_BOT_TOKEN);
  }

  private base(): string {
    if (!this.env.TELEGRAM_BOT_TOKEN) throw new MissingConfigError(['TELEGRAM_BOT_TOKEN']);
    return `https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}`;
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

  async upload(req: FileUpload): Promise<TgMessage> {
    const form = new FormData();
    for (const [k, v] of Object.entries(req.params)) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    form.set(req.field, new Blob([readFileSync(req.file)], { type: req.field === 'video' ? 'video/mp4' : 'application/octet-stream' }), path.basename(req.file));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const r = await fetch(`${this.base()}/${req.method}`, { method: 'POST', body: form, signal: controller.signal });
      const data = (await r.json()) as { ok: boolean; result: TgMessage; description?: string };
      if (!data.ok) throw new Error(`telegram.${req.method}: ${data.description ?? r.status}`);
      return data.result;
    } catch (e) {
      throw new Error(redact(`telegram.${req.method}: ${(e as Error).message}`), { cause: e });
    } finally {
      clearTimeout(timer);
    }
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
