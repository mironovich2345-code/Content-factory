import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { modelFor } from '../adapters/openaiModels.js';
import type { Env } from '../config/env.js';
import { safeZoneBrief } from '../video/engine/safeZones.js';
import { ExperimentBudget, MAX_FIX_ITERATIONS, TIERS, capRub, reserveFor, worstCaseRub, type Tier } from './budget.js';
import { planProblems } from './planlint.js';
import { estimateFor } from './estimate.js';
import { packTgz, safeUnpack } from './pack.js';
import { CLASS_RU, classifyFailure, type FailClass } from './diagnose.js';
import { MAX_REPAIRS, describeInspection, inspectScenes, isComplete, repairInput, type Inspection } from './repair.js';
import { framesFor, normalizeScenes, type Llm, type LlmCall, type LlmResult } from './pipeline.js';
import { criticInput, criticInstructions, directorInput, directorInstructions, editorInput, editorInstructions, planCheckInput, planCheckInstructions, plannerInput, plannerInstructions } from './prompts.js';
import { universeOf } from './universe.js';
import { CRITIQUE_JSON_SCHEMA, CritiqueSchema, PLAN_CHECK_JSON_SCHEMA, PLAN_JSON_SCHEMA, PlanCheckSchema, PlanSchema, SCENE_COMPONENT_MAX, SCENE_COMPONENT_MIN, SCENE_PACKAGE_JSON_SCHEMA, type Critique, type Materials, type Plan, type SceneDef } from './types.js';
import { sceneCodeErrors } from './typecheck.js';
import { validateComponent } from './validate.js';

/**
 * CF-09.4: серверная половина эксперимента (Railway). Платные запросы GPT, контроль бюджета, QC по кадрам.
 * Код сцен здесь НЕ исполняется — только проверяется статически (AST) и упаковывается для внешнего исполнителя.
 * Состояние (в т.ч. израсходованный бюджет) хранится в state.json и не сбрасывается между этапами.
 */
export interface FrameReq { name: string; frame: number; t: number; sceneId: string }
export interface HistoryItem {
  v: number; want: 'stills' | 'final'; score?: number; verdict?: string; defects?: number; note?: string; defectList?: Critique['defects'];
  /** CF-09.6: версия, чьи сцены фактически оценены/собраны в этой записи. Оценка принадлежит ТОЛЬКО этой версии сцен. */
  sceneOf?: number;
  /** Откат: сцены этой записи — копия лучшей версии `restoredFrom` (оценка не присваивается новой записи, она у исходной). */
  restoredFrom?: number;
}
export interface RemoteState {
  id: string;
  version: number;
  want: 'stills' | 'final';
  scenes: SceneDef[];
  frames: FrameReq[];
  iterations: number;
  spentRub: number;
  calls: ExperimentBudget['log'];
  history: HistoryItem[];
  status: 'awaiting_render' | 'accepted' | 'stopped' | 'experimental' | 'experimental_ready';
  stoppedBecause?: string;
  /** Метрики производства (CF-09.4): время и стоимость по этапам. */
  startedAt?: string;
  updatedAt?: string;
  /** Запрос, начатый, но не завершённый (сбой/перезапуск): при загрузке засчитывается в расход по худшему случаю — оплату нельзя «потерять». */
  inflight?: { op: string; worstRub: number; at: string };
  /** Какая модель играет режиссёра: по умолчанию Astra; Luna — только по явной команде владельца (сравнительный эксперимент). */
  director?: 'native' | 'native_aux';
  /** CF-09.6: коммерческий тариф попытки (потолок 15 ₽ Standard / 25 ₽ Pro с учётом инфраструктуры). Не задан — прежний потолок 100 ₽. */
  tier?: Tier;
  /** CF-09.5: режиссёрский план, лучшая версия, предрасчётная проверка, экспериментальный ролик. */
  plan?: Plan;
  best?: { v: number; score: number; want: 'stills' | 'final'; scenes: SceneDef[] };
  preflightDone?: boolean;
  /** true только у ролика, допущенного QC. Экспериментальный MP4 (и любой недопущенный) публиковать нельзя. */
  publishable?: boolean;
  experimental?: boolean;
  /** CF-09.7: итоговый MP4 (копия у Railway), его SHA-256 и привязанный к нему результат QC. */
  video?: { v: number; file: string; sha256: string; bytes: number; experimental: boolean; qcScore?: number; qcSha256?: string; lufs?: number; truePeakDb?: number };
  /** Прочие расходы попытки (рендер исполнителя по минутам + озвучка, если известна), ₽ — к потолку «прочее» тарифа. */
  infraRub?: number;
  renderSec?: number;
  /** Кеш оплаченного ответа QC: повторная обработка того же результата не платит повторно. */
  qc?: { key: string; text: string };
  /** Ключ последнего полностью обработанного результата исполнителя (дедупликация). */
  lastIngest?: string;
  delivered?: boolean;
  /** CF-09.8: принятые сцены неполного ответа режиссёра и найденные ошибки; сохраняются на случай остановки/перезапуска. */
  draft?: { valid: SceneDef[]; problems: string };
  /** Сколько исправляющих запросов уже потрачено на текущий некорректный ответ (максимум 2; при /cf09resume счётчик начинается заново). */
  repairs?: number;
  /** Остановка из-за некорректного ответа GPT: владелец может продолжить командой /cf09resume (бюджет и история сохраняются). */
  resumable?: boolean;
  resumes?: number;
  /** CF-09.8.1: последний отказ рендера у исполнителя (класс и причина); GPT при нём не вызывался. */
  renderFailure?: { v: number; want: 'stills' | 'final'; cls: FailClass; text: string; at: string; count: number };
  /** Диагностический повтор рендера: результат принимается без платного QC и без исправлений GPT. */
  diagnostic?: boolean;
  resends?: number;
}

