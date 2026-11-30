import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { estimateOpenAiRub, estimateSpeechkitRequestsRub } from '../adapters/pricing.js';
import type { GenerateOptions } from '../adapters/openai.js';
import { checkEpisode } from '../video/engine/validate.js';
import { checkDescriptions, FORBIDDEN_PROMISES } from './descriptions.js';
import { safeJson } from './research.js';
import { compileStoryboard, STORYBOARD_JSON_SCHEMA, type Storyboard, StoryboardZ } from './storyboard.js';
import type { EditorialState, LibraryScript, Problem, ScriptVersionE } from './types.js';

/**
 * Библиотека сценариев (CF-03.2). На неделю нужно 28 сценариев (7 дней × 4): по одному на каждую из 25 проблем пула
 * и минимум 3 дополнительных оригинальных сценария к самым перспективным проблемам (другой угол, без повтора сюжета).
 * Описания публикаций для YouTube Shorts и Instagram Reels генерируются в том же запросе — без отдельных платных вызовов.
 */

export const SCRIPT_INSTRUCTIONS = `Ты — сценарист коротких вертикальных сатирических мультфильмов (30–45 с) про Геннадия:
серый кот в чёрном костюме, белой рубашке и красном галстуке, ироничный офисный сотрудник.
Аудитория — сотрудники компаний, специалисты, менеджеры среднего звена. Это не лекция и не презентация.
Структура: хук (Геннадий в первой реплике первой сцены) → знакомая ситуация → конфликт → неожиданный поворот → полезный вывод.
Персонажи: gennady, boss (руководитель-бульдог), employee (уставший кролик), sales (лис-менеджер), client (сова), ai (робот).
Локации: cabinet, openOffice, meetingRoom, salesDept, bossOffice, abstract.
Правила:
- 3–6 сцен, в сцене 1–4 реплики, в сцене не больше 3 персонажей; суммарно 360–520 символов реплик (это 26–40 с речи);
- каждая реплика не длиннее 75 символов; только символы русского текста, цифры, знаки . , ! ? : ; — « » % + −;
- camera: wide | closeup | closeup_shake (тряска — для реакций и поворота); caption — короткая надпись до 30 символов или null;
- counter — крупный счётчик (например «Задач +» 200 «%») или null; без денежных сумм;
- не упоминай название продукта, сайт, цену, покупку, платное обучение; не обещай сохранения работы, повышения или зарплаты;
- юмор — сатира над ситуацией, без оскорблений групп людей;
- descriptions: отдельные тексты для youtube (заголовок до 100 символов, ключевые слова) и instagram (разговорный тон);
  в каждом — описание по сюжету (2–3 предложения), полезный вывод для сотрудника, 3–5 хештегов на русском вида #офис;
- НЕ пиши призыв «КАК» и любые призывы в комментарии — его добавит система; не обещай ничего бесплатного.
Верни {"scripts": [...]} — по одному сценарию на каждую переданную проблему, в том же порядке.`;

export const LIBRARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scripts'],
  properties: { scripts: { type: 'array', items: STORYBOARD_JSON_SCHEMA } },
};

const ScriptsZ = z.object({ scripts: z.array(z.unknown()) });

export interface PlanItem {
  problemId: string;
  angle: LibraryScript['angle'];
  feedback?: string;
}

/** План библиотеки на неделю: недостающие основные сценарии для пула + дополнительные к лучшим проблемам. */
export function planLibrary(ed: EditorialState, week: string, target: number, pool: number): PlanItem[] {
  const active = Object.values(ed.problems)
    .filter((p) => p.status === 'new' || p.status === 'scripted')
    .sort((a, b) => b.score - a.score)
    .slice(0, pool);
  const weekScripts = Object.values(ed.scripts).filter((s) => s.week === week && s.status !== 'invalid' && s.status !== 'rejected');
  const has = (pid: string, angle: string) => weekScripts.filter((s) => s.problemId === pid && s.angle === angle).length;
  const plan: PlanItem[] = active.filter((p) => !has(p.id, 'main')).map((p) => ({ problemId: p.id, angle: 'main' }));
  const extrasTarget = Math.max(3, target - Math.min(pool, active.length));
  const extrasNeed = Math.max(0, extrasTarget - weekScripts.filter((s) => s.angle === 'extra').length);
  for (let i = 0; i < extrasNeed && active.length; i++) plan.push({ problemId: active[i % active.length]!.id, angle: 'extra' });
  return plan.slice(0, Math.max(0, target - weekScripts.length));
}

export function batchCostEstimate(env: Env, items: number): number {
  const input = SCRIPT_INSTRUCTIONS + 'x'.repeat(900 * items + 400);
  return estimateOpenAiRub(env, input, Math.min(env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, 3500 * items));
}

export function libraryCostEstimate(env: Env, items: number): { batches: number; perBatchRub: number; totalRub: number } {
  const b = Math.max(1, env.LIBRARY_BATCH);
  const batches = Math.ceil(items / b);
  const perBatchRub = batchCostEstimate(env, b);
  // +1 запрос на исправление на каждые 4 пачки (оценка с запасом)
  return { batches, perBatchRub, totalRub: perBatchRub * (batches + Math.ceil(batches / 4)) };
}

/** Прогноз расходов на производство одного ролика: озвучка всех реплик SpeechKit (рендер — 0 ₽ API). */
export function productionForecastRub(env: Env, sb: Storyboard): number {
  return estimateSpeechkitRequestsRub(env, sb.scenes.flatMap((s) => s.beats.map((b) => b.text)));
}

