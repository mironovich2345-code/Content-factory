import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isOwner } from '../adapters/telegram.js';
import type { Env } from '../config/env.js';
import { resolveProjectPath } from '../config/env.js';
import { redact } from '../core/redact.js';
import { verifyInitData } from './auth.js';
import { renderPage } from './page.js';
import type { MiniAppService } from './service.js';

/**
 * HTTP-часть Mini App (CF-05.2): страница /app (без данных), /app/api/* (только с подписанным initData владельца),
 * /app/media/:id (подписанная ссылка на видео). Платных операций нигде нет, кроме явного подтверждения сметы (confirm).
 */

const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_MAX = 20;
const fails = new Map<string, number[]>();

function failBlocked(ip: string, now: number): boolean {
  const list = (fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  fails.set(ip, list);
  return list.length >= FAIL_MAX;
}
function failAdd(ip: string, now: number): void {
  fails.set(ip, [...(fails.get(ip) ?? []), now]);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': API_CSP, 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

async function body(req: IncomingMessage, limit = 8 * 1024): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const v = JSON.parse(raw) as unknown;
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export interface MiniAppHttp {
  env: Env;
  service: () => MiniAppService | undefined;
  insecure: (req: IncomingMessage) => boolean;
  ip: (req: IncomingMessage) => string;
  now?: () => number;
}

/** true — запрос обработан. */
export async function handleMiniApp(h: MiniAppHttp, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  if (path !== '/app' && !path.startsWith('/app/')) return false;
  const env = h.env;
  if (!env.MINIAPP_ENABLED) {
    json(res, 404, { error: 'NOT_FOUND' });
    return true;
  }
  if (h.insecure(req)) {
    json(res, 403, { error: 'HTTPS_REQUIRED' });
    return true;
  }
  const nowMs = (h.now ?? Date.now)();

  if (path === '/app' && req.method === 'GET') {
    const nonce = randomBytes(16).toString('base64');
    const html = renderPage(nonce);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      // страница встраивается только в Telegram; скрипт Telegram Web App — с telegram.org
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}' https://telegram.org; style-src 'nonce-${nonce}'; connect-src 'self'; media-src 'self'; img-src 'self' data:; frame-ancestors https://web.telegram.org https://*.telegram.org; base-uri 'none'; form-action 'none'`,
      'Content-Length': Buffer.byteLength(html),
    });
    res.end(html);
    return true;
  }

  const svc = h.service();

  if (path.startsWith('/app/media/') && req.method === 'GET') {
    const id = decodeURIComponent(path.slice('/app/media/'.length));
    if (!svc) return json(res, 503, { error: 'NOT_READY' }), true;
    const dl = url.searchParams.get('dl') === '1';
    if (!svc.mediaValid(dl ? `${id}:dl` : id, Number(url.searchParams.get('exp')), url.searchParams.get('sig') ?? '')) return json(res, 403, { error: 'FORBIDDEN' }), true;
    let abs: string | undefined;
    if (dl) {
      const t = await svc.downloadTarget(id);
      if ('error' in t) return json(res, t.status, { error: t.error }), true;
      abs = t.file;
    } else {
      const file = svc.videoFile(id);
      abs = file ? resolveProjectPath(file) : undefined;
    }
    if (!abs || !existsSync(abs)) return json(res, 404, { error: 'NOT_FOUND' }), true;
    const size = statSync(abs).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = size - 1;
    if (range) {
      if (range[1]) start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
      if (!range[1] && range[2]) {
        start = Math.max(0, size - Number(range[2]));
        end = size - 1;
      }
      if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }), res.end(), true;
    }
    res.writeHead(range ? 206 : 200, { ...(dl ? { 'Content-Disposition': `attachment; filename="${id.replace(/[^a-z0-9_-]/gi, '')}.mp4"` } : {}), 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
    createReadStream(abs, { start, end }).pipe(res);
    return true;
  }

  if (path.startsWith('/app/api/')) {
    const ip = h.ip(req);
    if (failBlocked(ip, nowMs)) return json(res, 429, { error: 'TOO_MANY_ATTEMPTS' }), true;
    const token = env.TELEGRAM_BOT_TOKEN;
    const raw = req.headers['x-telegram-init-data'];
    const init = verifyInitData(Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? ''), token ?? '', nowMs);
    if (!token || !init.ok) {
      failAdd(ip, nowMs);
      return json(res, 401, { error: 'UNAUTHORIZED', reason: init.ok ? 'no_token' : init.reason }), true;
    }
    // подписанный идентификатор должен быть в списке разрешённых владельцев; клиентским данным не доверяем
    if (!isOwner(env, init.userId)) {
      failAdd(ip, nowMs);
      return json(res, 403, { error: 'FORBIDDEN' }), true;
    }
    if (!svc) return json(res, 503, { error: 'NOT_READY', message: 'Бот ещё не запущен' }), true;
    try {
      const route = `${req.method} ${path.slice('/app/api/'.length)}`;
      switch (route) {
        case 'GET home':
          return json(res, 200, svc.home()), true;
        case 'GET content':
          return json(res, 200, svc.content()), true;
        case 'GET analytics':
          return json(res, 200, svc.analytics()), true;
        case 'GET settings':
          return json(res, 200, svc.settings()), true;
        case 'POST settings': {
          const r = await svc.saveSettings(await body(req));
          return json(res, 'error' in r ? 400 : 200, r), true;
        }
        case 'GET storage':
          return json(res, 200, svc.storage()), true;
        case 'GET costs':
          return json(res, 200, svc.costs()), true;
        case 'POST autonomy': {
          const r = await svc.saveAutonomy(init.userId, await body(req));
          return json(res, 'error' in r ? 400 : 200, r), true;
        }
        case 'POST emergency-stop':
          return json(res, 200, await svc.emergencyStop()), true;
        case 'POST publish-policy': {
          const r = await svc.savePublishPolicy(init.userId, await body(req));
          return json(res, 'error' in r ? 400 : 200, r), true;
        }
        case 'POST scripts/import': {
          // пакет до 100 сценариев — до 2,5 МБ JSON
          const b = await body(req, 2_500_000);
          if (typeof b.text !== 'string' || !b.text.trim()) return json(res, 400, { error: 'BAD_REQUEST', message: 'Нет текста пакета' }), true;
          return json(res, 200, await svc.importScripts(b.text, typeof b.fileName === 'string' ? b.fileName.slice(0, 80) : undefined)), true;
        }
        case 'GET video-link': {
          const id = new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? '';
          const r = svc.downloadLink(id);
          return json(res, 'error' in r ? 404 : 200, r), true;
        }
        case 'GET scripts/preview': {
          const id = new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? '';
          return json(res, 200, svc.scriptPreview(id)), true;
        }
        case 'POST scripts/action': {
          const r = (await svc.scriptAction(await body(req, 400_000))) as object;
          return json(res, 'error' in r ? 400 : 200, r), true;
        }
        case 'POST offer': {
          const b = await body(req);
          const count = typeof b.count === 'number' && b.count >= 1 && b.count <= 100 ? Math.floor(b.count) : undefined;
          const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 100) : undefined;
          return json(res, 200, await svc.offer(count, ids)), true;
        }
        case 'POST confirm': {
          const b = await body(req);
          const op = b.op === 'no' ? 'no' : b.op === 'go' ? 'go' : undefined;
          if (!op || typeof b.runId !== 'string' || typeof b.token !== 'string') return json(res, 400, { error: 'BAD_REQUEST' }), true;
          const r = await svc.confirm(b.runId, b.token, op);
          return json(res, 'error' in r ? 409 : 200, r), true;
        }
        case 'POST stop': {
          const b = await body(req);
          if (typeof b.runId !== 'string' || typeof b.token !== 'string') return json(res, 400, { error: 'BAD_REQUEST' }), true;
          const r = await svc.stop(b.runId, b.token);
          return json(res, 'error' in r ? 409 : 200, r), true;
        }
        default:
          return json(res, 404, { error: 'NOT_FOUND' }), true;
      }
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      return json(res, e instanceof SyntaxError ? 400 : status, { error: status === 413 ? 'BODY_TOO_LARGE' : 'INTERNAL', message: redact(String((e as Error).message)).slice(0, 120) }), true;
    }
  }
  json(res, 404, { error: 'NOT_FOUND' });
  return true;
}