/** Страж публикации: только допущенный QC ролик. Экспериментальные и недопущенные — никогда. */
export function assertPublishable(s: Pick<RemoteState, 'status' | 'experimental' | 'publishable'>): void {
  if (s.status !== 'accepted' || s.experimental || s.publishable !== true) throw new Error('публикация запрещена: ролик не допущен QC или помечен как экспериментальный');
}
/** CF-09.8: можно ли продолжить остановленный эксперимент (undefined — можно). */
export function resumeBlocker(s: RemoteState): string | undefined {
  if (s.status !== 'stopped') return `статус «${s.status}»`;
  if (s.scenes.length) return 'сцены уже созданы';
  if (!s.plan) return 'нет режиссёрского плана';
  if (!(s.resumable || /не разобран|не прошёл проверку структуры|прерван\S* во время запроса/.test(s.stoppedBecause ?? ''))) return 'остановка не связана с некорректным ответом GPT';
  return undefined;
}
const modelName = (d?: 'native' | 'native_aux') => (d === 'native' ? 'Astra' : 'Luna');

export interface StepResult { message: string; packagePath?: string; state: RemoteState }
const blocking = (d: Critique['defects'][number]) => d.severity !== 'minor';
export const FRAMES_ALLOWED = /^(manifest\.json|error\.txt|video\.mp4|frames\/?|frames\/[\w.-]+\.jpg)$/;
const MAX_VIDEO = 25 * 1024 * 1024;
const MAX_JPG = 400_000;

export class RemoteFlow {
  constructor(private readonly o: { env: Env; llm: Llm; dir: string; materials: Materials; materialsDir: string; director?: 'native' | 'native_aux'; tier?: Tier; log?: (s: string) => void }) {}
  private tier(s?: RemoteState): Tier | undefined { return s?.tier ?? this.o.tier; }
  private cur?: RemoteState;
  private get u() { return universeOf(this.o.materials); }

  private get stateFile() { return path.join(this.o.dir, 'remote', 'state.json'); }
  load(): RemoteState | undefined {
    if (!existsSync(this.stateFile)) return undefined;
    const s = JSON.parse(readFileSync(this.stateFile, 'utf8')) as RemoteState;
    if (s.inflight) {
      // процесс прервался во время платного запроса: фактическая стоимость неизвестна — засчитываем худший случай и больше не повторяем оплату
      s.spentRub += s.inflight.worstRub;
      s.calls.push({ op: `${s.inflight.op} (прерван; засчитан худший случай)`, rub: s.inflight.worstRub });
      delete s.inflight;
      if (!s.scenes.length) { s.status = 'stopped'; s.stoppedBecause = 'генерация прервана во время запроса; повторная оплата запрещена (худший случай засчитан в расход)'; }
      this.save(s);
    }
    return s;
  }
  private save(s: RemoteState) { mkdirSync(path.dirname(this.stateFile), { recursive: true }); writeFileSync(this.stateFile, JSON.stringify(s, null, 2)); }

  private budget(s?: RemoteState): ExperimentBudget {
    this.cur = s; return new ExperimentBudget(capRub(this.o.env, this.tier(s)), reserveFor(this.tier(s)), s?.spentRub ?? 0, s?.calls ?? []); }

  private async call(b: ExperimentBudget, c: LlmCall, worstChars: number, imageTokens: number, reserveAfter: number): Promise<LlmResult | string> {
    const model = modelFor(this.o.env, c.task);
    const worst = worstCaseRub(this.o.env, model, worstChars, c.maxOutputTokens, imageTokens);
    if (!b.canAfford(worst, reserveAfter)) return `бюджет: «${c.operation}» (${model}) в худшем случае ${Number.isFinite(worst) ? worst.toFixed(2) + ' ₽' : 'цена неизвестна'}, потрачено ${b.spent.toFixed(2)} ₽ из ${b.cap} ₽ (резерв ${b.reserve} ₽ не трогаем)`;
    // до отправки: фиксируем намерение на диске (spent + inflight) — при падении процесса расход не потеряется
    if (this.cur) { this.cur.inflight = { op: c.operation, worstRub: worst, at: new Date().toISOString() }; this.cur.spentRub = b.spent; this.cur.calls = b.log; this.save(this.cur); }
    const t0 = Date.now();
    try {
      const r = await this.o.llm.generate(c);
      b.add(c.operation, r.costRub, { model, inTok: r.inputTokens, outTok: r.outputTokens, reasoningTok: r.reasoningTokens, ms: Date.now() - t0 });
      return r;
    } catch (e) {
      const cost = (e as { costRub?: number }).costRub;
      // стоимость неудачного запроса неизвестна → засчитываем известную, иначе худший случай (нельзя «получить» бесплатный повтор)
      b.add(`${c.operation} (ошибка)`, typeof cost === 'number' ? cost : worst, { model, ms: Date.now() - t0 });
      return `запрос «${c.operation}» не удался: ${(e as Error).message.slice(0, 200)}`;
    } finally {
      if (this.cur) { delete this.cur.inflight; this.cur.spentRub = b.spent; this.cur.calls = b.log; this.save(this.cur); }
    }
  }

