import { z } from 'zod';
import type { Env } from '../config/env.js';
import { CTA_LEGAL, parseChatplacePlatforms, type Platform } from '../video/engine/cta.js';

/**
 * Призывы к действию GENNADY 3.0 (CF-03.3.3).
 *
 * В конце каждого ролика — ОДИН основной призыв, озвученный Геннадием, с крупной надписью, синхронной с речью.
 * Типы: подписка, комментарий, сохранение и кодовое слово «КАК» (воронка ChatPlace).
 * «КАК» включается только при трёх условиях одновременно: площадка допускает CTA-воронку (CTA_LEGAL),
 * интеграция ChatPlace на этой площадке подтверждена, обещанный материал подтверждён владельцем
 * (VIDEO_CTA_MATERIAL_CONFIRMED). Иначе используется запасной призыв сценария (подписка/комментарий/сохранение).
 * Текст призыва пишется под тему ролика; для «КАК» — только утверждённая формулировка.
 */

export const CTA_TYPES = ['subscribe', 'comment', 'save', 'keyword'] as const;
export type CtaType = (typeof CTA_TYPES)[number];

/** Утверждённая формулировка воронки (решение владельца). */
export const KEYWORD_CTA_TEXT = 'Напиши «КАК» в комментариях — отправлю тебе материал.';

export const CTA_LABEL_RU: Record<CtaType, string> = {
  subscribe: 'подписка',
  comment: 'комментарий',
  save: 'сохранение',
  keyword: 'кодовое слово «КАК» (ChatPlace)',
};

export const CtaLine = z.object({
  text: z.string().min(1).max(28),
  /** Слова речи, на которых строка появляется (по умолчанию — текст строки). */
  cue: z.string().optional(),
  /** Ключевое действие — красным. */
  accent: z.boolean().default(false),
});

export const CtaSpec = z.object({
  type: z.enum(CTA_TYPES),
  /** Что говорит Геннадий (тематически). */
  say: z.string().min(20).max(140),
  /** Крупная надпись: 1–3 строки, ровно одна — ключевое действие. */
  headline: z.array(CtaLine).min(1).max(3),
});
export type CtaSpecT = z.infer<typeof CtaSpec>;

export const ExpertCta = z.object({
  primary: CtaSpec,
  /** Обязателен, если основной призыв — «КАК»: используется там, где воронка недоступна. */
  fallback: CtaSpec.optional(),
});
export type ExpertCtaT = z.infer<typeof ExpertCta>;

export interface CtaContext {
  platform: Platform;
  chatplaceConfirmed: readonly Platform[];
  /** Владелец подтвердил, что ChatPlace действительно отправляет обещанный в ролике материал. */
  materialConfirmed: boolean;
}

/** Безопасный контекст по умолчанию: воронка не подтверждена — «КАК» не используется. */
export const SAFE_CTA_CONTEXT: CtaContext = { platform: 'youtube', chatplaceConfirmed: [], materialConfirmed: false };

/** Можно ли использовать «КАК» на площадке; если нет — почему. */
export function keywordAllowed(ctx: CtaContext): { allowed: boolean; reason?: string } {
  if (!CTA_LEGAL[ctx.platform].allowed) return { allowed: false, reason: `площадка ${ctx.platform}: ${CTA_LEGAL[ctx.platform].note}` };
  if (!ctx.chatplaceConfirmed.includes(ctx.platform)) return { allowed: false, reason: `интеграция ChatPlace на ${ctx.platform} не подтверждена` };
  if (!ctx.materialConfirmed) return { allowed: false, reason: 'обещанный материал не подтверждён владельцем' };
  return { allowed: true };
}

/** Какой призыв попадёт в ролик для площадки. */
export function resolveExpertCta(cta: ExpertCtaT, ctx: CtaContext): { spec: CtaSpecT; usedFallback: boolean; reason?: string } {
  if (cta.primary.type !== 'keyword') return { spec: cta.primary, usedFallback: false };
  const k = keywordAllowed(ctx);
  if (k.allowed) return { spec: cta.primary, usedFallback: false };
  return { spec: cta.fallback!, usedFallback: true, reason: k.reason };
}

