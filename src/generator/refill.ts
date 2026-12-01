import type { GenerateOptions } from '../adapters/openai.js';
import { modelFor } from '../adapters/openaiModels.js';
import { estimateOpenAiRub } from '../adapters/pricing.js';
import type { KbFile, Pillar, Strategy } from '../autopilot/types.js';
import { PILLAR_LABEL, PILLARS } from '../autopilot/types.js';
import type { Env } from '../config/env.js';
import { type KnowledgeCard, cardsDigest, selectCards } from './knowledge.js';
import { ANGLES, pillarQuotas, ROLES } from './matrix.js';
import { type NewTopic, reserveTopics } from './reserve.js';

/**
 * Пополнение резерва тем (CF-05.1): один запрос к ИИ создаёт пачку тем по квотам столпов матрицы с опорой на карточки
 * знаний. Это платный шаг — он идёт под потолком согласованной суммы цикла. Каждая тема проходит проверки
 * addTopics (честность, смысловые повторы), отклонённые не теряются, а попадают в историю.
 */
export const REFILL_INSTRUCTIONS = `Ты — редактор сатирических мультфильмов про офисного кота Геннадия — эксперта по применению ИИ в работе. Аудитория — наёмные сотрудники.
Придумай новые ТЕМЫ для роликов по квотам столпов (quotas). Каждая тема — одна проблема сотрудника с конкретной рабочей ситуацией и практическим выводом.
Опирайся на карточки знаний (cards): идеи, приёмы и типичные ошибки оттуда; не пересказывай карточки и не называй их, поле refs — только id карточек из списка.
Ситуации ГИПОТЕТИЧЕСКИЕ («допустим, менеджер…»): героям давай роли из списка roles и разные обстоятельства.
ЗАПРЕЩЕНО выдумывать: исследования, опросы, статистику, проценты, «по данным…», новости, цитаты, мнения «экспертов», названия реальных компаний и людей.
Темы не должны повторять по смыслу existingTitles и друг друга: другая проблема, другие герои, другой практический вывод.
Не упоминай продукт, курс, цену, платное обучение. Не обещай повышения, зарплаты, сохранения работы.
title — до 90 знаков, живой заголовок без кликбейта; situation — 1–2 предложения; takeaway — одно практическое действие, которое зритель повторит сегодня.
angles — 3 из: ${Object.keys(ANGLES).join(', ')} (подбери под тему, углы раскрывают её по-разному).
Верни {"topics": [...]}: ровно столько тем, сколько указано в quotas, по столпам.`;

const s = { type: 'string' } as const;
export const REFILL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['topics'],
  properties: {
    topics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['pillar', 'title', 'situation', 'takeaway', 'refs', 'angles'],
        properties: {
          pillar: { type: 'string', enum: [...PILLARS] },
          title: s,
          situation: s,
          takeaway: s,
          refs: { type: 'array', items: s },
          angles: { type: 'array', items: { type: 'string', enum: Object.keys(ANGLES) } },
        },
      },
    },
  },
} as const;

export function refillInput(kb: KbFile, cards: KnowledgeCard[], n: number, strategy?: Strategy): string {
  const quotas = pillarQuotas(n, strategy ?? kb.strategy);
  const chosen = new Map<string, KnowledgeCard>();
  for (const p of PILLARS) for (const c of selectCards(cards, { pillar: p, n: 3 })) chosen.set(c.id, c);
  return JSON.stringify({
    quotas: Object.fromEntries(PILLARS.map((p) => [PILLAR_LABEL[p] + ` (${p})`, quotas[p]])),
    roles: ROLES,
    cards: cardsDigest([...chosen.values()]),
    existingTitles: reserveTopics(kb)
      .slice(-100)
      .map((t) => t.title),
  });
}

const OUT_TOKENS_PER_TOPIC = 230;

/** Оценка стоимости одного запроса пополнения, ₽ (NaN — тариф неизвестен: запуск блокируется). */
export function refillCostEstimate(env: Env, n: number, inputChars = 9000): number {
  return estimateOpenAiRub(env, REFILL_INSTRUCTIONS + 'x'.repeat(inputChars), Math.min(env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, n * OUT_TOKENS_PER_TOPIC + 300), modelFor(env, 'research'));
}

export interface RefillDeps {
  env: Env;
  generate: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
}

/** Один запрос пополнения: n тем по квотам столпов. Разбор ответа терпимый: мусорные записи отбрасываются. */
export async function generateTopics(d: RefillDeps, kb: KbFile, cards: KnowledgeCard[], n: number, strategy?: Strategy): Promise<{ topics: NewTopic[]; costRub: number; dropped: number }> {
  const out = await d.generate({
    instructions: REFILL_INSTRUCTIONS,
    input: refillInput(kb, cards, n, strategy),
    allowPaid: true,
    jsonSchema: { name: 'reserve_topics', schema: REFILL_JSON_SCHEMA as unknown as Record<string, unknown> },
    maxOutputTokens: Math.min(d.env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, n * OUT_TOKENS_PER_TOPIC + 300),
    operation: 'reserve.refill',
    task: 'research',
  });
  let raw: { topics?: unknown[] } = {};
  try {
    raw = JSON.parse(out.text) as typeof raw;
  } catch {
    /* пустой ответ — ниже dropped = 0, topics = [] */
  }
  const list = Array.isArray(raw.topics) ? raw.topics : [];
  const topics: NewTopic[] = [];
  let dropped = 0;
  for (const x of list) {
    const t = x as Record<string, unknown>;
    if (typeof t.title === 'string' && typeof t.situation === 'string' && typeof t.takeaway === 'string' && typeof t.pillar === 'string' && (PILLARS as readonly string[]).includes(t.pillar)) {
      topics.push({ pillar: t.pillar as Pillar, title: t.title, situation: t.situation, takeaway: t.takeaway, refs: Array.isArray(t.refs) ? t.refs.filter((r): r is string => typeof r === 'string') : [], angles: Array.isArray(t.angles) ? (t.angles.filter((a) => typeof a === 'string' && a in ANGLES) as never) : undefined });
    } else dropped++;
  }
  return { topics, costRub: Number.isFinite(out.costRub) ? out.costRub : 0, dropped };
}