  private criticReserve(): number {
    const e = this.o.env;
    return worstCaseRub(e, modelFor(e, 'native_aux'), criticInstructions(this.u).length + 3000, 1800, 14 * (e.QC_IMAGE_INPUT_TOKENS ?? 300));
  }

  private async finish(s: RemoteState, b: ExperimentBudget, message: string, pkg = false): Promise<StepResult> {
    s.spentRub = b.spent; s.calls = b.log; s.updatedAt = new Date().toISOString();
    this.save(s);
    return { message, state: s, ...(pkg ? { packagePath: await this.buildPackage(s) } : {}) };
  }
  private stop(s: RemoteState, b: ExperimentBudget, why: string): Promise<StepResult> {
    s.status = 'stopped'; s.stoppedBecause = why;
    return this.finish(s, b, `⛔ Остановка: ${why}\nПотрачено ${b.spent.toFixed(2)} ₽ из ${b.cap} ₽.`);
  }

  /** Шаг 1: режиссёр (Astra) → сцены → пакет для внешнего рендера. */
  async generate(): Promise<StepResult> {
    const { env, materials: m } = this.o;
    if (this.load()) throw new Error('эксперимент уже начат (state.json есть); бюджет не сбрасывается');
    const plan = estimateFor(env, m, this.o.director === 'native' ? undefined : 'B', this.o.tier);
    if (!plan.fits || !Number.isFinite(plan.worstTotalRub)) throw new Error('смета не укладывается в потолок или цена неизвестна');
    const b = this.budget();
    const s: RemoteState = { director: this.o.director ?? 'native_aux', startedAt: new Date().toISOString(), id: path.basename(this.o.dir), version: 0, ...(this.o.tier ? { tier: this.o.tier } : {}), want: 'stills', scenes: [], frames: [], iterations: 0, spentRub: 0, calls: [], history: [], status: 'awaiting_render' };
    this.cur = s;
    // 1) режиссёрский план (экономичная модель) — до написания кода
    const pin = plannerInput(m);
    const pr = await this.call(b, { task: 'native_aux', instructions: plannerInstructions(this.u), input: pin, jsonSchema: { name: 'plan', schema: PLAN_JSON_SCHEMA }, maxOutputTokens: plan.planOutCap, operation: 'cf09.plan' }, plannerInstructions(this.u).length + pin.length, 0, this.criticReserve());
    if (typeof pr === 'string') return this.stop(s, b, pr);
    try { s.plan = PlanSchema.parse(JSON.parse(pr.text)); } catch (e) { return this.stop(s, b, `режиссёрский план не разобран (оплачено ${pr.costRub.toFixed(2)} ₽): ${(e as Error).message.slice(0, 150)}`); }
    // 2) анимация строго по плану
    const input = directorInput(m, undefined, s.plan);
    const r = await this.call(b, { task: s.director ?? 'native_aux', instructions: directorInstructions(this.u), input, jsonSchema: { name: 'scene_package', schema: SCENE_PACKAGE_JSON_SCHEMA }, maxOutputTokens: plan.directorOutCap, operation: 'cf09.director' }, directorInstructions(this.u).length + input.length + 6000, 0, this.criticReserve());
    if (typeof r === 'string') return this.stop(s, b, r);
    const why = await this.settleDirector(s, b, inspectScenes(m, r.text));
    if (why) return this.stop(s, b, why);
    return this.afterScenes(s, b, `План и сцены созданы (${modelName(s.director)}).`);
  }

  /** CF-09.8: разбор ответа режиссёра; при ошибках структуры — до двух исправляющих запросов (только недостающие/неверные сцены). Принятые сцены и план сохраняются. */
  private async settleDirector(s: RemoteState, b: ExperimentBudget, first: Inspection, op = 'cf09.repair'): Promise<string | undefined> {
    const { env, materials: m } = this.o;
    const plan = estimateFor(env, m, s.director === 'native' ? undefined : 'B', s.tier);
    let insp = first;
    while (!isComplete(insp)) {
      s.draft = { valid: insp.valid, problems: describeInspection(insp) }; this.save(s);
      if ((s.repairs ?? 0) >= MAX_REPAIRS) { s.resumable = true; return `ответ режиссёра не прошёл проверку структуры после ${MAX_REPAIRS} исправлений: ${describeInspection(insp)} (принятые сцены и план сохранены; продолжение — /cf09resume)`; }
      s.repairs = (s.repairs ?? 0) + 1;
      const input = repairInput(m, s.plan, insp);
      const r = await this.call(b, { task: s.director ?? 'native_aux', instructions: directorInstructions(this.u), input, jsonSchema: { name: 'scene_package', schema: SCENE_PACKAGE_JSON_SCHEMA }, maxOutputTokens: plan.directorOutCap, operation: `${op}${s.repairs}` }, directorInstructions(this.u).length + input.length + 6000, 0, this.criticReserve());
      if (typeof r === 'string') { s.resumable = !r.startsWith('бюджет:'); return `${r}${s.resumable ? '; продолжение — /cf09resume' : ''}`; }
      insp = inspectScenes(m, r.text, insp.valid);
    }
    s.scenes = normalizeScenes(m, insp.valid).scenes; s.version = 1;
    delete s.draft; delete s.resumable; s.repairs = 0;
    return undefined;
  }

