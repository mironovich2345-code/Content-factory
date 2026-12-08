import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Env } from '../config/env.js';
import { verifySignature } from './funnel.js';
import type { FunnelService } from './service.js';

/**
 * POST /funnel/events — подписанный webhook источников воронки (сайт, ChatPlace, оплата).
 * Заголовок X-CF-Signature = HMAC-SHA256(тело, FUNNEL_WEBHOOK_SECRET), hex. Без секрета эндпоинт выключен (404).
 */
export async function handleFunnel(h: { env: Env; service: () => FunnelService | undefined }, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== '/funnel/events') return false;
  const out = (status: number, body: unknown) => {
    const t = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(t) });
    res.end(t);
    return true;
  };
  const secret = h.env.FUNNEL_WEBHOOK_SECRET;
  if (!secret) return out(404, { error: 'NOT_FOUND' });
  if (req.method !== 'POST') return out(405, { error: 'METHOD_NOT_ALLOWED' });
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 4096) return out(413, { error: 'BODY_TOO_LARGE' });
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const sig = req.headers['x-cf-signature'];
  if (!verifySignature(secret, raw, Array.isArray(sig) ? sig[0] : sig)) return out(401, { error: 'BAD_SIGNATURE' });
  const svc = h.service();
  if (!svc) return out(503, { error: 'NOT_READY' });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return out(400, { error: 'BAD_JSON' });
  }
  const r = await svc.ingest((body && typeof body === 'object' ? body : {}) as Record<string, unknown>);
  return 'error' in r ? out(422, r) : out(200, r);
}
