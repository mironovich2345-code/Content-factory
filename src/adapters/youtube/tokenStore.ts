import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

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
});

export type StoredToken = z.infer<typeof StoredTokenSchema>;

export function saveToken(file: string, token: StoredToken): void {
  StoredTokenSchema.parse(token);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(token, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows: chmod не поддерживает POSIX-права */
  }
}

export function loadToken(file: string): StoredToken | undefined {
  if (!existsSync(file)) return undefined;
  return StoredTokenSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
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