export function scriptHash(sb: Storyboard): string {
  return createHash('sha256').update(JSON.stringify(sb)).digest('hex');
}

/** Полная проверка сценария перед производством: схема, сборка эпизода, валидатор движка, описания, обещания. */
export function validateScript(env: Env, raw: unknown, id: string, v: number): { storyboard?: Storyboard; version?: Omit<ScriptVersionE, 'source' | 'createdAt'> ; errors: string[] } {
  const parsed = StoryboardZ.safeParse(raw);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 6).map((i) => `${i.path.join('.')}: ${i.message}`) };
  const sb = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  if (sb.scenes[0]!.beats[0]!.speaker !== 'gennady' && !sb.scenes[0]!.cast.includes('gennady')) errors.push('Геннадий должен быть в первой сцене (хук)');
  for (const sc of sb.scenes) for (const b of sc.beats) if ([...b.text].length > 78) errors.push(`реплика длиннее 78 символов: «${b.text.slice(0, 30)}…»`);
  const allText = [sb.title, ...sb.scenes.flatMap((s) => s.beats.map((b) => b.text))].join('\n');
  for (const [re, what] of FORBIDDEN_PROMISES) if (re.test(allText)) errors.push(`в сценарии: ${what}`);
  let episode;
  try {
    episode = compileStoryboard(sb, { id, version: v });
    const chk = checkEpisode(episode);
    errors.push(...chk.errors);
    warnings.push(...chk.warnings);
  } catch (e) {
    errors.push(`сборка эпизода: ${(e as Error).message.slice(0, 200)}`);
  }
  const desc = checkDescriptions(env, sb.descriptions);
  errors.push(...desc.errors);
  return {
    storyboard: sb,
    version: { v, hash: scriptHash(sb), storyboard: sb, episode, descriptions: sb.descriptions, validation: { ok: errors.length === 0, errors, warnings } },
    errors,
  };
}

export interface GenerateDeps {
  env: Env;
  generate: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
}

export interface BatchResult {
  item: PlanItem;
  storyboard?: Storyboard;
  errors: string[];
}

function problemBrief(p: Problem, item: PlanItem, siblings: string[]): Record<string, unknown> {
  return {
    problemId: p.id,
    title: p.title,
    description: p.description,
    audience: p.audience,
    trigger: p.trigger,
    evidence: p.evidence.slice(0, 300),
    angle: item.angle === 'main' ? 'основной сценарий' : item.angle === 'extra' ? 'дополнительный оригинальный сценарий: другой сюжет и другой поворот, чем у уже написанных' : 'вариант той же темы с другим сюжетом',
    avoidTitles: siblings,
    ownerFeedback: item.feedback ?? null,
  };
}

/** Генерация пачки сценариев одним запросом; при ошибках проверки — не более одного запроса на исправление. */
export async function generateBatch(d: GenerateDeps, ed: EditorialState, items: PlanItem[], idFor: (i: number) => string): Promise<{ results: BatchResult[]; costRub: number; requests: number }> {
  const briefs = items.map((it) => {
    const p = ed.problems[it.problemId]!;
    const siblings = Object.values(ed.scripts).filter((s) => s.problemId === p.id).map((s) => s.versions.at(-1)!.storyboard.title);
    return problemBrief(p, it, siblings);
  });
  let cost = 0;
  let requests = 0;
  const call = async (input: string) => {
    requests++;
    const out = await d.generate({
      instructions: SCRIPT_INSTRUCTIONS,
      input,
      allowPaid: true,
      jsonSchema: { name: 'scripts', schema: LIBRARY_JSON_SCHEMA },
      maxOutputTokens: Math.min(d.env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, 3500 * items.length),
      operation: 'library.generate',
    });
    cost += Number.isFinite(out.costRub) ? out.costRub : 0;
    const parsed = ScriptsZ.safeParse(safeJson(out.text));
    return parsed.success ? parsed.data.scripts : [];
  };
  const first = await call(JSON.stringify({ problems: briefs }));
  const results: BatchResult[] = items.map((item, i) => {
    const r = validateScript(d.env, first[i], idFor(i), 1);
    return { item, storyboard: r.errors.length ? undefined : r.storyboard, errors: first[i] === undefined ? ['сценарий отсутствует в ответе'] : r.errors, raw: first[i] } as BatchResult & { raw: unknown };
  });
  const broken = results.map((r, i) => ({ r, i })).filter(({ r }) => r.errors.length);
  if (broken.length) {
    const fixInput = JSON.stringify({
      task: 'Исправь сценарии: устрани перечисленные ошибки, сохрани сюжет. Верни исправленные сценарии в том же порядке.',
      problems: broken.map(({ i }) => briefs[i]),
      previous: broken.map(({ r }) => (r as BatchResult & { raw: unknown }).raw ?? null),
      errors: broken.map(({ r }) => r.errors.slice(0, 8)),
    });
    const fixed = await call(fixInput);
    broken.forEach(({ i }, k) => {
      const r = validateScript(d.env, fixed[k], idFor(i), 1);
      results[i] = { item: items[i]!, storyboard: r.errors.length ? undefined : r.storyboard, errors: fixed[k] === undefined ? ['исправленный сценарий отсутствует в ответе'] : r.errors };
    });
  }
  return { results: results.map(({ item, storyboard, errors }) => ({ item, storyboard, errors })), costRub: cost, requests };
}
