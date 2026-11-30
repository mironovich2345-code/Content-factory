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
  'ai-career': { title: 'AI Career', url: 'https://mironovich.pro/' },
} as const;

export interface PlatformCtaConfig {
  /** Текст коммерческого финала (если площадка его допускает). */
  commercialText: (keyword: string) => string;
  /** Нейтральная концовка (без продукта и ссылки). */
  neutralText: string;
  utmSource: string;
}

export const PLATFORM_CTA: Record<Platform, PlatformCtaConfig> = {
  instagram: {
    commercialText: (k) => `Напишите «${k}» в директ — пришлю ссылку`,
    neutralText: 'Подписывайтесь — Геннадий разберёт ещё',
    utmSource: 'instagram',
  },
  youtube: {
    commercialText: (k) => `Хотите так же? Ссылка в описании · кодовое слово «${k}»`,
    neutralText: 'Подписывайтесь — Геннадий разберёт ещё',
    utmSource: 'youtube',
  },
  telegram: {
    commercialText: (k) => `Напишите «${k}» — пришлю ссылку на AI Career`,
    neutralText: 'Подписывайтесь — Геннадий разберёт ещё',
    utmSource: 'telegram',
  },
};

export interface ResolvedCta {
  show: boolean;
  commercial: boolean;
  text: string;
  keyword: string;
  /** Ссылка с UTM (для описания/ChatPlace), только для коммерческого финала. */
  url?: string;
  /** Ролик с этим финалом считается рекламой (для политики публикации). */
  containsAdvertising: boolean;
  /** Почему коммерческий финал отключён (если отключён). */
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

export function resolveCta(ep: EpisodeT, platform: Platform): ResolvedCta {
  const cfg = PLATFORM_CTA[platform];
  const o = ep.cta.overrides[platform] ?? {};
  const enabled = o.enabled ?? ep.cta.enabled;
  if (!enabled) return { show: false, commercial: false, text: '', keyword: ep.cta.keyword, containsAdvertising: false, reason: 'CTA отключён в сценарии' };
  let commercial = ep.cta.commercial;
  let reason: string | undefined;
  // Telegram не входит в политику площадок публикации CF-01: реклама там допустима с маркировкой (решение — владельца).
  const allowed = platform === 'telegram' ? true : ADVERTISING_ALLOWED[platform];
  if (commercial && !allowed) {
    commercial = false;
    reason = `коммерческий финал на площадке ${platform} запрещён политикой рекламы`;
  }
  if (!commercial) {
    return { show: true, commercial: false, text: o.text ?? cfg.neutralText, keyword: ep.cta.keyword, containsAdvertising: false, reason: reason ?? 'коммерческий финал отключён' };
  }
  const product = PRODUCTS[ep.cta.product as keyof typeof PRODUCTS] ?? PRODUCTS['ai-career'];
  return {
    show: true,
    commercial: true,
    text: o.text ?? cfg.commercialText(ep.cta.keyword),
    keyword: ep.cta.keyword,
    url: buildUtmUrl(product.url, { source: cfg.utmSource, campaign: ep.cta.product, content: `${ep.id}_${ep.version}` }),
    containsAdvertising: true,
  };
}