  /** CF-09.8: продолжение остановленного эксперимента после явного подтверждения владельца. Бюджет, история, тариф и план сохраняются; новой попыткой не считается. */
  async resume(): Promise<StepResult> {
    const s = this.load();
    if (!s) throw new Error('эксперимент не начат');
    const why = s.stoppedBecause ?? '';
    const no = resumeBlocker(s);
    if (no) throw new Error(`продолжение невозможно: ${no}`);
    const b = this.budget(s);
    s.status = 'awaiting_render'; delete s.stoppedBecause; s.repairs = 0; s.resumes = (s.resumes ?? 0) + 1;
    s.history.push({ v: 0, want: 'stills', note: `продолжение #${s.resumes} после остановки: ${why.slice(0, 160)}` });
    const known: Inspection = s.draft?.valid.length
      ? { valid: s.draft.valid, problems: [s.draft.problems], badIds: [] }
      : { valid: [], problems: [], fatal: s.draft?.problems || why.slice(0, 600) || 'предыдущий ответ не прошёл проверку', badIds: [] };
    const fail = await this.settleDirector(s, b, known, `cf09.resume${s.resumes}.repair`);
    if (fail) return this.stop(s, b, fail);
    return this.afterScenes(s, b, `Продолжение после некорректного ответа: сцены получены (${modelName(s.director)}).`);
  }

  /** Статическая проверка (бесплатно); при ошибках — платное исправление только этих сцен (считается доработкой). */
  private async afterScenes(s: RemoteState, b: ExperimentBudget, head: string): Promise<StepResult> {
    for (;;) {
      // CF-09.8.2: AST + типы API набора — ошибки имён, поз, предметов и локаций ловятся здесь бесплатно, а не рендером на VM
      const errs = sceneCodeErrors(s.scenes, this.u.kitModule, validateComponent);
      if (!Object.keys(errs).length) break;
      if (s.iterations >= MAX_FIX_ITERATIONS) return this.stop(s, b, `код сцен не прошёл проверку: ${Object.entries(errs).map(([k, e]) => `${k}: ${e[0]}`).join('; ')}`);
      const why = await this.fix(s, b, Object.keys(errs), [], errs);
      if (why) return this.stop(s, b, why);
    }
    // проверка соответствия «действие ↔ содержание речи» по тексту ДО дорогого рендера (один раз за эксперимент)
    if (!s.preflightDone && s.plan && s.want === 'stills') {
      s.preflightDone = true;
      const pc = await this.preflight(s, b);
      if (typeof pc !== 'string' && pc.length && s.iterations < MAX_FIX_ITERATIONS) {
        const why = await this.fix(s, b, [...new Set(pc.map((d) => d.sceneId))], pc, {});
        if (why) return this.stop(s, b, why);
        return this.afterScenes(s, b, 'Расхождения плана и речи исправлены до рендера.');
      }
    }
    s.frames = framesFor(this.o.materials, s.scenes).map((f) => ({ name: f.name, frame: f.frame, t: f.t, sceneId: f.sceneId }));
    s.status = 'awaiting_render';
    return this.finish(s, b, `${head} Версия v${s.version}, этап «${s.want === 'final' ? 'итоговое видео' : 'контрольные кадры'}». Потрачено ${b.spent.toFixed(2)} ₽ из ${b.cap} ₽ (резерв ${b.reserve} ₽).`, true);
  }

  private async preflight(s: RemoteState, b: ExperimentBudget): Promise<Critique['defects'] | string> {
    const plan = estimateFor(this.o.env, this.o.materials, s.director === 'native' ? undefined : 'B', s.tier);
    const input = planCheckInput(this.o.materials, s.plan!, s.scenes);
    const r = await this.call(b, { task: 'native_aux', instructions: planCheckInstructions(), input, jsonSchema: { name: 'plan_check', schema: PLAN_CHECK_JSON_SCHEMA }, maxOutputTokens: plan.checkOutCap, operation: 'cf09.plancheck' }, planCheckInstructions().length + input.length, 0, this.criticReserve());
    if (typeof r === 'string') return r;
    // CF-09.6: бесплатные локальные проверки плана (крупность, камера, взаимодействие, субтитры) добавляются к замечаниям GPT
    const sceneAt = (lineId: string) => { const l = this.o.materials.lines.find((x) => x.id === lineId); return s.scenes.find((y) => l && l.startSec >= y.startSec - 1e-6 && l.startSec < y.startSec + y.durationSec - 1e-6) ?? s.scenes[0]!; };
    const lint = planProblems(s.plan!).map((x) => ({ lineId: x.lineId, sceneId: sceneAt(x.lineId).id, severity: 'major' as const, problem: x.problem, fix: x.fix }));
    try {
      const pc = PlanCheckSchema.parse(JSON.parse(r.text));
      return [...lint, ...pc.mismatches.filter((x) => x.severity !== 'minor')].map((x) => ({ sceneId: x.sceneId, at: s.scenes.find((y) => y.id === x.sceneId)?.startSec ?? 0, severity: x.severity, problem: `реплика ${x.lineId}: ${x.problem}`, fix: x.fix }));
    } catch (e) { return `проверка плана не разобрана: ${(e as Error).message.slice(0, 100)}`; }
  }

