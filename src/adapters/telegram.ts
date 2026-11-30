import type { Env } from '../config/env.js';
import { MissingConfigError, PublishingDisabledError } from '../core/errors.js';
import { httpJson } from '../core/http.js';
import type { Ledger } from '../core/ledger.js';
import { registerSecret } from '../core/redact.js';
import { errorResult } from './diagnostics.js';
import { type CheckResult, result } from './types.js';

/**
 * Адаптер Telegram Bot API.
 *
 * Правила безопасности:
 *  - токен передаётся только в URL api.telegram.org и маскируется во всех ошибках;
 *  - административные действия доступны только TELEGRAM_OWNER_ID (allowlist);
 *  - отправка сообщений выключена (TELEGRAM_SEND_ENABLED=false) и возможна только владельцу.
 */

const TOKEN_RE = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/;

interface TgResponse<T> {
  ok: boolean;
  result: T;
  description?: string;
}

export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: { from?: TgUser; chat: { id: number; type: string }; text?: string; date: number };
}

export function isValidBotTokenFormat(token: string | undefined): boolean {
  return !!token && TOKEN_RE.test(token);
}

/** Проверка allowlist: только точное совпадение с TELEGRAM_OWNER_ID. */
export function isOwner(env: Env, userId: number | string | undefined): boolean {
  if (userId === undefined || !env.TELEGRAM_OWNER_ID) return false;
  const owners = env.TELEGRAM_OWNER_ID.split(',').map((s) => s.trim()).filter(Boolean);
  return owners.includes(String(userId));
}

export class TelegramAdapter {
  constructor(
    private readonly env: Env,
    private readonly ledger?: Ledger,
  ) {
    registerSecret(env.TELEGRAM_BOT_TOKEN);
  }

  private token(): string {
    if (!this.env.TELEGRAM_BOT_TOKEN) throw new MissingConfigError(['TELEGRAM_BOT_TOKEN']);
    return this.env.TELEGRAM_BOT_TOKEN;
  }

  private async call<T>(method: string, body?: unknown): Promise<T> {
    const res = await httpJson<TgResponse<T>>({
      url: `https://api.telegram.org/bot${this.token()}/${method}`,
      method: body === undefined ? 'GET' : 'POST',
      body,
      timeoutMs: this.env.HTTP_TIMEOUT_MS,
      label: `telegram.${method}`,
    });
    if (!res.data.ok) throw new Error(`telegram.${method}: ${res.data.description ?? 'ok=false'}`);
    this.ledger?.record({ provider: 'telegram', operation: method, status: 'ok', paid: false, estimatedCostRub: 0 });
    return res.data.result;
  }

  getMe(): Promise<TgUser> {
    return this.call<TgUser>('getMe');
  }

  getWebhookInfo(): Promise<{ url: string; pending_update_count: number }> {
    return this.call('getWebhookInfo');
  }

  /**
   * Читает последние входящие обновления, НЕ подтверждая их (offset не передаётся),
   * и ничего не отправляет. Используется только для определения ID владельца.
   */
  getRecentUpdates(): Promise<TgUpdate[]> {
    // allowed_updates не передаём: Telegram запоминает этот список и это изменило бы настройку бота.
    return this.call<TgUpdate[]>('getUpdates', { limit: 100, timeout: 0 });
  }

  /** Отправка сообщения. Разрешена только владельцу и только при TELEGRAM_SEND_ENABLED=true. */
  async sendToOwner(text: string, chatId: string | number): Promise<void> {
    if (!this.env.TELEGRAM_SEND_ENABLED) throw new PublishingDisabledError('TELEGRAM_SEND_ENABLED не равен true');
    if (!isOwner(this.env, chatId)) throw new PublishingDisabledError('получатель не входит в allowlist владельца');
    await this.call('sendMessage', { chat_id: chatId, text, disable_notification: false });
  }

  async check(): Promise<CheckResult> {
    const name = 'Telegram Bot API';
    const missing: string[] = [];
    if (!this.env.TELEGRAM_BOT_TOKEN) missing.push('TELEGRAM_BOT_TOKEN');
    if (missing.length) return result(name, 'NOT_CONFIGURED', 'offline', `не заданы: ${missing.join(', ')}`);
    if (!isValidBotTokenFormat(this.env.TELEGRAM_BOT_TOKEN)) {
      return result(name, 'FAIL', 'offline', 'TELEGRAM_BOT_TOKEN имеет неверный формат');
    }
    try {
      const me = await this.getMe();
      const details = [`бот: @${me.username ?? '?'} (id ${me.id})`];
      let status: CheckResult['status'] = 'OK';
      try {
        const wh = await this.getWebhookInfo();
        details.push(wh.url ? `webhook установлен (getUpdates недоступен), ожидает: ${wh.pending_update_count}` : 'webhook не установлен');
      } catch {
        details.push('getWebhookInfo: не удалось получить');
      }
      if (!this.env.TELEGRAM_OWNER_ID) {
        status = 'WARN';
        details.push('TELEGRAM_OWNER_ID не задан — выполните npm run telegram:whoami');
      } else if (!/^\d+(,\d+)*$/.test(this.env.TELEGRAM_OWNER_ID)) {
        status = 'FAIL';
        details.push('TELEGRAM_OWNER_ID должен быть числом');
      } else {
        details.push(`владелец в allowlist: ${this.env.TELEGRAM_OWNER_ID}`);
      }
      details.push(`отправка сообщений: ${this.env.TELEGRAM_SEND_ENABLED ? 'РАЗРЕШЕНА' : 'выключена'}`);
      return result(name, status, 'real', 'getMe выполнен успешно', details);
    } catch (e) {
      return errorResult(name, 'telegram', e);
    }
  }
}
