import { clampToSchema, SPOKEN_KEYS } from '../generator/sanitize.js';
import { BudgetError, OpenAiIncompleteError } from '../core/errors.js';
import { redact } from '../core/redact.js';
import { agendaBrief } from './agenda.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { estimateSpeechkitRequestsRub } from '../adapters/pricing.js';
import { BudgetCeilingError } from './meter.js';
import { fingerprint, similarity } from './research.js';
import { estimateScriptRequestRub, type GenerateOptions } from '../adapters/openai.js';
import { checkEpisode } from '../video/engine/validate.js';
import { checkDescriptions, FORBIDDEN_PROMISES } from './descriptions.js';
import { safeJson } from './research.js';
import { compileStoryboard, STORYBOARD_BEAT_TEXT_MAX, STORYBOARD_JSON_SCHEMA, type Storyboard, StoryboardZ } from './storyboard.js';
import type { EditorialState, LibraryScript, Problem, ScriptVersionE } from './types.js';
import { EXPERT_LIBRARY_JSON_SCHEMA, EXPERT_SCRIPT_INSTRUCTIONS, type ExpertPlan, ExpertPlanZ, planMeta, planToScript } from '../expert/plan.js';
import { checkExpertScript, compileExpert } from '../expert/script.js';
import { ctaContextFromEnv } from '../expert/cta.js';
import { planNarrationChunks } from '../production/narration.js';
import { estimateSpeechkitRequestRub } from '../adapters/pricing.js';
import type { EpisodeT } from '../video/engine/schema.js';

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

function libraryResponseSchema(expert: boolean) {
  return { name: 'scripts', schema: expert ? EXPERT_LIBRARY_JSON_SCHEMA : LIBRARY_JSON_SCHEMA };
}

const ScriptsZ = z.object({ scripts: z.array(z.unknown()) });

export interface PlanItem {
  problemId: string;
  angle: LibraryScript['angle'];
  feedback?: string;
  /** CF-05: указание редактора автопилота (слот 70/20/10, тип хука, формат подачи). */
  directive?: string;
}

/** План библиотеки на неделю: недостающие основные сценарии для пула + дополнительные к лучшим проблемам. */
export function planLibrary(ed: EditorialState, week: string, target: number, pool: number): PlanItem[] {
  const active = Object.values(ed.problems)
    .filter((p) => (p.status === 'new' || p.status === 'scripted') && p.origin !== 'demo')
    .sort((a, b) => b.score - a.score)
    .slice(0, pool);
  const weekScripts = Object.values(ed.scripts).filter((s) => s.week === week && !s.demo && s.status !== 'invalid' && s.status !== 'rejected');
  const has = (pid: string, angle: string) => weekScripts.filter((s) => s.problemId === pid && s.angle === angle).length;
  const plan: PlanItem[] = active.filter((p) => !has(p.id, 'main')).map((p) => ({ problemId: p.id, angle: 'main' }));
  const extrasTarget = Math.max(3, target - Math.min(pool, active.length));
  const extrasNeed = Math.max(0, extrasTarget - weekScripts.filter((s) => s.angle === 'extra').length);
  for (let i = 0; i < extrasNeed && active.length; i++) plan.push({ problemId: active[i % active.length]!.id, angle: 'extra' });
  return plan.slice(0, Math.max(0, target - weekScripts.length));
}

/**
 * CF-04: короткий производственный цикл — ровно четыре экспертных сценария вместо недельной библиотеки:
 * три практические темы (боли сотрудников) и один актуальный инфоповод («Повестка»). Если подтверждённого
 * инфоповода нет — четвёртая практическая тема (и об этом сообщается владельцу).
 */
export const CYCLE_SIZE = 4;
export function planCycle(ed: EditorialState): { items: PlanItem[]; agenda: boolean } {
  const used = new Set(Object.values(ed.scripts).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => s.problemId));
  const fresh = Object.values(ed.problems)
    .filter((p) => p.status === 'new' && p.origin !== 'demo' && !used.has(p.id))
    .sort((a, b) => b.score - a.score);
  const agenda = fresh.find((p) => p.direction === 'agenda');
  const pains = fresh.filter((p) => p.direction !== 'agenda').slice(0, agenda ? CYCLE_SIZE - 1 : CYCLE_SIZE);
  const items: PlanItem[] = [...pains, ...(agenda ? [agenda] : [])].map((p) => ({ problemId: p.id, angle: 'main' as const }));
  return { items, agenda: !!agenda };
}

/** Сценарии цикла всегда в экспертном формате GENNADY 3.0, независимо от EDITORIAL_FORMAT. */
export const expertEnv = (env: Env): Env => ({ ...env, EDITORIAL_FORMAT: 'expert' });