  private async fix(s: RemoteState, b: ExperimentBudget, ids: string[], defects: Critique['defects'], extra: Record<string, string[]>): Promise<string | undefined> {
    const { env, materials: m } = this.o;
    const problem = s.scenes.filter((x) => ids.includes(x.id));
    if (!problem.length) return 'нет сцен для исправления';
    const plan = estimateFor(env, m, s.director === 'native' ? undefined : 'B', s.tier);
    let pending = ids.filter((id) => problem.some((x) => x.id === id));
    let extraNow = extra; let issues = '';
    for (let k = 0; k <= MAX_REPAIRS; k++) {
      const cur = s.scenes.filter((x) => pending.includes(x.id));
      const input = editorInput(m, cur, defects.filter((d) => pending.includes(d.sceneId) || !ids.includes(d.sceneId)), extraNow);
      const op = k === 0 ? `cf09.fix${s.iterations + 1}` : `cf09.fix${s.iterations}.repair${k}`;
      const r = await this.call(b, { task: s.director ?? 'native_aux', instructions: editorInstructions(this.u), input, jsonSchema: { name: 'scene_package', schema: SCENE_PACKAGE_JSON_SCHEMA }, maxOutputTokens: plan.editorOutCap, operation: op }, editorInstructions(this.u).length + input.length, 0, this.criticReserve());
      if (typeof r === 'string') return r;
      if (k === 0) s.iterations++;
      // CF-09.8: ответ разбирается по сценам; валидные заменяют старые, невалидные запрашиваются заново (до двух раз) вместе с конкретными ошибками
      const insp = inspectScenes(m, r.text, [], { coverage: false });
      const got = insp.valid.filter((n) => pending.includes(n.id));
      if (got.length) {
        s.scenes = s.scenes.map((x) => { const n = got.find((y) => y.id === x.id); return n ? { ...n, startSec: x.startSec, durationSec: x.durationSec, text: x.text } : x; });
        if (k === 0 || !s.history.length || !/исправлены сцены/.test(s.history[s.history.length - 1]!.note ?? '')) { s.version++; s.want = 'stills'; s.history.push({ v: s.version, want: 'stills', note: `исправлены сцены: ${got.map((x) => x.id).join(', ')}` }); }
        else s.history[s.history.length - 1]!.note += `, ${got.map((x) => x.id).join(', ')}`;
        pending = pending.filter((id) => !got.some((g) => g.id === id));
      }
      issues = describeInspection(insp) || (got.length ? '' : 'в ответе нет нужных сцен');
      if (!pending.length) return undefined;
      if (k >= MAX_REPAIRS) return `ответ редактора не разобран после ${MAX_REPAIRS} исправлений (оплачено ${s.spentRub.toFixed(2)} ₽): ${issues.slice(0, 150)}`;
      extraNow = Object.fromEntries(pending.map((id) => [id, [`предыдущий ответ не прошёл проверку структуры: ${issues.slice(0, 300) || 'сцена не возвращена'}; верни полную сцену ${id}: component от ${SCENE_COMPONENT_MIN} до ${SCENE_COMPONENT_MAX} символов`]]));
    }
    return undefined;
  }

  /** CF-09.8.1: подготовка безопасного повтора рендера (GPT не вызывается, бюджет и квота не меняются). diag — результат без платного QC. */
  prepareResend(diag: boolean): RemoteState {
    const s = this.load();
    if (!s) throw new Error('эксперимент не начат');
    if (s.status !== 'awaiting_render' && !(s.status === 'experimental' && s.want === 'final')) throw new Error(`статус «${s.status}»: ожидающего рендера нет`);
    if ((s.resends ?? 0) >= 8) throw new Error('лимит повторов рендера исчерпан (8)');
    s.resends = (s.resends ?? 0) + 1; s.diagnostic = diag; delete s.lastIngest; delete s.qc;
    s.history.push({ v: s.version, want: s.want, note: `повтор рендера #${s.resends}${diag ? ' (диагностика без QC)' : ''}` });
    this.save(s);
    return s;
  }

  /** Шаг 2: кадры от внешнего исполнителя → Luna-QC → принять / запросить итоговое видео / исправить сцены Astra. */
  async ingest(framesTgz: string): Promise<StepResult> {
    const key = createHash('sha256').update(readFileSync(framesTgz)).digest('hex');
    const s0 = this.load();
    if (s0?.lastIngest === key) return { message: `Результат уже обработан (${key.slice(0, 8)}): повторная оплата и повторная обработка не выполняются.`, state: s0 };
    const r = await this.ingestInner(framesTgz, key);
    const s1 = this.load();
    if (s1) { s1.lastIngest = key; delete s1.qc; this.save(s1); r.state = s1; }
    return r;
  }

