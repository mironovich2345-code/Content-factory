import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env.js';
import { isValidBotTokenFormat } from '../adapters/telegram.js';
import { publicBaseUrl } from '../server/youtubeWebAuth.js';

/**
 * Авторизация Telegram Mini App (CF-05.2): сервер сам проверяет подпись initData по токену бота
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). Идентификатор пользователя,
 * присланный клиентом отдельно, не принимается: берётся только из подписанных данных.
 */

export const INIT_DATA_MAX_AGE_SEC = 24 * 3600;

export type InitDataResult = { ok: true; userId: number; authDate: number } | { ok: false; reason: 'missing' | 'no_hash' | 'bad_signature' | 'expired' | 'bad_user' };

export function verifyInitData(initData: string, botToken: string, nowMs: number = Date.now(), maxAgeSec = INIT_DATA_MAX_AGE_SEC): InitDataResult {
  if (!initData) return { ok: false, reason: 'missing' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, reason: 'no_hash' };
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' };
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || authDate <= 0 || nowMs / 1000 - authDate > maxAgeSec || authDate - nowMs / 1000 > 300) return { ok: false, reason: 'expired' };
  try {
    const user = JSON.parse(params.get('user') ?? '') as { id?: unknown };
    if (typeof user.id !== 'number' || !Number.isSafeInteger(user.id)) return { ok: false, reason: 'bad_user' };
    return { ok: true, userId: user.id, authDate };
  } catch {
    return { ok: false, reason: 'bad_user' };
  }
}

/** Адрес Mini App, если он готов: включён, известен публичный HTTPS-адрес и есть токен бота для проверки подписи. */
export function miniAppUrl(env: Env): string | undefined {
  if (!env.MINIAPP_ENABLED || !env.TELEGRAM_BOT_TOKEN || !isValidBotTokenFormat(env.TELEGRAM_BOT_TOKEN)) return undefined;
  const base = publicBaseUrl(env);
  if (!base || !base.startsWith('https://')) return undefined;
  return `${base}/app`;
}
