import { ADVERTISING_ALLOWED } from '../../core/publishing.js';
import type { EpisodeT } from './schema.js';

/**
 * Коммерческий финал (CTA) по площадкам + UTM-атрибуция.
 *
 * Воронка: зритель пишет кодовое слово «КАК» → существующий ChatPlace владельца присылает ссылку
 * на AI Career (MIRONOVICH.PRO). Собственной рассылки в Direct Content Factory не делает.
 *
 * Instagram: коммерческий финал ЗАПРЕЩЁН той же политикой, что и рекламные публикации
 * (ADVERTISING_ALLOWED.instagram = false). Вместо него — нейтральная концовка без продукта.
 */

export type Platform = 'instagram' | 'youtube' | 'telegram';
export const PLATFORMS: readonly Platform[] = ['instagram', 'youtube', 'telegram'];

export const PRODUCTS = {
  'ai-career': {
    title: 'AI Career',
    subtitle: 'Как стать ценнее для компании с помощью ИИ',
    url: 'https://mironovich.pro/',
    // Цена продукта (1 993 ₽) в роликах НЕ указывается — правило проверяется валидатором.
  },
} as const;

/**
 * Механика коммерческого финала:
 *  - chatplace: «Напишите КАК в комментариях — пришлю ссылку в Direct». Только на площадках, где владелец
 *    ПОДТВЕРДИЛ интеграцию ChatPlace (CHATPLACE_CONFIRMED_PLATFORMS). По умолчанию — ни на одной.
 *  - link: ссылка в описании/под постом с UTM, без обещания отправки в Direct.
 *  - none: нейтральная концовка без продукта (в т.ч. Instagram по политике рекламы).
 */
export type CtaMechanism = 'chatplace' | 'link' | 'none';

export interface PlatformCtaConfig {
  chatplaceText: (keyword: string) => string;
  linkText: string;
  neutralText: string;
  utmSource: string;
}

export const PLATFORM_CTA: Record<Platform, PlatformCtaConfig> = {
  instagram: {
    chatplaceText: (k) => `Напишите «${k}» в комментариях — пришлю ссылку в Direct`,
    linkText: 'Как стать ценнее для компании с ИИ — ссылка в профиле',
    neutralText: 'Узнал себя? Подписывайся — Геннадий разберёт ещё',
    utmSource: 'instagram',
  },
  youtube: {
    chatplaceText: (k) => `Напишите «${k}» в комментариях — пришлю ссылку`,
    linkText: 'Как стать ценнее для компании с ИИ — ссылка в описании',
    neutralText: 'Узнал себя? Подписывайся — Геннадий разберёт ещё',
    utmSource: 'youtube',
  },
  telegram: {
    chatplaceText: (k) => `Напишите «${k}» в комментариях — пришлю ссылку в личные сообщения`,
    linkText: 'Как стать ценнее для компании с ИИ — ссылка под видео',
    neutralText: 'Узнал себя? Подписывайся — Геннадий разберёт ещё',
    utmSource: 'telegram',
  },
};

export interface ResolvedCta {
  show: boolean;
  commercial: boolean;
  mechanism: CtaMechanism;
  text: string;
  /** Кодовое слово показывается только при подтверждённой интеграции ChatPlace. */
  keyword?: string;
  productTitle?: string;
  productSubtitle?: string;
  /** Ссылка с UTM (для описания/ChatPlace), только для коммерческого финала. */
  url?: string;
  /** Ролик с этим финалом считается рекламой (для политики публикации). */
  containsAdvertising: boolean;
  /** Почему коммерческий финал отключён или ограничен. */
  reason?: string;
}

export function buildUtmUrl(base: string, p: { source: string; medium?: string; campaign: string; content: string }): string {
  const u = new URL(base);
  u.searchParams.set('utm_source', p.source);
  u.searchParams.set('utm_medium', p.medium ?? 'short_video');
  u.searchParams.set('utm_campaign', p.campaign);
  u.searchParams.set('utm_content', p.content);
  return u.toString();
}

/** Площадки с подтверждённой интеграцией ChatPlace из строки "instagram,telegram". */
export function parseChatplacePlatforms(value: string | undefined): Platform[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is Platform => (PLATFORMS as readonly string[]).includes(s));
}

export function resolveCta(ep: EpisodeT, platform: Platform, opts: { chatplaceConfirmed?: readonly Platform[] } = {}): ResolvedCta {
  const cfg = PLATFORM_CTA[platform];
  const o = ep.cta.overrides[platform] ?? {};
  const enabled = o.enabled ?? ep.cta.enabled;
  if (!enabled) return { show: false, commercial: false, mechanism: 'none', text: '', containsAdvertising: false, reason: 'CTA отключён в сценарии' };
  let commercial = ep.cta.commercial;
  let reason: string | undefined;
  // Telegram не входит в политику площадок публикации CF-01: реклама там допустима с маркировкой (решение — владельца).
  const allowed = platform === 'telegram' ? true : ADVERTISING_ALLOWED[platform];
  if (commercial && !allowed) {
    commercial = false;
    reason = `коммерческий финал на площадке ${platform} запрещён политикой рекламы`;
  }
  if (!commercial) {
    return { show: true, commercial: false, mechanism: 'none', text: o.text ?? cfg.neutralText, containsAdvertising: false, reason: reason ?? 'коммерческий финал отключён' };
  }
  const product = PRODUCTS[ep.cta.product as keyof typeof PRODUCTS] ?? PRODUCTS['ai-career'];
  const url = buildUtmUrl(product.url, { source: cfg.utmSource, campaign: ep.cta.product, content: `${ep.id}_${ep.version}` });
  const chatplace = (opts.chatplaceConfirmed ?? []).includes(platform);
  return {
    show: true,
    commercial: true,
    mechanism: chatplace ? 'chatplace' : 'link',
    text: o.text ?? (chatplace ? cfg.chatplaceText(ep.cta.keyword) : cfg.linkText),
    keyword: chatplace ? ep.cta.keyword : undefined,
    productTitle: product.title,
    productSubtitle: product.subtitle,
    url,
    containsAdvertising: true,
    reason: chatplace ? undefined : 'интеграция ChatPlace на площадке не подтверждена — ссылка без обещания отправки в Direct',
  };
}
