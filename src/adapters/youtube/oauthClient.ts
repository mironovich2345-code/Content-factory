import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { MissingConfigError, CfError } from '../../core/errors.js';
import { registerSecret } from '../../core/redact.js';

/** Чтение OAuth JSON (тип Desktop Application → ключ "installed"). */

const InstalledSchema = z.object({
  installed: z.object({
    client_id: z.string(),
    client_secret: z.string(),
    project_id: z.string().optional(),
    auth_uri: z.string().optional(),
    token_uri: z.string().optional(),
    redirect_uris: z.array(z.string()).optional(),
  }),
});

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
  projectId?: string;
}

export function readOAuthClientFile(file: string): OAuthClientConfig {
  if (!existsSync(file)) throw new MissingConfigError([`OAuth JSON (${file})`]);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new CfError('OAuth JSON повреждён или не является JSON', 'OAUTH_JSON_INVALID');
  }
  const parsed = InstalledSchema.safeParse(raw);
  if (!parsed.success) {
    const isWeb = typeof raw === 'object' && raw !== null && 'web' in raw;
    throw new CfError(
      isWeb
        ? 'OAuth JSON относится к типу "Web application"; нужен клиент типа "Desktop app"'
        : 'OAuth JSON не содержит раздела "installed" (Desktop app)',
      'OAUTH_JSON_WRONG_TYPE',
    );
  }
  registerSecret(parsed.data.installed.client_secret);
  return {
    clientId: parsed.data.installed.client_id,
    clientSecret: parsed.data.installed.client_secret,
    projectId: parsed.data.installed.project_id,
  };
}

export type OAuthMode = 'web' | 'desktop';

export interface ResolvedOAuthClient extends OAuthClientConfig {
  mode: OAuthMode;
}

/**
 * Выбор OAuth-клиента:
 *  - web: YOUTUBE_OAUTH_CLIENT_ID + YOUTUBE_OAUTH_CLIENT_SECRET (Railway Variables, клиент «Web application»);
 *  - desktop: OAuth JSON из YOUTUBE_OAUTH_CLIENT_FILE (локальный резервный вариант).
 */
export function resolveOAuthClient(
  env: { YOUTUBE_OAUTH_CLIENT_ID?: string; YOUTUBE_OAUTH_CLIENT_SECRET?: string; YOUTUBE_OAUTH_CLIENT_FILE: string; IS_RAILWAY?: boolean },
  resolvePath: (p: string) => string,
): ResolvedOAuthClient {
  // На сервере файл Desktop-клиента не используется: только Web application из Railway Variables.
  if (env.IS_RAILWAY && !env.YOUTUBE_OAUTH_CLIENT_ID && !env.YOUTUBE_OAUTH_CLIENT_SECRET) {
    throw new MissingConfigError(['YOUTUBE_OAUTH_CLIENT_ID', 'YOUTUBE_OAUTH_CLIENT_SECRET']);
  }
  if (env.YOUTUBE_OAUTH_CLIENT_ID || env.YOUTUBE_OAUTH_CLIENT_SECRET) {
    if (!env.YOUTUBE_OAUTH_CLIENT_ID || !env.YOUTUBE_OAUTH_CLIENT_SECRET) {
      throw new MissingConfigError([!env.YOUTUBE_OAUTH_CLIENT_ID ? 'YOUTUBE_OAUTH_CLIENT_ID' : 'YOUTUBE_OAUTH_CLIENT_SECRET']);
    }
    registerSecret(env.YOUTUBE_OAUTH_CLIENT_SECRET);
    return { mode: 'web', clientId: env.YOUTUBE_OAUTH_CLIENT_ID, clientSecret: env.YOUTUBE_OAUTH_CLIENT_SECRET };
  }
  return { mode: 'desktop', ...readOAuthClientFile(resolvePath(env.YOUTUBE_OAUTH_CLIENT_FILE)) };
}