export function batchCostEstimate(env: Env, items: number): number {
  return estimateScriptRequestRub(env, {
    instructions: env.EDITORIAL_FORMAT === 'expert' ? EXPERT_SCRIPT_INSTRUCTIONS : SCRIPT_INSTRUCTIONS,
    input: 'x'.repeat(900 * items + 400),
    jsonSchema: libraryResponseSchema(env.EDITORIAL_FORMAT === 'expert'),
    maxOutputTokens: Math.min(env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, 3500 * items),
  });
}

export function libraryCostEstimate(env: Env, items: number): { batches: number; perBatchRub: number; totalRub: number } {
  const b = Math.max(1, env.LIBRARY_BATCH);
  const batches = Math.ceil(items / b);
  const perBatchRub = batchCostEstimate(env, b);
  // +1 запрос на исправление на каждые 4 пачки (оценка с запасом)
  return { batches, perBatchRub, totalRub: perBatchRub * (batches + Math.ceil(batches / 4)) };
}

/**
 * Прогноз озвучки экспертного ролика: связные запросы рассказчика, ВКЛЮЧАЯ озвученный призыв в финале
 * (берётся вариант, который попадёт в ролик на площадке производства).
 */
export function expertForecastRub(env: Env, ep: EpisodeT): number {
  return planNarrationChunks(ep).reduce((a, c) => a + estimateSpeechkitRequestRub(env, c.text), 0);
}

/** Прогноз расходов на производство одного ролика: озвучка всех реплик SpeechKit (рендер — 0 ₽ API). */
export function productionForecastRub(env: Env, sb: Storyboard, ep?: EpisodeT): number {
  if (ep?.kind === 'expert') return expertForecastRub(env, ep);
  return estimateSpeechkitRequestsRub(env, sb.scenes.flatMap((s) => s.beats.map((b) => b.text)));
}

/** Слова сценария (основы ≥ 4 букв) для сравнения сюжетов. */
export function plotWords(sb: Storyboard): string {
  return fingerprint([sb.hook, sb.conflict, sb.plot, sb.twist, sb.ending, ...sb.scenes.flatMap((s) => s.beats.map((b) => b.text))].join(' '));
}
export const SAME_PLOT_THRESHOLD = 0.55;
/** Имена персонажей есть в любом сюжете — для проверки связи описания с сюжетом не считаются. */
const NAME_STEMS = new Set(['генна', 'генад', 'шефа', 'лиса', 'кроли', 'робот']);
const stems = (t: string) => new Set(fingerprint(t).split(' ').filter((w) => w.length >= 4 && !NAME_STEMS.has(w)));

/** Описание должно говорить о конкретном сюжете: не меньше двух общих основ слов с сюжетом и репликами. */
export function descriptionMatchesPlot(sb: Storyboard, d: { title: string; description: string }): boolean {
  const plot = stems([sb.title, sb.hook, sb.plot, sb.twist, sb.ending, ...sb.scenes.flatMap((s) => s.beats.map((b) => b.text))].join(' '));
  let n = 0;
  for (const w of stems(`${d.title} ${d.description}`)) if (plot.has(w)) n++;
  return n >= 2;
}

export interface ExistingScript {
  id: string;
  title: string;
  words: string;
}

export function scriptHash(sb: Storyboard): string {
  return createHash('sha256').update(JSON.stringify(sb)).digest('hex');
}

/** Полная проверка сценария перед производством: схема, сборка эпизода, валидатор движка, описания, обещания. */
export function validateScript(env: Env, raw: unknown, id: string, v: number, existing: ExistingScript[] = []): { storyboard?: Storyboard; version?: Omit<ScriptVersionE, 'source' | 'createdAt'> ; errors: string[] } {
  const parsed = StoryboardZ.safeParse(clampToSchema(StoryboardZ, raw, '', [], SPOKEN_KEYS).value);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 6).map((i) => `${i.path.join('.')}: ${i.message}`) };
  const sb = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  if (sb.scenes[0]!.beats[0]!.speaker !== 'gennady' && !sb.scenes[0]!.cast.includes('gennady')) errors.push('Геннадий должен быть в первой сцене (хук)');
  for (const sc of sb.scenes) for (const b of sc.beats) if ([...b.text].length > STORYBOARD_BEAT_TEXT_MAX) errors.push(`реплика длиннее ${STORYBOARD_BEAT_TEXT_MAX} символов: «${b.text.slice(0, 30)}…»`);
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
  for (const pl of ['youtube', 'instagram'] as const) if (!descriptionMatchesPlot(sb, sb.descriptions[pl])) errors.push(`описание ${pl === 'youtube' ? 'YouTube' : 'Instagram'} не связано с сюжетом сценария`);
  // содержательное различие с уже написанными сценариями (заголовок и сюжет)
  const words = plotWords(sb);
  const tfp = fingerprint(sb.title);
  for (const ex of existing) {
    if (ex.id === id) continue;
    if (fingerprint(ex.title) === tfp || similarity(ex.words, words) >= SAME_PLOT_THRESHOLD) {
      errors.push(`повторяет сценарий ${ex.id} «${ex.title.slice(0, 40)}» — нужен другой сюжет`);
      break;
    }
  }
  return {
    storyboard: sb,
    version: { v, hash: scriptHash(sb), storyboard: sb, episode, descriptions: sb.descriptions, validation: { ok: errors.length === 0, errors, warnings } },
    errors,
  };
}

