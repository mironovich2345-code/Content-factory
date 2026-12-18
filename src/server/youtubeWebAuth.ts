import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { assertChannelMatch } from '../adapters/youtube/channelGuard.js';
import { resolveOAuthClient } from '../adapters/youtube/oauthClient.js';
import { OAUTH_PROMPT, YOUTUBE_SCOPES } from '../adapters/youtube/scopes.js';
import { saveToken } from '../adapters/youtube/tokenStore.js';
import { type ChannelInfo, YouTubeAdapter } from '../adapters/youtube/youtube.js';
import { type Env, resolveProjectPath } from '../config/env.js';
import { CfError, ChannelMismatchError } from '../core/errors.js';
import { redact, registerSecret } from '../core/redact.js';

/**
 * Серверная авторизация владельца YouTube через OAuth-клиент типа «Web application».
 *
 * 1. Владелец запрашивает ссылку защищённой командой (railway ssh → cf youtube:web-link)
 *    или POST /admin/youtube/auth-link с ADMIN_TOKEN.
 * 2. Сервер создаёт одноразовый state (32 байта, TTL 10 мин) и PKCE-верификатор; на диске
 *    хранится только sha256(state).
 * 3. Google возвращает владельца на https://<домен>/oauth/youtube/callback.
 * 4. Callback принимает state ровно один раз, обменивает code на токены, проверяет Channel ID
 *    и только при совпадении сохраняет refresh token на Volume в зашифрованном виде.
 * Токены не выводятся ни в браузер, ни в логи.
 */

export const CALLBACK_PATH = '/oauth/youtube/callback';
export const STATE_TTL_MS = 10 * 60_000;
const MAX_PENDING = 5;

export function publicBaseUrl(env: Env): string | undefined {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  if (env.RAILWAY_PUBLIC_DOMAIN) return `https://${env.RAILWAY_PUBLIC_DOMAIN}`;
  return undefined;
}

/** Точный Redirect URI для Google Cloud Console. */
export function redirectUri(env: Env): string {
  const base = publicBaseUrl(env);
  if (!base) {
    throw new CfError('не определён публичный домен: сгенерируйте домен в Railway (Settings → Networking) или задайте PUBLIC_BASE_URL', 'NO_PUBLIC_DOMAIN');
  }
  const u = new URL(base);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !local) throw new CfError('Redirect URI должен использовать HTTPS', 'INSECURE_REDIRECT');
  return `${u.origin}${CALLBACK_PATH}`;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const b64url = (b: Buffer) => b.toString('base64url');

interface PendingState {
  stateHash: string;
  verifier: string;
  createdAt: number;
  expiresAt: number;
}