  private async ingestInner(framesTgz: string, key: string): Promise<StepResult> {
    const s = this.load();
    if (!s) throw new Error('эксперимент не начат: сначала /cf09generate');
    if (s.status !== 'awaiting_render' && !(s.status === 'experimental' && s.want === 'final')) throw new Error(`эксперимент уже в статусе «${s.status}»`);
    const { env, materials: m } = this.o;
    const b = this.budget(s);
    const dest = path.join(this.o.dir, 'remote', `in-v${s.version}-${s.want}`);
    await safeUnpack(framesTgz, dest, FRAMES_ALLOWED);
    const man = existsSync(path.join(dest, 'manifest.json')) ? (JSON.parse(readFileSync(path.join(dest, 'manifest.json'), 'utf8')) as { id?: string; version?: number; want?: string; ok?: boolean; renderSec?: number; videoSha256?: string; videoBytes?: number; lufs?: number; truePeakDb?: number }) : {};
    if (man.id !== s.id || man.version !== s.version || man.want !== s.want) throw new Error(`архив не от этой версии: ожидается ${s.id} v${s.version} «${s.want}», в архиве ${man.id} v${man.version} «${man.want}»`);
    // ошибка рендера у исполнителя → исправление кода (платная доработка, только сцена с ошибкой)
    if (man.ok === false || !existsSync(path.join(dest, 'frames'))) {
      const err = existsSync(path.join(dest, 'error.txt')) ? readFileSync(path.join(dest, 'error.txt'), 'utf8').slice(0, 1200) : 'кадры не получены';
      // CF-09.8.1: платное исправление кода только для ошибок TSX. Chromium, память, таймаут и инфраструктура кодом сцены не лечатся — GPT не вызывается.
      const cls = classifyFailure(err);
      if (cls !== 'tsx' || s.diagnostic) {
        s.renderFailure = { v: s.version, want: s.want, cls, text: err.slice(0, 500), at: new Date().toISOString(), count: (s.renderFailure?.v === s.version && s.renderFailure.want === s.want ? s.renderFailure.count : 0) + 1 };
        return this.finish(s, b, `⛔ Рендер ${s.id} v${s.version} («${s.want === 'final' ? 'итог' : 'кадры'}») не удался: ${CLASS_RU[cls]}.\n${err.slice(0, 400)}\nGPT не вызывался, расход не изменился (${b.spent.toFixed(2)} ₽ из ${b.cap} ₽). Повтор тем же пакетом: /cf09resend ${s.id.replace(/-luna$/, '')}; диагностика без QC: /cf09resend ${s.id.replace(/-luna$/, '')} diag.`);
      }
      if (s.iterations >= MAX_FIX_ITERATIONS) return this.stop(s, b, `рендер не удался, доработки исчерпаны: ${err.slice(0, 200)}`);
      const why = await this.fix(s, b, [s.scenes[0]!.id], [], { [s.scenes[0]!.id]: [`рендер у исполнителя не удался: ${err}`] });
      if (why) return this.stop(s, b, why);
      return this.afterScenes(s, b, 'Исправлена ошибка рендера.');
    }
    // прочие расходы попытки: минуты работы исполнителя (+ озвучка, если известна) — к потолку «прочее» тарифа
    if (typeof man.renderSec === 'number' && man.renderSec >= 0) { s.renderSec = (s.renderSec ?? 0) + man.renderSec; s.infraRub = (s.infraRub ?? 0) + (man.renderSec / 60) * env.CF09_EXEC_RUB_PER_MIN; }
    const otherCap = s.tier ? TIERS[s.tier].other : Infinity;
    delete s.renderFailure;
    // CF-09.8.1: диагностический рендер — результат проверен структурно, платный QC не вызывается
    if (s.diagnostic) {
      delete s.diagnostic;
      const n = existsSync(path.join(dest, 'frames')) ? readdirSync(path.join(dest, 'frames')).length : 0;
      s.history.push({ v: s.version, want: s.want, note: `диагностический рендер: кадров ${n}${man.renderSec !== undefined ? `, ${man.renderSec} с` : ''}${man.videoSha256 ? `, MP4 SHA ${man.videoSha256.slice(0, 12)}…` : ''}` });
      return this.finish(s, b, `🔍 Диагностический рендер ${s.id} v${s.version} («${s.want === 'final' ? 'итог' : 'кадры'}») выполнен: кадров ${n}${man.renderSec !== undefined ? `, ${man.renderSec} с` : ''}. QC не вызывался, расход GPT не изменился (${b.spent.toFixed(2)} ₽). Для полноценного QC — /cf09resend ${s.id.replace(/-luna$/, '')}.`);
    }
    // итоговое видео: сохраняем копию, сверяем контрольную сумму с манифестом
    let video: RemoteState['video'];
    if (s.want === 'final') {
      const vf = path.join(dest, 'video.mp4');
      if (!existsSync(vf)) return this.stop(s, b, 'исполнитель не вернул итоговый MP4 (video.mp4)');
      const bytes = readFileSync(vf);
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length > MAX_VIDEO || sha !== man.videoSha256) return this.stop(s, b, 'контрольная сумма итогового MP4 не совпала с манифестом исполнителя — результат отвергнут');
      const keep = path.join(this.o.dir, 'remote', 'video', `${s.id}-v${s.version}${s.experimental ? '-EXPERIMENTAL' : ''}.mp4`);
      mkdirSync(path.dirname(keep), { recursive: true });
      copyFileSync(vf, keep);
      video = { v: s.version, file: keep, sha256: sha, bytes: bytes.length, experimental: !!s.experimental, ...(man.lufs !== undefined ? { lufs: man.lufs } : {}), ...(man.truePeakDb !== undefined ? { truePeakDb: man.truePeakDb } : {}) };
    }
    // экспериментальный итог: QC не выполняется (бесплатно), публикация запрещена
    if (s.status === 'experimental' && video) {
      s.video = video; s.status = 'experimental_ready'; s.publishable = false;
      return this.finish(s, b, `🧪 Экспериментальный MP4 ${s.id} v${s.version} получен (SHA-256 ${video.sha256.slice(0, 12)}…). QC не пройден — только для ручной оценки, публикация запрещена.`);
    }
    if ((s.infraRub ?? 0) > otherCap) return this.stop(s, b, `прочие расходы попытки ${s.infraRub!.toFixed(2)} ₽ превысили потолок ${otherCap} ₽ тарифа`);
    const images: string[] = [];
    for (const f of s.frames) {
      const file = path.join(dest, 'frames', `${f.name}.jpg`);
      if (!existsSync(file)) throw new Error(`в архиве нет кадра ${f.name}.jpg`);
      const buf = readFileSync(file);
      if (buf.length > MAX_JPG || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error(`кадр ${f.name}.jpg не JPEG или слишком большой`);
      images.push(`data:image/jpeg;base64,${buf.toString('base64')}`);
    }
    // сравнение — с ЛУЧШЕЙ версией (после отката текущие сцены происходят от неё), а не с последней худшей
    const prev = (s.best && s.history.find((h) => h.v === s.best!.v && h.score !== undefined && !h.restoredFrom)) || [...s.history].reverse().find((h) => h.score !== undefined && !h.restoredFrom);
    const input = criticInput(m, s.frames, m.lines.map((l) => l.text).join(' '), safeZoneBrief(), prev ? { v: prev.v, score: prev.score!, defects: prev.defectList ?? [] } : undefined);
    const plan = estimateFor(env, m, undefined, s.tier);
    let r: LlmResult | string;
    if (s.qc?.key === key) r = { text: s.qc.text, costRub: 0 }; // оплаченный ответ уже есть: повторной оплаты нет
    else r = await this.call(b, { task: 'native_aux', instructions: criticInstructions(this.u), input, images, jsonSchema: { name: 'critique', schema: CRITIQUE_JSON_SCHEMA }, maxOutputTokens: plan.criticOutCap, operation: `cf09.critic.${s.want}` }, criticInstructions(this.u).length + input.length, images.length * (env.QC_IMAGE_INPUT_TOKENS ?? 300), 0);
    if (typeof r === 'string') return this.stop(s, b, r);
    if (s.qc?.key !== key) { s.qc = { key, text: r.text }; s.spentRub = b.spent; s.calls = b.log; this.save(s); }
    let c: Critique;
    try { c = CritiqueSchema.parse(JSON.parse(r.text)); } catch (e) { return this.stop(s, b, `ответ критика не разобран: ${(e as Error).message.slice(0, 120)}`); }
    const defects = c.defects.filter(blocking);
    const ok = c.verdict === 'accept' && c.score >= 88 && !defects.length;
    s.history.push({ v: s.version, want: s.want, score: c.score, verdict: c.verdict, defects: defects.length, defectList: defects, sceneOf: s.version, ...(video ? { note: `видео SHA-256 ${video.sha256}` } : {}) });
    // лучшая версия сохраняется; при регрессии следующая правка идёт от лучшей версии, а не от худшей
    let regress = '';
    let fixDefects = defects;
    if (!s.best || c.score > s.best.score) s.best = { v: s.version, score: c.score, want: s.want, scenes: s.scenes };
    else if (c.score < s.best.score) {
      regress = ` Регрессия: v${s.version} (${c.score}) хуже лучшей v${s.best.v} (${s.best.score}) — правка продолжится от лучшей.`;
      s.scenes = s.best.scenes;
      // дефекты принадлежат худшей версии и к сценам лучшей не относятся: правим лучшую по ЕЁ собственным дефектам
      const bh = s.history.find((h) => h.v === s.best!.v && h.defectList);
      fixDefects = bh?.defectList?.filter(blocking) ?? [];
      s.history.push({ v: s.version, want: s.want, note: `откат к лучшей v${s.best.v}: оценка ${s.best.score} принадлежит v${s.best.v}, не этой записи`, restoredFrom: s.best.v, sceneOf: s.best.v });
    }
    const sum = `QC (Luna), v${s.version} «${s.want === 'final' ? 'итоговое видео' : 'кадры'}»: оценка ${c.score}, дефектов ${defects.length}.${regress}`;
    if (ok && s.want === 'stills') { s.want = 'final'; return this.afterScenes(s, b, `${sum} Кадры допущены — нужен итоговый рендер с озвучкой.`); }
    if (ok) { if (video) s.video = { ...video, qcScore: c.score, qcSha256: video.sha256 }; s.status = 'accepted'; s.publishable = true; return this.finish(s, b, `✅ ${sum} ДОПУЩЕНО. MP4 лежит у исполнителя (${s.id}-v${s.version}.mp4). Потрачено ${b.spent.toFixed(2)} ₽ из ${b.cap} ₽.`); }
    if (s.iterations >= MAX_FIX_ITERATIONS) return this.stop(s, b, `${sum} Две доработки исчерпаны. Дефекты: ${defects.map((d) => `${d.sceneId}@${d.at.toFixed(1)}: ${d.problem}`).join('; ').slice(0, 400)}`);
    const fixIds = [...new Set(fixDefects.map((d) => d.sceneId))];
    if (!fixIds.length) return this.stop(s, b, `${sum} Править нечего: у лучшей версии нет блокирующих дефектов.`);
    const why = await this.fix(s, b, fixIds, fixDefects, {});
    if (why) return this.stop(s, b, `${sum} ${why}`);
    return this.afterScenes(s, b, `${sum} ${modelName(s.director)} исправила только проблемные сцены.`);
  }

