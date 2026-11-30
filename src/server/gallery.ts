import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { type Env, resolveProjectPath } from '../config/env.js';

/**
 * Character Gallery — защищённый предпросмотр материалов (не админ-панель).
 *
 * Доступ: одноразовая ссылка (cf gallery:link или POST /admin/gallery/link с ADMIN_TOKEN) →
 * GET /gallery/login?token=… → подписанная HttpOnly-cookie (12 ч, Path=/gallery) → /gallery/.
 * Файлы раздаются только из <CF_DATA_DIR>/gallery, только по белому списку расширений.
 */

export const GALLERY_PREFIX = '/gallery';
export const LINK_TTL_MS = 15 * 60_000;
export const SESSION_TTL_SEC = 12 * 3600;
const COOKIE = 'cf_gallery';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.json': 'application/json; charset=utf-8',
};

export function galleryDir(env: Env): string {
  return path.join(resolveProjectPath(env.CF_DATA_DIR), 'gallery');
}

function sessionKey(env: Env): Buffer {
  if (!env.ADMIN_TOKEN) throw new Error('ADMIN_TOKEN не задан');
  return createHmac('sha256', env.ADMIN_TOKEN).update('cf-gallery-session-v1').digest();
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Одноразовые токены входа (хранятся только хеши, TTL 15 мин). */
export class GalleryLinkStore {
  constructor(
    readonly file: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static forEnv(env: Env): GalleryLinkStore {
    return new GalleryLinkStore(path.join(resolveProjectPath(env.CF_DATA_DIR), 'oauth', 'gallery-links.json'));
  }

  private read(): Array<{ h: string; exp: number }> {
    if (!existsSync(this.file)) return [];
    try {
      return (JSON.parse(readFileSync(this.file, 'utf8')) as Array<{ h: string; exp: number }>).filter((x) => x.exp > this.now());
    } catch {
      return [];
    }
  }

  private write(list: Array<{ h: string; exp: number }>): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(list), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  create(): { token: string; expiresAt: number } {
    const token = randomBytes(32).toString('base64url');
    const exp = this.now() + LINK_TTL_MS;
    this.write([...this.read().slice(-4), { h: sha256(token), exp }]);
    return { token, expiresAt: exp };
  }

  consume(token: string | null): boolean {
    if (!token || token.length > 200) return false;
    const h = Buffer.from(sha256(token), 'hex');
    const list = this.read();
    const i = list.findIndex((x) => {
      const b = Buffer.from(x.h, 'hex');
      return b.length === h.length && timingSafeEqual(b, h);
    });
    if (i < 0) return false;
    list.splice(i, 1);
    this.write(list);
    return true;
  }
}

export function signSession(env: Env, nowSec = Math.floor(Date.now() / 1000)): string {
  const exp = nowSec + SESSION_TTL_SEC;
  const sig = createHmac('sha256', sessionKey(env)).update(`gallery:${exp}`).digest('base64url');
  return `${exp}.${sig}`;
}

export function verifySession(env: Env, value: string | undefined, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!value || !env.ADMIN_TOKEN) return false;
  const [expStr, sig] = value.split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < nowSec || !sig) return false;
  const expected = createHmac('sha256', sessionKey(env)).update(`gallery:${exp}`).digest();
  const got = Buffer.from(sig, 'base64url');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

export function galleryLink(env: Env, base: string | undefined): { url: string; expiresAt: string } {
  const { token, expiresAt } = GalleryLinkStore.forEnv(env).create();
  const origin = base ?? `http://localhost:${env.PORT}`;
  return { url: `${origin}${GALLERY_PREFIX}/login?token=${token}`, expiresAt: new Date(expiresAt).toISOString() };
}

const HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
};

function deny(res: ServerResponse, status: number, text: string): void {
  const body = `<!doctype html><meta charset="utf-8"><title>Character Gallery</title><body style="font-family:system-ui;padding:2rem;background:#F3EBDD"><h2>Character Gallery</h2><p>${text}</p></body>`;
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}

/**
 * Обработка /gallery/*. Возвращает false, если путь не относится к галерее.
 * `secure` — выставлять ли флаг Secure у cookie (на Railway — да).
 */
export function handleGallery(env: Env, req: IncomingMessage, res: ServerResponse, url: URL, opts: { secure: boolean; insecureRequest: boolean }): boolean {
  if (url.pathname !== GALLERY_PREFIX && !url.pathname.startsWith(`${GALLERY_PREFIX}/`)) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    deny(res, 405, 'Метод не поддерживается.');
    return true;
  }
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32) {
    deny(res, 503, 'Галерея выключена: не задан ADMIN_TOKEN.');
    return true;
  }
  if (opts.insecureRequest) {
    deny(res, 403, 'Требуется HTTPS.');
    return true;
  }
  if (url.pathname === `${GALLERY_PREFIX}/login`) {
    if (!GalleryLinkStore.forEnv(env).consume(url.searchParams.get('token'))) {
      deny(res, 401, 'Ссылка недействительна или уже использована. Получите новую: cf gallery:link');
      return true;
    }
    const cookie = `${COOKIE}=${signSession(env)}; Path=${GALLERY_PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SEC}${opts.secure ? '; Secure' : ''}`;
    res.writeHead(302, { ...HEADERS, 'Set-Cookie': cookie, Location: `${GALLERY_PREFIX}/` });
    res.end();
    return true;
  }
  if (!verifySession(env, readCookie(req, COOKIE))) {
    deny(res, 401, 'Доступ только по одноразовой ссылке владельца: cf gallery:link');
    return true;
  }
  const rel = url.pathname === GALLERY_PREFIX || url.pathname === `${GALLERY_PREFIX}/` ? 'index.html' : decodeURIComponent(url.pathname.slice(GALLERY_PREFIX.length + 1));
  if (!/^[A-Za-z0-9._-]+$/.test(rel) || rel.startsWith('.')) {
    deny(res, 404, 'Не найдено.');
    return true;
  }
  const ext = path.extname(rel).toLowerCase();
  const file = path.join(galleryDir(env), rel);
  if (!TYPES[ext] || !existsSync(file)) {
    deny(res, 404, rel === 'index.html' ? 'Галерея ещё не собрана: cf gallery:build' : 'Не найдено.');
    return true;
  }
  const size = statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && ext === '.mp4') {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { ...HEADERS, 'Content-Range': `bytes */${size}` });
      res.end();
      return true;
    }
    res.writeHead(206, { ...HEADERS, 'Content-Type': TYPES[ext]!, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file, { start, end }).pipe(res);
    return true;
  }
  res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[ext]!, 'Content-Length': size, 'Accept-Ranges': ext === '.mp4' ? 'bytes' : 'none' });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
  return true;
}
