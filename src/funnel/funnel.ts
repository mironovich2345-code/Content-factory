import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FunnelEvent, FunnelState } from './types.js';

/**
 * CF-06.7: воронка «ролик → переход → заявка → оплата AI Career».
 *
 * Принципы (ничего не выдумывается):
 *  - метрика появляется только из события, пришедшего от подключённого источника (подписанный webhook);
 *  - нет событий или источник не подключён — в Mini App так и написано, а не нули «как будто продаж нет»;
 *  - конверсии считаются только когда есть и числитель, и знаменатель из реальных данных;
 *  - каждое событие несёт идентификаторы ролика, площадки и рубрики (UTM), дубли отбрасываются по ключу дедупликации.
 *
 * Контракт источников: ChatPlace (заявки по ключевому слову), сайт mironovich.pro (переходы по UTM-ссылке), оплата
 * AI Career (платёжная система/CRM). Все они присылают подписанные события на POST /funnel/events; конкретные
 * возможности их webhook-ов владелец подтверждает в кабинетах — здесь эндпоинты внешних систем не выдумываются.
 */

export const FUNNEL_SOURCES = ['site', 'chatplace', 'payments'] as const;
export type FunnelSource = (typeof FUNNEL_SOURCES)[number];
export const SOURCE_LABEL: Record<FunnelSource, string> = { site: 'Сайт mironovich.pro (переходы)', chatplace: 'ChatPlace (заявки)', payments: 'Оплата AI Career' };
const EVENT_SOURCE: Record<FunnelEvent['type'], FunnelSource> = { click: 'site', lead: 'chatplace', payment: 'payments' };

export const emptyFunnel = (): FunnelState => ({ events: {}, sources: {} });

/** UTM-метки ссылки в описании ролика: по ним сайт и платёжная система определяют ролик, площадку и рубрику. */
export function buildUtm(o: { projectId: string; platform: 'youtube' | 'instagram'; rubric: string }): Record<'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_content', string> {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
  return { utm_source: o.platform, utm_medium: o.platform === 'youtube' ? 'shorts' : 'reels', utm_campaign: slug(o.rubric), utm_content: slug(o.projectId) };
}

export function withUtm(url: string, utm: Record<string, string>): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(utm)) u.searchParams.set(k, v);
  return u.toString();
}

/** Подпись тела запроса (HMAC-SHA256, hex) общим секретом источника. */
export function signBody(secret: string, raw: string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}
export function verifySignature(secret: string, raw: string, sig: string | undefined): boolean {
  if (!secret || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(signBody(secret, raw), 'hex'));
}

export interface RawEvent {
  type?: unknown;
  /** Внешний идентификатор события/заказа/заявки — основа дедупликации. */
  ref?: unknown;
  at?: unknown;
  projectId?: unknown;
  platform?: unknown;
  rubric?: unknown;
  amountRub?: unknown;
}

/** Разбор события: возвращает событие или причину отказа. Неполные события не принимаются. */
export function parseEvent(raw: RawEvent, now: Date): { event: FunnelEvent } | { error: string } {
  const type = raw.type;
  if (type !== 'click' && type !== 'lead' && type !== 'payment') return { error: 'type: click | lead | payment' };
  if (typeof raw.ref !== 'string' || !/^[\w.:-]{1,80}$/.test(raw.ref)) return { error: 'ref: уникальный идентификатор события (1–80 символов)' };
  if (typeof raw.projectId !== 'string' || !/^[\w-]{1,40}$/.test(raw.projectId)) return { error: 'projectId (utm_content) обязателен' };
  if (raw.platform !== 'youtube' && raw.platform !== 'instagram') return { error: 'platform (utm_source): youtube | instagram' };
  const rubric = typeof raw.rubric === 'string' && /^[\w-]{1,40}$/.test(raw.rubric) ? raw.rubric : 'unknown';
  let amountRub: number | undefined;
  if (type === 'payment') {
    if (typeof raw.amountRub !== 'number' || !Number.isFinite(raw.amountRub) || raw.amountRub <= 0 || raw.amountRub > 10_000_000) return { error: 'amountRub: положительная сумма оплаты' };
    amountRub = Math.round(raw.amountRub * 100) / 100;
  }
  const at = typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at)) && Date.parse(raw.at) <= now.getTime() + 5 * 60_000 ? new Date(raw.at).toISOString() : now.toISOString();
  return { event: { id: `${EVENT_SOURCE[type]}:${type}:${raw.ref}`, type, source: EVENT_SOURCE[type], ref: raw.ref, at, projectId: raw.projectId, platform: raw.platform, rubric, ...(amountRub !== undefined ? { amountRub } : {}) } };
}