const ACTION: Record<Exclude<CtaType, 'keyword'>, RegExp> = {
  subscribe: /подпиш/i,
  comment: /(напиши|расскажи|поделись|ответь|отметь)[^.]*коммент|в комментари/i,
  save: /сохрани/i,
};

/** Проверка одного призыва: соответствие типу, единственное действие, запреты, длина речи. */
export function checkCtaSpec(spec: CtaSpecT, where: string): string[] {
  const e: string[] = [];
  const say = spec.say;
  if (spec.type === 'keyword') {
    if (say.trim() !== KEYWORD_CTA_TEXT) e.push(`${where}: для «КАК» допустима только утверждённая формулировка «${KEYWORD_CTA_TEXT}»`);
  } else {
    if (!ACTION[spec.type].test(say)) e.push(`${where}: текст не соответствует типу «${CTA_LABEL_RU[spec.type]}»`);
    for (const [t, re] of Object.entries(ACTION)) if (t !== spec.type && re.test(say)) e.push(`${where}: в призыве больше одного действия (${CTA_LABEL_RU[spec.type]} и ${CTA_LABEL_RU[t as CtaType]})`);
    if (/«?КАК»?\s+в\s+коммент/i.test(say)) e.push(`${where}: кодовое слово «КАК» — только в призыве типа keyword`);
  }
  if (/бесплатн|даром|free\b/i.test(say)) e.push(`${where}: нельзя обещать бесплатное`);
  if (/(гарантир\S*|получишь|обеспеч\S*|точно будет)\s+(\S+\s+)?(повышени|прибавк|зарплат|рост|должност)/i.test(say)) e.push(`${where}: в призыве не должно быть обещаний`);
  if (/ссылк|купи|оплат|курс|mironovich|ai[\s-]?career/i.test(say)) e.push(`${where}: в призыве нельзя продавать, давать ссылки и называть продукт`);
  const accents = spec.headline.filter((h) => h.accent).length;
  if (accents !== 1) e.push(`${where}: в надписи должно быть ровно одно выделенное действие (сейчас ${accents})`);
  const chars = [...say].length;
  if (chars < 35 || chars > 110) e.push(`${where}: длина призыва ${chars} символов — нужно 35–110 (финал 4–7 с)`);
  for (const h of spec.headline) {
    const cue = (h.cue ?? h.text).toLowerCase().replace(/[«»"]/g, '');
    if (!say.toLowerCase().replace(/[«»"]/g, '').includes(cue)) e.push(`${where}: строка надписи «${h.text}» не звучит в речи — надпись не будет синхронна`);
  }
  return e;
}

export function checkExpertCta(cta: ExpertCtaT): string[] {
  const e = checkCtaSpec(cta.primary, 'CTA');
  if (cta.primary.type === 'keyword') {
    if (!cta.fallback) e.push('CTA: для «КАК» нужен запасной призыв (подписка, комментарий или сохранение) для площадок без воронки');
    else if (cta.fallback.type === 'keyword') e.push('CTA: запасной призыв не может быть «КАК»');
    else e.push(...checkCtaSpec(cta.fallback, 'запасной CTA'));
  } else if (cta.fallback) e.push('CTA: запасной призыв нужен только для «КАК» — в ролике один основной призыв');
  return e;
}

export const CTA_ICON: Record<CtaType, 'bell' | 'comment' | 'bookmark'> = { subscribe: 'bell', comment: 'comment', save: 'bookmark', keyword: 'comment' };

/** Контекст призыва для производства (площадка рендера бота — youtube). */
export function ctaContextFromEnv(env: Pick<Env, 'CHATPLACE_CONFIRMED_PLATFORMS' | 'VIDEO_CTA_MATERIAL_CONFIRMED'>, platform: Platform = 'youtube'): CtaContext {
  return { platform, chatplaceConfirmed: parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS), materialConfirmed: env.VIDEO_CTA_MATERIAL_CONFIRMED };
}
