import { ADVERTISING_ALLOWED } from '../../core/publishing.js';
import type { EpisodeT } from './schema.js';

/**
 * CTA мультфильмов по площадкам.
 *
 * Воронка: комментарий «КАК» → существующий ChatPlace владельца отправляет материал в Direct →
 * там ссылка на продукт. Content Factory ничего не рассылает и не дублирует ChatPlace.
 * В ролике — только стандартная фраза CTA_STANDARD: без названия продукта, цены, покупки и платного обучения.
 * CTA-воронка показывается, только если: CTA включён (в сценарии и для площадки), площадка юридически
 * допускает её (CTA_LEGAL) и интеграция ChatPlace на площадке подтверждена владельцем. Иначе — нейтральная концовка.
 */

export type Platform = 'instagram' | 'youtube' | 'telegram';
export const PLATFORMS: readonly Platform[] = ['instagram', 'youtube', 'telegram'];

/** Внутренние данные продукта — только для атрибуции (UTM в настройках ChatPlace). В роликах не показываются. */
export const PRODUCTS = {
  'ai-career': { url: 'https://mironovich.pro/' },
} as const;

/**
 * Утверждённый стандарт CTA мультфильмов. Без названия продукта, цены, упоминаний покупки и платного обучения.
 * Материал в Direct отправляет существующая интеграция ChatPlace — Content Factory ничего не рассылает.
 */
export const CTA_STANDARD = (keyword: string) => `Напиши «${keyword}» в комментариях, и я отправлю тебе материал`;
export const CTA_NEUTRAL = 'Узнал себя? Подписывайся — Геннадий разберёт ещё';

/**
 * Юридические правила площадок для CTA-воронки. CTA ведёт в воронку продаж, поэтому для Instagram
 * он выключен той же политикой, что и реклама (ADVERTISING_ALLOWED.instagram = false): ограничения РФ касаются
 * самой площадки, и отсутствие платного продвижения не делает такой CTA допустимым.
 * Изменение — только в коде после юридической проверки и решения владельца.
 */
export const CTA_LEGAL: Record<Platform, { allowed: boolean; note: string }> = {
  instagram: { allowed: ADVERTISING_ALLOWED.instagram, note: 'реклама на ресурсах Meta в РФ запрещена; CTA-воронка выключена до юридической проверки' },
  youtube: { allowed: ADVERTISING_ALLOWED.youtube, note: 'перед публикацией — юридическая проверка (CF-05)' },
  telegram: { allowed: true, note: 'перед публикацией — юридическая проверка (CF-05)' },
};

export type CtaMechanism = 'chatplace' | 'none';

export interface ResolvedCta {
  show: boolean;
  mechanism: CtaMechanism;
  text: string;
  /** Кодовое слово показывается только при работающей воронке ChatPlace. */
  keyword?: string;
  /** Ссылка с UTM для настройки ChatPlace (не показывается в ролике). */
  attributionUrl?: string;
  /** Ролик с CTA-воронкой считается коммерческим (для политики публикации). */
  containsAdvertising: boolean;
  /** Почему CTA-воронка не показана. */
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
  const o = ep.cta.overrides[platform] ?? {};
  const neutral = (reason: string): ResolvedCta => ({ show: true, mechanism: 'none', text: CTA_NEUTRAL, containsAdvertising: false, reason });
  if (!(o.enabled ?? ep.cta.enabled)) return { show: false, mechanism: 'none', text: '', containsAdvertising: false, reason: 'CTA отключён в сценарии' };
  if (!CTA_LEGAL[platform].allowed) return neutral(`CTA-воронка на площадке ${platform} запрещена: ${CTA_LEGAL[platform].note}`);
  if (!(opts.chatplaceConfirmed ?? []).includes(platform)) {
    return neutral(`интеграция ChatPlace на площадке ${platform} не подтверждена — отправку материала не обещаем`);
  }
  const product = PRODUCTS[ep.cta.product as keyof typeof PRODUCTS] ?? PRODUCTS['ai-career'];
  return {
    show: true,
    mechanism: 'chatplace',
    text: o.text ?? CTA_STANDARD(ep.cta.keyword),
    keyword: ep.cta.keyword,
    attributionUrl: buildUtmUrl(product.url, { source: platform, campaign: ep.cta.product, content: `${ep.id}_${ep.version}` }),
    containsAdvertising: true,
  };
}
