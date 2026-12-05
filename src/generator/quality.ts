import { classifyHook } from '../autopilot/analyzer.js';
import { type ExpertPlan, planToScript } from '../expert/plan.js';
import { compileExpert, splitSentences } from '../expert/script.js';
import { episodeDurationSec } from '../video/engine/schema.js';
import { checkHonesty } from './facts.js';
import { nearest, SCRIPT_REPEAT } from './semantic.js';

/**
 * Редакторские ворота сценария (CF-05.1). Каждый сценарий обязан содержать: сильный хук, конкретную проблему,
 * объяснение, практическое решение и CTA; идти 45–60 секунд; не выдумывать исследования, статистику, новости и цитаты;
 * не повторять по смыслу уже выпущенные сценарии. Структурные правила формата (роли, режимы, число слов, финал) уже
 * проверяет validateExpert — здесь только то, что нужно самостоятельному генератору сверх них.
 */
const WEAK_OPENING = /^\s*(привет|здравствуйте|добрый день|друзья|сегодня\s+(?:я\s+)?(?:расскажу|поговорим|разберём|разберем)|в\s+этом\s+(?:видео|ролике))/i;
export const HOOK_MAX_WORDS = 16;
export const MIN_SEC = 44; // черновая оценка до озвучки; после выравнивания по речи итог должен быть 45–60 с

export interface QualityOpts {
  durationAlreadyChecked?: boolean;
  /** Подтверждённые источники, с которыми допустимы факты и цитаты (инфоповод из кеша Tavily). */
  sourcedUrls?: string[];
  /** Выпущенные ранее сценарии (id + весь текст рассказчика) для проверки повторов по смыслу. */
  existing?: { id: string; text: string }[];
}

export function planText(plan: ExpertPlan): string {
  return plan.segments.map((s) => s.text).join(' ');
}

/** Список замечаний; пустой — сценарий проходит ворота. */
export function scriptQuality(plan: ExpertPlan, opts: QualityOpts = {}): string[] {
  const errors: string[] = [];
  const hook = plan.segments[0];
  if (!hook || hook.role !== 'hook') errors.push('нет хука в начале');
  else {
    const first = splitSentences(hook.text)[0] ?? hook.text;
    if (WEAK_OPENING.test(first)) errors.push(`слабый хук: «${first.slice(0, 50)}» — начало с приветствия или «сегодня расскажу»`);
    if (first.split(/\s+/).filter(Boolean).length > HOOK_MAX_WORDS) errors.push(`хук длиннее ${HOOK_MAX_WORDS} слов — не цепляет за 3 секунды`);
    if (classifyHook(first) === 'other') errors.push('хук пуст');
  }
  const problem = plan.segments.find((s) => s.role === 'problem');
  if (!problem) errors.push('нет конкретной проблемы');
  else if (problem.text.split(/\s+/).filter(Boolean).length < 6) errors.push('проблема названа слишком общо (меньше шести слов)');
  if (!plan.segments.some((s) => s.role === 'cause')) errors.push('нет объяснения (фрагмент «cause»: почему так происходит)');
  const practice = plan.segments.filter((s) => s.role === 'practice');
  if (!practice.length) errors.push('нет практического решения');
  else {
    const t = practice.map((s) => s.text).join(' ');
    const steps = splitSentences(t).length;
    if (steps < 2 && !/(перв|шаг|снач|затем|потом)/i.test(t)) errors.push('практическое решение не конкретно: нужны действия, которые зритель повторит');
  }
  if (!plan.segments.some((s) => s.role === 'conclusion')) errors.push('нет итога с призывом к действию (CTA)');
  // длительность 45–60 с по черновой раскадровке (после озвучки уточняется)
  if (!opts.durationAlreadyChecked) try {
    const sec = episodeDurationSec(compileExpert(planToScript(plan, 'q')));
    if (sec < MIN_SEC) errors.push(`ролик ≈ ${sec.toFixed(0)} с — короче 45 с`);
    if (sec > 62) errors.push(`ролик ≈ ${sec.toFixed(0)} с — длиннее 60 с`);
  } catch (e) {
    errors.push(`раскадровка не собирается: ${(e as Error).message.slice(0, 100)}`);
  }
  // честность: исследования, статистика, новости, цитаты — только с подтверждённым источником
  const text = planText(plan);
  const sourced = plan.facts.filter((f) => f.kind === 'sourced');
  for (const f of sourced) if (!f.source || !(opts.sourcedUrls ?? []).includes(f.source)) errors.push(`факт «${f.claim.slice(0, 50)}» ссылается на источник, которого нет среди проверенных`);
  errors.push(...checkHonesty(text, { allowSourced: !!sourced.length && sourced.every((f) => f.source && (opts.sourcedUrls ?? []).includes(f.source)) }));
  // смысловой повтор среди выпущенных сценариев
  if (opts.existing?.length) {
    const hit = nearest(text, opts.existing, SCRIPT_REPEAT);
    if (hit) errors.push(`повторяет по смыслу сценарий ${hit.id} (сходство ${hit.score}) — нужен другой угол`);
  }
  return errors;
}
