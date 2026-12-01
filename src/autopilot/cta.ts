import type { Env } from '../config/env.js';
import { type DescriptionSet, descriptionCtaAllowed, DESCRIPTION_CTA, type PlatformDescription, PLATFORM_LIMITS, type PublishPlatform, PUBLISH_PLATFORMS, checkDescriptions } from '../editorial/descriptions.js';

/**
 * Отдельные CTA для YouTube и Instagram (CF-05).
 *  - YouTube: аудитория направляется к материалам по ссылке в профиле канала. Никаких названий продукта, цен,
 *    «бесплатно» и обещаний — только отсылка к ссылке.
 *  - Instagram: ключевое слово «КАК» (ChatPlace) только там, где оно разрешено правилами проекта
 *    (платформа допустима юридически, ChatPlace подтверждён, материал подтверждён); иначе — нейтральный призыв
 *    «сохрани», без продвижения.
 */
export const YOUTUBE_PROFILE_CTA = 'Материалы по теме — по ссылке в профиле канала.';
export const INSTAGRAM_FALLBACK_CTA = 'Сохрани ролик, чтобы вернуться к шагам.';

export type CtaKind = 'profile-link' | 'keyword' | 'save';

export function platformCta(env: Env, platform: PublishPlatform): { text: string; kind: CtaKind } {
  if (platform === 'youtube') return { text: YOUTUBE_PROFILE_CTA, kind: 'profile-link' };
  if (descriptionCtaAllowed(env, 'instagram').allowed) return { text: DESCRIPTION_CTA, kind: 'keyword' };
  return { text: INSTAGRAM_FALLBACK_CTA, kind: 'save' };
}

export interface ComposedCaption {
  title: string;
  caption: string;
  tags: string[];
  cta: CtaKind;
}

/** Подпись для площадки: заголовок, описание, вывод, отдельный CTA, хештеги. Instagram: заголовок — первая строка. */
export function composePlatformCaption(env: Env, platform: PublishPlatform, d: PlatformDescription): ComposedCaption {
  const cta = platformCta(env, platform);
  const parts = [d.description.trim(), d.takeaway.trim(), cta.text, d.hashtags.join(' ')].filter(Boolean);
  if (platform === 'instagram') parts.unshift(d.title.trim());
  let caption = parts.join('\n\n');
  const limit = PLATFORM_LIMITS[platform].caption;
  if (caption.length > limit) caption = caption.slice(0, limit - 1).trimEnd() + '…';
  return { title: d.title.trim().slice(0, PLATFORM_LIMITS[platform].title), caption, tags: d.hashtags, cta: cta.kind };
}

/** Описания обеих площадок + проверка по правилам проекта (запрещённые обещания, лимиты, хештеги, различие текстов). */
export function composeAllCaptions(env: Env, set: DescriptionSet): { captions: Record<PublishPlatform, ComposedCaption>; errors: string[] } {
  const captions = Object.fromEntries(PUBLISH_PLATFORMS.map((p) => [p, composePlatformCaption(env, p, set[p])])) as Record<PublishPlatform, ComposedCaption>;
  const errors = [...checkDescriptions(env, set).errors];
  // CTA, добавленный кодом, тоже проверяется на запрещённое: цены, «бесплатно», продукт
  for (const p of PUBLISH_PLATFORMS) if (/(бесплатн|₽|руб|1\s?993)/i.test(captions[p].caption.replace(/#\S+/g, ''))) errors.push(`${p}: в подписи цена или обещание бесплатного`);
  return { captions, errors };
}
