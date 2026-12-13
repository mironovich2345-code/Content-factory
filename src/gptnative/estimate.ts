import type { Env } from '../config/env.js';
import { planCosts, reserveFor, type CostPlan, type Tier } from './budget.js';
import { CRITIC_INSTRUCTIONS, DIRECTOR_INSTRUCTIONS, EDITOR_INSTRUCTIONS, PLANNER_INSTRUCTIONS, PLAN_CHECK_INSTRUCTIONS, criticInput, directorInput, plannerInput } from './prompts.js';
import { SCENE_PACKAGE_JSON_SCHEMA, type Materials } from './types.js';
import { safeZoneBrief } from '../video/engine/safeZones.js';

/** Смета эксперимента по реальным материалам — общая для CLI и Telegram-команд. Платных запросов не делает. */
export function estimateFor(env: Env, materials: Materials, forceConfig?: 'A' | 'B', tier?: Tier): CostPlan {
  const transcript = materials.lines.map((l) => l.text).join(' ');
  return planCosts(env, {
    tier, reserveRub: reserveFor(tier), criticCalls: 5,
    planIn: Math.ceil((PLANNER_INSTRUCTIONS.length + plannerInput(materials).length) / 2) + 200,
    checkIn: Math.ceil((PLAN_CHECK_INSTRUCTIONS.length + plannerInput(materials).length * 3) / 2) + 800,
    directorInTokens: Math.ceil((DIRECTOR_INSTRUCTIONS.length + directorInput(materials).length + JSON.stringify(SCENE_PACKAGE_JSON_SCHEMA).length) / 2) + 200,
    editorInTokens: Math.ceil(EDITOR_INSTRUCTIONS.length / 2) + 4000,
    criticInTokens: Math.ceil((CRITIC_INSTRUCTIONS.length + criticInput(materials, [], transcript, safeZoneBrief()).length) / 2) + 400,
    imagesPerCritic: 14, imageTokens: env.QC_IMAGE_INPUT_TOKENS ?? 300, nScenes: Math.max(6, Math.round(materials.totalSec / 5)),
  }, forceConfig);
}

export const planLines = (plan: CostPlan): string[] => [
  ...plan.rows.map((r) => `${r.step}: ${r.model}, худший ${r.worstRub.toFixed(2)} ₽, ожидаемо ${r.expectedRub.toFixed(2)} ₽`),
  `ИТОГО: худший ${plan.worstTotalRub.toFixed(2)} ₽, ожидаемо ${plan.expectedTotalRub.toFixed(2)} ₽, потолок ${plan.cap} ₽, курс ${plan.rate} ₽/$`,
  ...plan.notes.map((n) => `! ${n}`),
];
