import type { Env } from '../config/env.js';
import { CTA_LEGAL, parseChatplacePlatforms } from '../video/engine/cta.js';
import { FORBIDDEN_IN_VIDEO } from '../video/engine/validate.js';

/**
 * Описания публикаций (CF-03.2): заголовок, описание по сюжету, полезный вывод, 3–5 хештегов и CTA.
 *
 * CTA в описании добавляет код, а не модель, — формулировка всегда точная:
 *   «Пиши „КАК“ в комментариях, и я отправлю тебе пакет материалов по работе с ИИ».
 * Он появляется только если: площадка юридически допускает воронку (CTA_LEGAL), ChatPlace на ней подтверждён
 * (CHATPLACE_CONFIRMED_PLATFORMS) и владелец подтвердил, что ChatPlace действительно отправляет такой пакет
 * (DESCRIPTION_CTA_MATERIAL_CONFIRMED=true) — обещание должно совпадать с отправляемым материалом.
 */

export const DESCRIPTION_CTA = 'Пиши «КАК» в комментариях, и я отправлю тебе пакет материалов по работе с ИИ';

export type PublishPlatform = 'youtube' | 'instagram';
export const PUBLISH_PLATFORMS: readonly PublishPlatform[] = ['youtube', 'instagram'];

export interface PlatformDescription {
  title: string;
  description: string;
  takeaway: string;
  hashtags: string[];
}

export interface DescriptionSet {
  youtube: PlatformDescription;
  instagram: PlatformDescription;
}

/** Ограничения площадок (официальные лимиты полей) и наши редакционные правила. */
export const PLATFORM_LIMITS: Record<PublishPlatform, { title: number; caption: number; note: string }> = {
  youtube: { title: 100, caption: 5000, note: 'YouTube Shorts: заголовок до 100 символов, описание до 5000' },
  instagram: { title: 80, caption: 2200, note: 'Instagram Reels: подпись до 2200 символов; заголовок — первая строка подписи' },
};

/** Необоснованные обещания: гарантии работы, зарплаты, повышения. */
export const FORBIDDEN_PROMISES: Array<[RegExp, string]> = [
  [/гарантир/i, 'гарантии результата'],
  [/(точно|обязательно|100\s*%)\s+(повыс|получ|сохран|заработ)/i, 'обещание повышения, дохода или сохранения работы'],
  [/(никогда не уволят|не уволят|навсегда сохран)/i, 'обещание сохранения работы'],
];

/** Нельзя обещать бесплатный пакет, пока владелец это не подтвердил (по умолчанию — не подтверждено). */
const FREE_RE = /бесплатн|даром|free\b/i;
const HASHTAG_RE = /^#[\p{L}\p{N}_]{2,40}$/u;

export function descriptionCtaAllowed(env: Env, platform: PublishPlatform): { allowed: boolean; reason?: string } {
  if (!CTA_LEGAL[platform].allowed) return { allowed: false, reason: `площадка ${platform}: ${CTA_LEGAL[platform].note}` };
  if (!parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS).includes(platform)) return { allowed: false, reason: `ChatPlace на ${platform} не подтверждён` };
  if (!env.DESCRIPTION_CTA_MATERIAL_CONFIRMED) return { allowed: false, reason: 'не подтверждено, что ChatPlace отправляет «пакет материалов по работе с ИИ»' };
  return { allowed: true };
}

/** Итоговый текст публикации для площадки (то, что будет передано в API на CF-05). */
export function composeCaption(env: Env, platform: PublishPlatform, d: PlatformDescription): { title: string; caption: string; cta: boolean } {
  const cta = descriptionCtaAllowed(env, platform).allowed;
  const parts = [d.description.trim(), d.takeaway.trim(), cta ? DESCRIPTION_CTA : '', d.hashtags.join(' ')].filter(Boolean);
  if (platform === 'instagram') parts.unshift(d.title.trim());
  return { title: d.title.trim(), caption: parts.join('\n\n'), cta };
}

export interface DescriptionCheck {
  ok: boolean;
  errors: string[];
}

/** Проверка описаний по правилам (уровень правил AI Quality Control; визуальный и редакторский — CF-03.4). */
export function checkDescriptions(env: Env, set: DescriptionSet): DescriptionCheck {
  const errors: string[] = [];
  for (const p of PUBLISH_PLATFORMS) {
    const d = set[p];
    const tag = p === 'youtube' ? 'YouTube' : 'Instagram';
    if (!d.title.trim()) errors.push(`${tag}: пустой заголовок`);
    if (d.title.length > PLATFORM_LIMITS[p].title) errors.push(`${tag}: заголовок длиннее ${PLATFORM_LIMITS[p].title} символов`);
    if (d.description.trim().length < 40) errors.push(`${tag}: описание короче 40 символов`);
    if (!d.takeaway.trim()) errors.push(`${tag}: нет полезного вывода`);
    if (d.hashtags.length < 3 || d.hashtags.length > 5) errors.push(`${tag}: хештегов должно быть 3–5 (сейчас ${d.hashtags.length})`);
    const bad = d.hashtags.filter((h) => !HASHTAG_RE.test(h));
    if (bad.length) errors.push(`${tag}: неверные хештеги ${bad.join(' ')}`);
    if (new Set(d.hashtags.map((h) => h.toLowerCase())).size !== d.hashtags.length) errors.push(`${tag}: повтор хештега`);
    const text = [d.title, d.description, d.takeaway, ...d.hashtags].join('\n');
    for (const [re, what] of FORBIDDEN_IN_VIDEO) if (re.test(text)) errors.push(`${tag}: нельзя упоминать ${what}`);
    for (const [re, what] of FORBIDDEN_PROMISES) if (re.test(text)) errors.push(`${tag}: ${what}`);
    if (FREE_RE.test(text)) errors.push(`${tag}: нельзя обещать бесплатный материал`);
    if (/«?КАК»?\s+в\s+коммент/i.test(text)) errors.push(`${tag}: CTA добавляется автоматически, модель не должна его писать`);
    const caption = composeCaption(env, p, d).caption;
    if (caption.length > PLATFORM_LIMITS[p].caption) errors.push(`${tag}: подпись длиннее ${PLATFORM_LIMITS[p].caption} символов`);
  }
  if (set.youtube.description.trim() === set.instagram.description.trim()) errors.push('описания YouTube и Instagram должны различаться');
  return { ok: errors.length === 0, errors };
}

/**
 * Правка описания владельцем в Telegram. Строки вида «Заголовок: …», «Описание: …», «Вывод: …», «Хештеги: …»
 * меняют соответствующие поля; текст без меток заменяет описание.
 */
export function applyOwnerEdit(d: PlatformDescription, text: string): PlatformDescription {
  const out = { ...d, hashtags: [...d.hashtags] };
  const labeled = /^(заголовок|описание|вывод|хештеги)\s*:/im.test(text);
  if (!labeled) return { ...out, description: text.trim() };
  for (const m of text.matchAll(/^(заголовок|описание|вывод|хештеги)\s*:\s*([\s\S]*?)(?=^(?:заголовок|описание|вывод|хештеги)\s*:|$(?![\s\S]))/gim)) {
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim();
    if (key === 'заголовок') out.title = val;
    else if (key === 'описание') out.description = val;
    else if (key === 'вывод') out.takeaway = val;
    else out.hashtags = val.split(/[\s,]+/).filter(Boolean).map((h) => (h.startsWith('#') ? h : `#${h}`));
  }
  return out;
}