  /**
   * Итоговый MP4 для ручной оценки даже без допуска QC (бесплатно, GPT не вызывается): берётся ЛУЧШАЯ версия.
   * Ролик помечается экспериментальным; автоматическая публикация запрещена (assertPublishable).
   */
  async requestFinal(): Promise<StepResult> {
    const s = this.load();
    if (!s || !s.scenes.length) throw new Error('нет сцен: сначала /cf09generate');
    if (s.status === 'awaiting_render' && s.want === 'final' && !s.experimental) throw new Error('итоговый рендер уже запрошен в обычном порядке');
    if (s.status === 'accepted') throw new Error('ролик уже допущен QC — экспериментальная копия не нужна');
    const base = s.best?.scenes ?? s.scenes;
    s.scenes = base; s.version++; s.want = 'final'; s.experimental = true; s.publishable = false; s.status = 'experimental';
    s.frames = framesFor(this.o.materials, s.scenes).map((f) => ({ name: f.name, frame: f.frame, t: f.t, sceneId: f.sceneId }));
    s.history.push({ v: s.version, want: 'final', note: `экспериментальный итог лучшей версии${s.best ? ` v${s.best.v} (${s.best.score})` : ''}`, ...(s.best ? { restoredFrom: s.best.v, sceneOf: s.best.v } : {}) });
    s.updatedAt = new Date().toISOString();
    this.save(s);
    return { message: `🧪 ${s.id}: экспериментальный итоговый рендер ${s.best ? `лучшей версии v${s.best.v} (оценка ${s.best.score})` : 'текущей версии'}. QC не пройден — ролик только для ручной оценки, публикация запрещена. GPT не вызывался, расходов нет.`, state: s, packagePath: await this.buildPackage(s) };
  }