/** Запись события с дедупликацией: повтор того же ref не увеличивает счётчики. */
export function recordEvent(f: FunnelState, e: FunnelEvent, now: Date): 'added' | 'duplicate' {
  const s = (f.sources[e.source] ??= { connected: true, lastEventAt: now.toISOString(), received: 0, duplicates: 0 });
  s.connected = true;
  s.lastEventAt = now.toISOString();
  if (f.events[e.id]) {
    s.duplicates++;
    return 'duplicate';
  }
  f.events[e.id] = e;
  s.received++;
  return 'added';
}

export interface FunnelRow {
  key: string;
  label: string;
  clicks: number;
  leads: number;
  payments: number;
  revenueRub: number;
}

export interface FunnelReport {
  sources: { id: FunnelSource; label: string; status: 'connected' | 'not_connected'; lastEventAt?: string; received: number; duplicates: number }[];
  totals: { clicks?: number; leads?: number; payments?: number; revenueRub?: number };
  /** Конверсии — только если источники обеих ступеней подключены и знаменатель > 0. */
  rates: { clickToLeadPct?: number; leadToPaymentPct?: number };
  byPlatform: FunnelRow[];
  byRubric: FunnelRow[];
  byVideo: FunnelRow[];
  notes: string[];
}

export function funnelReport(f: FunnelState | undefined, labels: { video: (id: string) => string; rubric: (id: string) => string }): FunnelReport {
  const st = f ?? emptyFunnel();
  const connected = (s: FunnelSource) => !!st.sources[s]?.connected;
  const events = Object.values(st.events);
  const sum = (type: FunnelEvent['type']) => events.filter((e) => e.type === type);
  const group = (keyOf: (e: FunnelEvent) => string, label: (k: string) => string): FunnelRow[] => {
    const m = new Map<string, FunnelRow>();
    for (const e of events) {
      const k = keyOf(e);
      const r = m.get(k) ?? { key: k, label: label(k), clicks: 0, leads: 0, payments: 0, revenueRub: 0 };
      if (e.type === 'click') r.clicks++;
      else if (e.type === 'lead') r.leads++;
      else {
        r.payments++;
        r.revenueRub = Math.round((r.revenueRub + (e.amountRub ?? 0)) * 100) / 100;
      }
      m.set(k, r);
    }
    return [...m.values()].sort((a, b) => b.revenueRub - a.revenueRub || b.leads - a.leads || b.clicks - a.clicks);
  };
  const clicks = sum('click').length;
  const leads = sum('lead').length;
  const payments = sum('payment');
  const revenue = Math.round(payments.reduce((a, e) => a + (e.amountRub ?? 0), 0) * 100) / 100;
  const notes: string[] = [];
  for (const s of FUNNEL_SOURCES) if (!connected(s)) notes.push(`${SOURCE_LABEL[s]}: источник не подключён — данных нет (это не «ноль»)`);
  return {
    sources: FUNNEL_SOURCES.map((id) => ({ id, label: SOURCE_LABEL[id], status: connected(id) ? 'connected' : 'not_connected', lastEventAt: st.sources[id]?.lastEventAt, received: st.sources[id]?.received ?? 0, duplicates: st.sources[id]?.duplicates ?? 0 })),
    totals: { ...(connected('site') ? { clicks } : {}), ...(connected('chatplace') ? { leads } : {}), ...(connected('payments') ? { payments: payments.length, revenueRub: revenue } : {}) },
    rates: {
      ...(connected('site') && connected('chatplace') && clicks > 0 ? { clickToLeadPct: Math.round((leads / clicks) * 1000) / 10 } : {}),
      ...(connected('chatplace') && connected('payments') && leads > 0 ? { leadToPaymentPct: Math.round((payments.length / leads) * 1000) / 10 } : {}),
    },
    byPlatform: group((e) => e.platform, (k) => (k === 'youtube' ? 'YouTube' : 'Instagram')),
    byRubric: group((e) => e.rubric, labels.rubric),
    byVideo: group((e) => e.projectId, labels.video).slice(0, 20),
    notes,
  };
}
