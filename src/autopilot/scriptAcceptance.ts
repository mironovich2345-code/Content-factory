import type { Env } from '../config/env.js';
import type { ExpertPlan } from '../expert/plan.js';
import { cardsDigest, selectCards, type KnowledgeCard } from '../generator/knowledge.js';
import { ANGLES } from '../generator/matrixLabels.js';
import { scriptQuality, type QualityOpts } from '../generator/quality.js';
import { isReserve } from '../generator/reserve.js';
import { composeAllCaptions } from './cta.js';
import { slotDirective } from './strategy.js';
import type { AutopilotRun, KbFile, KbTopic } from './types.js';

export function reviewAutopilotPlan(env: Env, plan: ExpertPlan, options: QualityOpts) {
  return {
    editorial: scriptQuality(plan, { ...options, durationAlreadyChecked: true }),
    captions: composeAllCaptions(env, plan.descriptions),
  };
}

export function scriptDirective(sel: Pick<AutopilotRun['selected'][number], 'slot' | 'angle'>, t: KbTopic, strategy: KbFile['strategy'], cards: KnowledgeCard[]): string {
  const parts: string[] = [slotDirective(sel.slot, strategy, t)];
  if (sel.angle) parts.push(`Угол «${ANGLES[sel.angle].label}»: ${ANGLES[sel.angle].brief}`);
  if (isReserve(t)) {
    const picked = [...(t.knowledgeRefs ?? []).map((id) => cards.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c), ...selectCards(cards, { pillar: t.pillar, keywords: t.title.split(/\s+/).filter((w) => w.length > 4), n: 2 })].slice(0, 3);
    if (picked.length) parts.push(`Опорные идеи Геннадия (используй приёмы и ошибки, не пересказывай и не называй источник): ${cardsDigest(picked).join(' | ').slice(0, 520)}`);
    parts.push('Ситуация гипотетическая: подай её как «допустим» или «представь», без выдуманных исследований, статистики, процентов, новостей и цитат; цифры в примере — условные.');
  }
  parts.push('Обязательно: сильный хук в первые 3 секунды (до 16 слов), конкретная проблема, объяснение причины, практическое решение в 2–3 шага, призыв. Ролик 45–60 секунд.');
  if (t.hook && !isReserve(t)) parts.push(`Предполагаемый хук редактора (гипотеза, можно улучшить): «${t.hook}».`);
  return parts.join(' ').slice(0, 1700);
}
