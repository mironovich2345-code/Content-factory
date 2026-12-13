import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { CheckResult } from '../adapters/types.js';
import { INTEGRATIONS, type IntegrationName, runCheck } from '../cli/commands/check.js';
import { buildContext } from '../cli/context.js';
import type { Env } from '../config/env.js';
import { CURRENT_STAGE } from '../core/publishing.js';
import { redact } from '../core/redact.js';
import { handleExec, type ExecExchange } from '../gptnative/exchange.js';
import { galleryLink, handleGallery } from './gallery.js';
import { handleMiniApp } from '../miniapp/http.js';
import type { MiniAppService } from '../miniapp/service.js';
import { handleFunnel } from '../funnel/http.js';
import type { FunnelService } from '../funnel/service.js';
import { CALLBACK_PATH, createAuthLink, handleCallback, publicBaseUrl, type WebAuthDeps } from './youtubeWebAuth.js';

/**
 * HTTP-сервис Content Factory на Railway. Панели управления нет.
 *
 *  GET  /healthz                    — проверка живости (без внешних запросов и секретов)
 *  POST /admin/checks               — бесплатные проверки интеграций (Bearer ADMIN_TOKEN)
 *  POST /admin/youtube/auth-link    — одноразовая ссылка авторизации YouTube (Bearer ADMIN_TOKEN)
 *  GET  /oauth/youtube/callback     — возврат из Google (одноразовый state)
 *
 * Платных операций, публикаций и отправки сообщений через HTTP нет.
 */

export interface AppOptions {
  /** Подмена проверок и OAuth-зависимостей в тестах. */
  runChecks?: (only: readonly IntegrationName[]) => Promise<CheckResult[]>;
  oauthDeps?: WebAuthDeps;
  log?: (line: string) => void;
  /** CF-05.2: Mini App; сервис появляется после запуска бота. */
  miniApp?: () => MiniAppService | undefined;
  funnel?: () => FunnelService | undefined;
  now?: () => number;
  /** CF-09.7: обмен с внешним исполнителем. Не задан (по умолчанию) — маршруты /cf09/exec/* не существуют. */
  exec?: ExecExchange;
}

export const MIN_ADMIN_TOKEN_LENGTH = 32;
const AUTH_WINDOW_MS = 15 * 60_000;
const AUTH_MAX_FAILS = 10;
const MAX_BODY = 16 * 1024;
const MAX_PKG_BODY = 40 * 1024 * 1024;

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000',
};

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8'): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function page(title: string, message: string): string {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p></body></html>`;
}

export function clientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

/** Сравнение токена за постоянное время (через sha256, чтобы длины совпадали). */
export function tokenMatches(expected: string, provided: string): boolean {
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(provided).digest();
  return timingSafeEqual(a, b);
}