/**
 * Проверка экспертного сценария GENNADY 3.0: план → режиссёр → редакторская проверка → раскадровка с призывом для
 * площадки производства → проверка качества эпизода → описания → отличие от уже написанных.
 */
export function validateExpert(env: Env, raw: unknown, id: string, v: number, existing: ExistingScript[] = []): ReturnType<typeof validateScript> & { plan?: ExpertPlan } {
  const parsed = ExpertPlanZ.safeParse(clampToSchema(ExpertPlanZ, raw, '', [], SPOKEN_KEYS).value);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 6).map((i) => `${i.path.join('.')}: ${i.message}`) };
  const plan = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const meta = planMeta(plan);
  let script;
  let episode: EpisodeT | undefined;
  try {
    script = planToScript(plan, id);
    const ctaContext = ctaContextFromEnv(env);
    const chk = checkExpertScript(script, env.YANDEX_TTS_CHARS_PER_SECOND, ctaContext);
    errors.push(...chk.errors);
    warnings.push(...chk.warnings);
    episode = compileExpert(script, ctaContext, { direct: true });
    const ec = checkEpisode(episode, { deferDuration: true });
    errors.push(...ec.errors);
    warnings.push(...ec.warnings);
  } catch (e) {
    errors.push(`раскадровка: ${(e as Error).message.slice(0, 200)}`);
  }
  const desc = checkDescriptions(env, plan.descriptions);
  errors.push(...desc.errors);
  for (const pl of ['youtube', 'instagram'] as const) if (!descriptionMatchesPlot(meta, plan.descriptions[pl])) errors.push(`описание ${pl === 'youtube' ? 'YouTube' : 'Instagram'} не связано с темой ролика`);
  const words = plotWords(meta);
  const tfp = fingerprint(meta.title);
  for (const ex of existing) {
    if (ex.id === id) continue;
    if (fingerprint(ex.title) === tfp || similarity(ex.words, words) >= SAME_PLOT_THRESHOLD) {
      errors.push(`повторяет сценарий ${ex.id} «${ex.title.slice(0, 40)}» — нужна другая тема или другой угол`);
      break;
    }
  }
  const hash = createHash('sha256').update(JSON.stringify({ v: 'expert-1', plan })).digest('hex');
  return {
    storyboard: meta,
    plan,
    version: { v, hash, storyboard: meta, episode, expertPlan: plan, ...(script ? { expert: script } : {}), descriptions: plan.descriptions, validation: { ok: errors.length === 0, errors, warnings } },
    errors,
  };
}

/** Повторная проверка результата генерации или правки — в формате, в котором он создан. */
export function revalidate(env: Env, res: { storyboard?: Storyboard; plan?: ExpertPlan }, id: string, v: number, existing: ExistingScript[] = []) {
  return res.plan ? validateExpert(env, res.plan, id, v, existing) : validateScript(env, res.storyboard, id, v, existing);
}

export interface GenerateDeps {
  env: Env;
  generate: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
}

export interface BatchResult {
  item: PlanItem;
  storyboard?: Storyboard;
  /** GENNADY 3.0: план экспертного сценария (EDITORIAL_FORMAT=expert). */
  plan?: ExpertPlan;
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
    ...(item.directive ? { editorDirective: item.directive } : {}),
    ...(p.agenda ? { agenda: agendaBrief(p) } : {}),
  };
}

/** Генерация пачки сценариев одним запросом; при ошибках проверки — не более одного запроса на исправление. */
export function existingScripts(ed: EditorialState, exceptId?: string): ExistingScript[] {
  return Object.values(ed.scripts)
    .filter((s) => !s.demo && s.id !== exceptId && s.status !== 'invalid' && s.status !== 'rejected')
    .map((s) => {
      const v = s.versions.find((x) => x.v === s.current) ?? s.versions.at(-1)!;
      return { id: s.id, title: v.storyboard.title, words: plotWords(v.storyboard) };
    });
}