/** Одноразовые state на томе (одна реплика, переживают перезапуск в пределах TTL). */
export class OAuthStateStore {
  constructor(
    readonly file: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static forEnv(env: Env): OAuthStateStore {
    return new OAuthStateStore(path.join(resolveProjectPath(env.CF_DATA_DIR), 'oauth', 'pending-states.json'));
  }

  private read(): PendingState[] {
    if (!existsSync(this.file)) return [];
    try {
      return (JSON.parse(readFileSync(this.file, 'utf8')) as PendingState[]).filter((p) => p.expiresAt > this.now());
    } catch {
      return [];
    }
  }

  private write(list: PendingState[]): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  create(): { state: string; verifier: string; challenge: string; expiresAt: number } {
    const state = b64url(randomBytes(32));
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const t = this.now();
    const list = this.read().slice(-(MAX_PENDING - 1));
    list.push({ stateHash: sha256(state), verifier, createdAt: t, expiresAt: t + STATE_TTL_MS });
    this.write(list);
    return { state, verifier, challenge, expiresAt: t + STATE_TTL_MS };
  }

  /** Возвращает verifier и удаляет state (повторное использование невозможно). */
  consume(state: string | null | undefined): string | undefined {
    if (!state || state.length > 200) return undefined;
    const h = Buffer.from(sha256(state), 'hex');
    const all = this.read();
    const idx = all.findIndex((p) => {
      const ph = Buffer.from(p.stateHash, 'hex');
      return ph.length === h.length && timingSafeEqual(ph, h);
    });
    if (idx < 0) return undefined;
    const [found] = all.splice(idx, 1);
    this.write(all);
    return found!.verifier;
  }

  pendingCount(): number {
    return this.read().length;
  }
}

export interface WebAuthDeps {
  exchange(code: string, verifier: string, redirectUri: string): Promise<{ refresh_token?: string | null; access_token?: string | null; scope?: string | null }>;
  listChannels(accessToken: string): Promise<ChannelInfo[]>;
}

export function defaultDeps(env: Env): WebAuthDeps {
  return {
    async exchange(code, verifier, uri) {
      const c = resolveOAuthClient(env, resolveProjectPath);
      if (c.mode !== 'web') throw new CfError('для серверной авторизации нужен клиент типа Web application', 'OAUTH_JSON_WRONG_TYPE');
      const client = new OAuth2Client({ clientId: c.clientId, clientSecret: c.clientSecret, redirectUri: uri });
      const { tokens } = await client.getToken({ code, codeVerifier: verifier, redirect_uri: uri });
      return tokens;
    },
    async listChannels(accessToken) {
      return new YouTubeAdapter(env, undefined, async () => accessToken).getAuthorizedChannels();
    },
  };
}

/** Ссылка для владельца. */
export function createAuthLink(env: Env, store = OAuthStateStore.forEnv(env)): { url: string; redirectUri: string; expiresAt: string } {
  const c = resolveOAuthClient(env, resolveProjectPath);
  if (c.mode !== 'web') {
    throw new CfError('задайте YOUTUBE_OAUTH_CLIENT_ID и YOUTUBE_OAUTH_CLIENT_SECRET (клиент Web application)', 'MISSING_CONFIG');
  }
  if (!env.TOKEN_ENCRYPTION_KEY) throw new CfError('задайте TOKEN_ENCRYPTION_KEY до авторизации', 'NO_ENCRYPTION_KEY');
  const uri = redirectUri(env);
  const { state, challenge, expiresAt } = store.create();
  const client = new OAuth2Client({ clientId: c.clientId, clientSecret: c.clientSecret, redirectUri: uri });
  const url = client.generateAuthUrl({
    access_type: 'offline',
    // select_account: явный выбор аккаунта/канала бренда (без него Google мог взять активный аккаунт браузера);
    // consent: гарантирует выдачу refresh token. Подтверждено пилотом на Railway.
    prompt: OAUTH_PROMPT,
    scope: [...YOUTUBE_SCOPES],
    state,
    code_challenge_method: CodeChallengeMethod.S256,
    code_challenge: challenge,
    include_granted_scopes: false,
  });
  return { url, redirectUri: uri, expiresAt: new Date(expiresAt).toISOString() };
}

export interface CallbackOutcome {
  status: number;
  title: string;
  message: string;
  /** Для журнала сервера (без секретов). */
  logCode: string;
}

export async function handleCallback(
  env: Env,
  query: URLSearchParams,
  deps: WebAuthDeps = defaultDeps(env),
  store = OAuthStateStore.forEnv(env),
): Promise<CallbackOutcome> {
  const state = query.get('state');
  const error = query.get('error');
  if (error) {
    store.consume(state);
    return { status: 400, title: 'Авторизация отменена', message: 'Google вернул отказ. Можно запросить новую ссылку.', logCode: 'OAUTH_DENIED' };
  }
  const code = query.get('code');
  if (!code || code.length > 2048) return { status: 400, title: 'Некорректный запрос', message: 'Нет кода авторизации.', logCode: 'OAUTH_NO_CODE' };
  const verifier = store.consume(state);
  if (!verifier) {
    return { status: 400, title: 'Ссылка недействительна', message: 'Ссылка устарела или уже использована. Запросите новую.', logCode: 'OAUTH_BAD_STATE' };
  }
  try {
    const uri = redirectUri(env);
    const tokens = await deps.exchange(code, verifier, uri);
    if (tokens.access_token) registerSecret(tokens.access_token);
    if (tokens.refresh_token) registerSecret(tokens.refresh_token);
    if (!tokens.refresh_token || !tokens.access_token) {
      return {
        status: 400,
        title: 'Нет refresh token',
        message: 'Google не выдал refresh token. Отзовите доступ приложения в настройках аккаунта Google и повторите.',
        logCode: 'OAUTH_NO_REFRESH',
      };
    }
    const channels = await deps.listChannels(tokens.access_token);
    const match = channels.find((c) => c.id === env.YOUTUBE_CHANNEL_ID);
    assertChannelMatch(env.YOUTUBE_CHANNEL_ID, match?.id ?? channels[0]?.id);
    const c = resolveOAuthClient(env, resolveProjectPath);
    saveToken(
      resolveProjectPath(env.YOUTUBE_TOKEN_FILE),
      {
        refresh_token: tokens.refresh_token,
        scope: tokens.scope ?? '',
        channelId: match!.id,
        channelTitle: match!.title,
        obtainedAt: new Date().toISOString(),
        clientIdSuffix: c.clientId.slice(-12),
        testingMode: env.YOUTUBE_OAUTH_TESTING_MODE,
        oauthMode: 'web',
      },
      { encryptionKey: env.TOKEN_ENCRYPTION_KEY, requireEncryption: true },
    );
    return {
      status: 200,
      title: 'Канал подтверждён',
      message: `Авторизация сохранена для канала ${match!.title ?? ''} (${match!.id}). Окно можно закрыть.`,
      logCode: 'OAUTH_OK',
    };
  } catch (e) {
    if (e instanceof ChannelMismatchError) {
      return {
        status: 403,
        title: 'Не тот канал',
        message: `Авторизован не целевой канал. Токен не сохранён. Повторите и выберите канал «Gena» (${env.YOUTUBE_CHANNEL_ID}).`,
        logCode: 'OAUTH_CHANNEL_MISMATCH',
      };
    }
    return { status: 500, title: 'Ошибка авторизации', message: 'Не удалось завершить авторизацию. Подробности — в журнале сервера.', logCode: `OAUTH_ERROR:${redact(String((e as Error)?.message ?? e)).slice(0, 200)}` };
  }
}