class FailLimiter {
  private readonly fails = new Map<string, number[]>();
  constructor(private readonly now: () => number = () => Date.now()) {}
  blocked(ip: string): boolean {
    const t = this.now();
    const list = (this.fails.get(ip) ?? []).filter((x) => t - x < AUTH_WINDOW_MS);
    this.fails.set(ip, list);
    return list.length >= AUTH_MAX_FAILS;
  }
  fail(ip: string): void {
    const list = this.fails.get(ip) ?? [];
    list.push(this.now());
    this.fails.set(ip, list);
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createApp(env: Env, opts: AppOptions = {}): Server {
  const log = opts.log ?? ((l: string) => console.log(redact(l)));
  const limiter = new FailLimiter();
  let checksRunning = false;
  const runChecks = opts.runChecks ?? ((only) => runCheck(buildContext(env), only));
  const adminEnabled = Boolean(env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= MIN_ADMIN_TOKEN_LENGTH);

  /** На Railway TLS завершается на прокси; требуем, чтобы исходный запрос был по HTTPS. */
  const insecure = (req: IncomingMessage) => env.IS_RAILWAY && req.headers['x-forwarded-proto'] !== 'https';

  function authorize(req: IncomingMessage, res: ServerResponse): boolean {
    if (!adminEnabled) {
      send(res, 503, { error: 'ADMIN_DISABLED', message: `ADMIN_TOKEN не задан или короче ${MIN_ADMIN_TOKEN_LENGTH} символов` });
      return false;
    }
    if (insecure(req)) {
      send(res, 403, { error: 'HTTPS_REQUIRED' });
      return false;
    }
    const ip = clientIp(req);
    if (limiter.blocked(ip)) {
      send(res, 429, { error: 'TOO_MANY_ATTEMPTS', message: 'слишком много неудачных попыток; повторите через 15 минут' });
      return false;
    }
    const h = req.headers.authorization ?? '';
    const m = /^Bearer\s+(.+)$/.exec(h);
    if (!m || !tokenMatches(env.ADMIN_TOKEN!, m[1]!.trim())) {
      limiter.fail(ip);
      send(res, 401, { error: 'UNAUTHORIZED' }, 'application/json; charset=utf-8');
      return false;
    }
    return true;
  }

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.on('finish', () => log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`));
    try {
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return send(res, 200, { status: 'ok', service: 'content-factory', stage: CURRENT_STAGE, uptimeSec: Math.round(process.uptime()) });
      }
      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, 'Content Factory: служебный сервис. Публичной панели нет.\n', 'text/plain; charset=utf-8');
      }

      if (opts.exec && url.pathname.startsWith('/cf09/exec/')) {
        if (insecure(req)) return send(res, 403, { error: 'HTTPS_REQUIRED' });
        // тело — только для сдачи результата/сбоя (до 40 МБ); остальные запросы без тела; авторизация — отзываемый токен обмена
        const hdr = (n: string) => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v; };
        const chunks: Buffer[] = []; let size = 0;
        if (req.method === 'POST') for await (const c of req) { size += (c as Buffer).length; if (size > MAX_PKG_BODY) return send(res, 413, { error: 'TOO_LARGE' }); chunks.push(c as Buffer); }
        const r = await handleExec(opts.exec, { method: req.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), authorization: hdr('authorization'), filename: hdr('x-filename'), sig: hdr('x-job-sig'), body: Buffer.concat(chunks) });
        if (!r) return send(res, 404, { error: 'NOT_FOUND' });
        if (r.file) { const buf = readFileSync(r.file); res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/gzip', 'Content-Length': buf.length }); return void res.end(buf); }
        if (r.status === 204) { res.writeHead(204, SECURITY_HEADERS); return void res.end(); }
        return send(res, r.status, r.json ?? {});
      }
      if (url.pathname === '/admin/checks') {
        if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        if (!authorize(req, res)) return;
        const raw = await readBody(req);
        let only: IntegrationName[] = [...INTEGRATIONS];
        if (raw.trim()) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            return send(res, 400, { error: 'BAD_JSON' });
          }
          const list = (parsed as { only?: unknown }).only;
          if (list !== undefined) {
            if (!Array.isArray(list) || list.some((x) => !INTEGRATIONS.includes(x as IntegrationName))) {
              return send(res, 400, { error: 'BAD_INTEGRATION', allowed: INTEGRATIONS });
            }
            only = list as IntegrationName[];
          }
        }
        if (checksRunning) return send(res, 409, { error: 'CHECKS_RUNNING' });
        checksRunning = true;
        try {
          const results = await runChecks(only);
          return send(res, 200, JSON.parse(redact(JSON.stringify({ at: new Date().toISOString(), paidRequests: 0, results }))));
        } finally {
          checksRunning = false;
        }
      }

      if (url.pathname === '/admin/youtube/auth-link') {
        if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        if (!authorize(req, res)) return;
        try {
          return send(res, 200, createAuthLink(env));
        } catch (e) {
          return send(res, 400, { error: 'AUTH_LINK_UNAVAILABLE', message: redact(String((e as Error)?.message ?? e)) });
        }
      }

      if (url.pathname === CALLBACK_PATH) {
        if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        if (insecure(req)) return send(res, 403, page('Требуется HTTPS', 'Откройте ссылку по HTTPS.'), 'text/html; charset=utf-8');
        const ip = clientIp(req);
        if (limiter.blocked(ip)) return send(res, 429, page('Слишком много попыток', 'Повторите через 15 минут.'), 'text/html; charset=utf-8');
        const outcome = await handleCallback(env, url.searchParams, opts.oauthDeps);
        if (outcome.logCode === 'OAUTH_BAD_STATE') limiter.fail(ip);
        log(`youtube oauth callback: ${outcome.logCode}`);
        return send(res, outcome.status, page(outcome.title, outcome.message), 'text/html; charset=utf-8');
      }

      if (url.pathname === '/admin/gallery/link') {
        if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        if (!authorize(req, res)) return;
        return send(res, 200, galleryLink(env, publicBaseUrl(env)));
      }

      if (await handleFunnel({ env, service: opts.funnel ?? (() => undefined) }, req, res, url)) return;

      if (await handleMiniApp({ env, service: opts.miniApp ?? (() => undefined), insecure, ip: clientIp, now: opts.now }, req, res, url)) return;

      if (handleGallery(env, req, res, url, { secure: env.IS_RAILWAY, insecureRequest: insecure(req) })) return;

      return send(res, 404, { error: 'NOT_FOUND' });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      log(`error ${req.method} ${url.pathname}: ${redact(String((e as Error)?.message ?? e))}`);
      if (!res.headersSent) send(res, status, { error: status === 413 ? 'BODY_TOO_LARGE' : 'INTERNAL' });
    }
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  return server;
}

/** Корректная остановка: перестать принимать запросы, дождаться текущих, затем выйти. */
export function gracefulShutdown(server: Server, opts: { timeoutMs?: number; log?: (l: string) => void } = {}): Promise<void> {
  const log = opts.log ?? console.log;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      log('shutdown: таймаут ожидания, закрываю оставшиеся соединения');
      server.closeAllConnections();
      resolve();
    }, opts.timeoutMs ?? 20_000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
    server.closeIdleConnections();
  });
}