  /** Пакет текущей версии (для повторной постановки в очередь после сбоя). */
  async currentPackage(): Promise<string | undefined> {
    const s = this.load();
    if (!s || !s.scenes.length || (s.status !== 'awaiting_render' && s.status !== 'experimental')) return undefined;
    const f = path.join(this.o.dir, 'remote', `cf09-scenes-${s.id}-v${s.version}-${s.want}.tgz`);
    return existsSync(f) ? f : this.buildPackage(s);
  }

  markDelivered(): void { const s = this.load(); if (s) { s.delivered = true; this.save(s); } }

  /** Пакет для внешнего исполнителя: сценарий (материалы), сцены, манифест; озвучка — только для итогового рендера. Без секретов. */
  async buildPackage(s: RemoteState): Promise<string> {
    const m = this.o.materials;
    const stage = path.join(this.o.dir, 'remote', `pkg-v${s.version}-${s.want}`);
    mkdirSync(path.join(stage, 'scenes'), { recursive: true });
    writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ id: s.id, version: s.version, want: s.want, fps: m.fps, frames: s.frames, ...(s.experimental ? { experimental: true } : {}), universe: m.universe ?? 'gennady', universeVersion: m.universeVersion ?? 1 }, null, 2));
    writeFileSync(path.join(stage, 'materials.json'), JSON.stringify(m, null, 2));
    writeFileSync(path.join(stage, 'scenes.json'), JSON.stringify(s.scenes, null, 2));
    for (const sc of s.scenes) writeFileSync(path.join(stage, 'scenes', `${sc.id}.tsx`), sc.component);
    const entries = ['manifest.json', 'materials.json', 'scenes.json', 'scenes'];
    if (s.want === 'final') {
      mkdirSync(path.join(stage, 'audio'), { recursive: true });
      for (const l of m.lines) if (l.audio && existsSync(path.join(this.o.materialsDir, l.audio))) copyFileSync(path.join(this.o.materialsDir, l.audio), path.join(stage, l.audio));
      entries.push('audio');
    }
    const out = path.join(this.o.dir, 'remote', `cf09-scenes-${s.id}-v${s.version}-${s.want}.tgz`);
    await packTgz(stage, out, entries);
    return out;
  }
}

/** Метрики производства: стоимость каждого этапа, время, число исправлений, оценка. Стоимость инфраструктуры здесь НЕ измеряется — только API. */
const capRubOf = (s: RemoteState): number => (s.tier ? TIERS[s.tier].gpt : 100);
export function summarize(s: RemoteState): string {
  const rows = s.calls.map((c) => `  ${c.op}${c.model ? ` [${c.model}]` : ''}: ${c.rub.toFixed(2)} ₽${c.ms ? `, ${(c.ms / 1000).toFixed(0)} с` : ''}`);
  const wall = s.startedAt && s.updatedAt ? Math.round((Date.parse(s.updatedAt) - Date.parse(s.startedAt)) / 60000) : undefined;
  const last = s.best ? { score: s.best.score, v: s.best.v, want: s.best.want } : [...s.history].reverse().find((h) => h.score !== undefined);
  return [
    `Метрики ${s.id}: статус ${s.status}, режиссёр ${modelName(s.director)}${s.director === 'native' ? ' (явный выбор владельца)' : ''}${s.experimental ? ', ЭКСПЕРИМЕНТАЛЬНЫЙ ролик (публикация запрещена)' : ''}`,
    ...rows,
    `Итого API: ${s.spentRub.toFixed(2)} ₽ из ${capRubOf(s)} ₽ (потолок ${s.tier ? `GPT тарифа ${s.tier === 'pro' ? 'Pro (18 ₽; всего 25 ₽ на попытку)' : 'Standard (9 ₽; всего 15 ₽ на попытку)'}` : 'прежний'}); исправлений: ${s.iterations}; версий: ${s.version}`,
    `Оценка QC ЛУЧШЕЙ версии сцен: ${last ? `${last.score} (сцены v${last.v}, ${last.want})` : 'нет'}; оценки привязаны к версии сцен, откат оценку не переносит; время от старта до последнего шага: ${wall !== undefined ? `${wall} мин (включая ожидание рендера у владельца)` : 'н/д'}`,
    'Инфраструктура (Railway, исполнитель): не измеряется — добавьте вручную к итогу.',
  ].join('\n');
}
