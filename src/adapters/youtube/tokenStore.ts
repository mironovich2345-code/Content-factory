import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CfError } from '../../core/errors.js';
import { isSealedBox, open, seal } from '../../core/secretBox.js';

/**
 * Локальное хранение refresh token YouTube.
 *  - файл лежит в secrets/ (в .gitignore);
 *  - запись атомарная, права 0600 на POSIX (на Windows права наследуются от папки профиля);
 *  - хранится channelId, для которого токен был проверен.
 */

export const StoredTokenSchema = z.object({
  refresh_token: z.string().min(10),
  scope: z.string(),
  token_type: z.string().optional(),
  channelId: z.string(),
  channelTitle: z.string().optional(),
  obtainedAt: z.string(),
  clientIdSuffix: z.string().optional(),
  testingMode: z.boolean(),
  /** Тип OAuth-клиента, выдавшего токен: обновлять токен можно только тем же клиентом. */
  oauthMode: z.enum(['web', 'desktop']).optional(),
});

export type StoredToken = z.infer<typeof StoredTokenSchema>;

export interface TokenStoreOptions {
  /** Ключ шифрования (TOKEN_ENCRYPTION_KEY). Если задан — файл пишется зашифрованным. */
  encryptionKey?: string;
  /** Требовать шифрование (Railway): без ключа сохранение запрещено. */
  requireEncryption?: boolean;
}

export function saveToken(file: string, token: StoredToken, opts: TokenStoreOptions = {}): void {
  StoredTokenSchema.parse(token);
  if (opts.requireEncryption && !opts.encryptionKey) {
    throw new CfError('на сервере refresh token хранится только зашифрованным: задайте TOKEN_ENCRYPTION_KEY в Railway Variables', 'NO_ENCRYPTION_KEY');
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const payload = opts.encryptionKey ? seal(JSON.stringify(token), opts.encryptionKey) : token;
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows: chmod не поддерживает POSIX-права */
  }
}

export function loadToken(file: string, opts: TokenStoreOptions = {}): StoredToken | undefined {
  if (!existsSync(file)) return undefined;
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (isSealedBox(raw)) return StoredTokenSchema.parse(JSON.parse(open(raw, opts.encryptionKey)));
  if (opts.requireEncryption) {
    throw new CfError('файл токена не зашифрован; на сервере допускается только зашифрованное хранение', 'TOKEN_NOT_ENCRYPTED');
  }
  return StoredTokenSchema.parse(raw);
}

/** Параметры хранилища токена из окружения. */
export function tokenStoreOptions(env: { TOKEN_ENCRYPTION_KEY?: string; IS_RAILWAY: boolean }): TokenStoreOptions {
  return { encryptionKey: env.TOKEN_ENCRYPTION_KEY, requireEncryption: env.IS_RAILWAY };
}

export function deleteToken(file: string): void {
  rmSync(file, { force: true });
}

/**
 * Возраст токена в днях. В режиме Testing Google выдаёт refresh token сроком ~7 дней
 * (по документации Google; перепроверить на developers.google.com/identity/protocols/oauth2).
 */
export function tokenAgeDays(token: StoredToken, now = new Date()): number {
  return (now.getTime() - new Date(token.obtainedAt).getTime()) / 86_400_000;
}

export const TESTING_MODE_REFRESH_TTL_DAYS = 7;

export interface TokenExpiryInfo {
  /** Ориентировочная дата истечения (только для режима Testing). */
  expiresAt?: Date;
  daysLeft?: number;
  expired: boolean;
  /** Пора переавторизоваться (осталось меньше суток или уже истёк). */
  renewSoon: boolean;
  message: string;
}

/**
 * Понятное уведомление об истечении авторизации YouTube.
 * В режиме Testing Google выдаёт refresh token сроком 7 дней (External, Testing).
 */
export function tokenExpiryInfo(token: StoredToken, now = new Date()): TokenExpiryInfo {
  if (!token.testingMode) {
    return { expired: false, renewSoon: false, message: 'режим Production: срок жизни refresh token не ограничен 7 днями' };
  }
  const expiresAt = new Date(new Date(token.obtainedAt).getTime() + TESTING_MODE_REFRESH_TTL_DAYS * 86_400_000);
  const daysLeft = (expiresAt.getTime() - now.getTime()) / 86_400_000;
  const date = expiresAt.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
  if (daysLeft <= 0) {
    return { expiresAt, daysLeft, expired: true, renewSoon: true, message: `авторизация YouTube истекла ${date}. Выполните: npm run youtube:auth` };
  }
  const renewSoon = daysLeft < 1;
  const left = daysLeft >= 1 ? `${Math.floor(daysLeft)} дн.` : `${Math.max(1, Math.round(daysLeft * 24))} ч`;
  return {
    expiresAt,
    daysLeft,
    expired: false,
    renewSoon,
    message: `авторизация YouTube действует ещё ~${left} (до ${date}, режим Testing)${renewSoon ? '. Скоро потребуется npm run youtube:auth' : ''}`,
  };
}
