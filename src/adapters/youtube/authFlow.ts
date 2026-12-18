import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { type Env, resolveProjectPath } from '../../config/env.js';
import { CfError } from '../../core/errors.js';
import { registerSecret } from '../../core/redact.js';
import { assertChannelMatch } from './channelGuard.js';
import { readOAuthClientFile } from './oauthClient.js';
import { OAUTH_PROMPT, YOUTUBE_SCOPES } from './scopes.js';
import { saveToken, tokenStoreOptions } from './tokenStore.js';
import { YouTubeAdapter } from './youtube.js';

/**
 * Локальная OAuth-авторизация YouTube (Desktop app):
 *  1. поднимается HTTP-сервер только на 127.0.0.1 со случайным портом (loopback redirect);
 *  2. открывается браузер с URL согласия Google (PKCE S256 + state);
 *  3. код обменивается на токены;
 *  4. проверяется ID авторизованного канала — при несовпадении токен НЕ сохраняется;
 *  5. refresh token сохраняется в secrets/youtube-token.json.
 */

export interface AuthFlowOptions {
  openBrowser?: boolean;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export function openInBrowser(url: string): void {
  // Без shell, чтобы символы & в URL не интерпретировались командной оболочкой.
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    /* пользователь откроет ссылку вручную */
  }
}

function waitForCode(server: Server, expectedState: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CfError('время ожидания авторизации истекло', 'OAUTH_TIMEOUT')), timeoutMs);
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/') {
        res.writeHead(404).end();
        return;
      }
      const page = (title: string, text: string) =>
        `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:sans-serif;padding:2rem"><h2>${title}</h2><p>${text}</p></body>`;
      const error = url.searchParams.get('error');
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Авторизация отклонена', 'Вернитесь в терминал.'));
        clearTimeout(timer);
        reject(new CfError(`Google вернул ошибку: ${error}`, 'OAUTH_DENIED'));
        return;
      }
      if (!code || state !== expectedState) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Ошибка', 'Неверный параметр state.'));
        return;
      }
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(page('Готово', 'Авторизация получена. Это окно можно закрыть и вернуться в терминал.'));
      clearTimeout(timer);
      resolve(code);
    });
  });
}

export async function runYouTubeAuth(env: Env, opts: AuthFlowOptions = {}): Promise<{ channelId: string; channelTitle?: string; tokenFile: string }> {
  const log = opts.log ?? console.log;
  const cfg = readOAuthClientFile(resolveProjectPath(env.YOUTUBE_OAUTH_CLIENT_FILE));

  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;

  try {
    const client = new OAuth2Client({ clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri });
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = randomBytes(24).toString('hex');
    const authUrl = client.generateAuthUrl({
      access_type: 'offline',
      // select_account: явный выбор аккаунта/канала бренда (без него Google мог взять активный аккаунт браузера);
    // consent: гарантирует выдачу refresh token. Подтверждено пилотом на Railway.
    prompt: OAUTH_PROMPT,
      scope: [...YOUTUBE_SCOPES],
      state,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: codeChallenge,
      include_granted_scopes: false,
    });

    log('\nОткройте ссылку в браузере и войдите в Google-аккаунт, которому принадлежит канал «Gena».');
    log('Если Google предложит выбрать канал/аккаунт бренда — выберите именно «Gena».');
    log(`\n${authUrl}\n`);
    if (opts.openBrowser !== false) openInBrowser(authUrl);

    const code = await waitForCode(server, state, opts.timeoutMs ?? 5 * 60_000);
    const { tokens } = await client.getToken({ code, codeVerifier });
    if (!tokens.refresh_token) {
      throw new CfError(
        'Google не вернул refresh token. Отзовите доступ на https://myaccount.google.com/permissions и повторите.',
        'OAUTH_NO_REFRESH',
      );
    }
    registerSecret(tokens.refresh_token);
    if (tokens.access_token) registerSecret(tokens.access_token);

    const granted = (tokens.scope ?? '').split(' ');
    const missingScopes = YOUTUBE_SCOPES.filter((s) => !granted.includes(s));
    if (missingScopes.length) log(`ВНИМАНИЕ: не выданы области доступа: ${missingScopes.join(', ')}`);

    // Проверка канала до сохранения токена.
    const yt = new YouTubeAdapter(env, undefined, async () => tokens.access_token ?? '');
    const channels = await yt.getAuthorizedChannels();
    const match = channels.find((c) => c.id === env.YOUTUBE_CHANNEL_ID);
    assertChannelMatch(env.YOUTUBE_CHANNEL_ID, match?.id ?? channels[0]?.id);

    const tokenFile = resolveProjectPath(env.YOUTUBE_TOKEN_FILE);
    saveToken(tokenFile, {
      refresh_token: tokens.refresh_token,
      scope: tokens.scope ?? '',
      token_type: tokens.token_type ?? undefined,
      channelId: match!.id,
      channelTitle: match!.title,
      obtainedAt: new Date().toISOString(),
      clientIdSuffix: cfg.clientId.slice(-12),
      testingMode: env.YOUTUBE_OAUTH_TESTING_MODE,
      oauthMode: 'desktop',
    }, tokenStoreOptions(env));
    return { channelId: match!.id, channelTitle: match!.title, tokenFile };
  } finally {
    server.close();
  }
}