export async function generateBatch(
  d: GenerateDeps,
  ed: EditorialState,
  items: PlanItem[],
  idFor: (i: number) => string,
  opts: {
    exceptScriptId?: string;
    repair?: boolean;
    onAccepted?: (results: BatchResult[]) => Promise<void>;
    beforeRequest?: (items: PlanItem[], repair: boolean) => Promise<string>;
    checkPlan?: (plan: ExpertPlan, item: PlanItem) => string[];
  } = {},
): Promise<{ results: BatchResult[]; costRub: number; requests: number; stoppedByBudget?: boolean }> {
  const briefs = items.map((it) => {
    const p = ed.problems[it.problemId]!;
    const siblings = Object.values(ed.scripts).filter((s) => s.problemId === p.id).map((s) => s.versions.at(-1)!.storyboard.title);
    return problemBrief(p, it, siblings);
  });
  let cost = 0;
  let requests = 0;
  const expert = d.env.EDITORIAL_FORMAT === 'expert';
  const check = (raw: unknown, id: string, item: PlanItem) => {
    if (!expert) return validateScript(d.env, raw, id, 1, [...existing, ...accepted]);
    const result = validateExpert(d.env, raw, id, 1, [...existing, ...accepted]);
    if (result.plan && !result.errors.length && opts.checkPlan) result.errors.push(...opts.checkPlan(result.plan, item));
    return result;
  };
  const call = async (input: string, requested: PlanItem[], repair: boolean) => {
    const videoId = await opts.beforeRequest?.(requested, repair);
    requests++;
    const out = await d.generate({
      instructions: expert ? EXPERT_SCRIPT_INSTRUCTIONS : SCRIPT_INSTRUCTIONS,
      input,
      allowPaid: true,
      jsonSchema: libraryResponseSchema(expert),
      maxOutputTokens: Math.min(d.env.OPENAI_SCRIPT_MAX_OUTPUT_TOKENS, 3500 * requested.length),
      videoId,
      operation: 'library.generate',
      task: 'scripts',
    });
    cost += Number.isFinite(out.costRub) ? out.costRub : 0;
    const parsed = ScriptsZ.safeParse(safeJson(out.text));
    return parsed.success ? parsed.data.scripts : [];
  };
  const existing = existingScripts(ed, opts.exceptScriptId);
  const accepted: ExistingScript[] = [];
  const first = await call(JSON.stringify({ problems: briefs }), items, false);
  const results: BatchResult[] = items.map((item, i) => {
    const r = check(first[i], idFor(i), item);
    if (!r.errors.length && r.storyboard) accepted.push({ id: idFor(i), title: r.storyboard.title, words: plotWords(r.storyboard) });
    return { item, storyboard: r.errors.length ? undefined : r.storyboard, plan: r.errors.length ? undefined : (r as { plan?: ExpertPlan }).plan, errors: first[i] === undefined ? ['сценарий отсутствует в ответе'] : r.errors, raw: first[i] } as BatchResult & { raw: unknown };
  });
  await opts.onAccepted?.(results.filter((r) => !r.errors.length));
  const broken = results.map((r, i) => ({ r, i })).filter(({ r }) => r.errors.length);
  if (broken.length && opts.repair !== false) {
    const fixInput = JSON.stringify({
      task: 'Исправь сценарии: устрани перечисленные ошибки, сохрани сюжет. Верни исправленные сценарии в том же порядке.',
      problems: broken.map(({ i }) => briefs[i]),
      previous: broken.map(({ r }) => (r as BatchResult & { raw: unknown }).raw ?? null),
      errors: broken.map(({ r }) => r.errors.slice(0, 8)),
    });
    let fixed: unknown[];
    try {
      fixed = await call(fixInput, broken.map(({ r }) => r.item), true);
    } catch (e) {
      if (e instanceof BudgetError && !results.some((r) => !r.errors.length)) throw e;
      if (e instanceof OpenAiIncompleteError) cost += e.costRub;
      const reason = e instanceof BudgetCeilingError
        ? 'остаток согласованной суммы'
        : redact(e instanceof Error ? e.message : String(e)).slice(0, 160);
      broken.forEach(({ i }) => (results[i] = { item: items[i]!, errors: [...results[i]!.errors, `исправление не выполнено: ${reason}`] }));
      return {
        results: results.map(({ item, storyboard, plan, errors }) => ({ item, storyboard, plan, errors })),
        costRub: cost, requests, stoppedByBudget: e instanceof BudgetCeilingError,
      };
    }
    broken.forEach(({ i }, k) => {
      const r = check(fixed[k], idFor(i), items[i]!);
      if (!r.errors.length && r.storyboard) accepted.push({ id: idFor(i), title: r.storyboard.title, words: plotWords(r.storyboard) });
      results[i] = { item: items[i]!, storyboard: r.errors.length ? undefined : r.storyboard, plan: r.errors.length ? undefined : (r as { plan?: ExpertPlan }).plan, errors: fixed[k] === undefined ? ['исправленный сценарий отсутствует в ответе'] : r.errors };
    });
  }
  return { results: results.map(({ item, storyboard, plan, errors }) => ({ item, storyboard, plan, errors })), costRub: cost, requests };
}
