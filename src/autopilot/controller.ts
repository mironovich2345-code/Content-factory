import { latestRenderJob, TRANSITIONS } from '../bot/types.js';
import { VISUAL_LAYOUT_REVISION } from '../qc/visualLayout.js';
import { reviewText, videoReviewBlock } from '../qc/gate.js';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { estimateScriptRequestRub, type GenerateOptions } from '../adapters/openai.js';
import { modelFor } from '../adapters/openaiModels.js';
import { estimateOpenAiRub, estimateTavilyRub, estimateVisionRub } from '../adapters/pricing.js';
import { CfError } from '../core/errors.js';
import type { TavilyResult, TavilySearchOptions } from '../adapters/tavily.js';
import { loadEpisode } from '../bot/catalog.js';
import type { BotStore } from '../bot/store.js';
import { esc, type InlineKeyboard, type Messenger, type TgCallbackQuery } from '../bot/telegram.js';
import type { BotState, Project } from '../bot/types.js';
import { rubs } from '../bot/ui.js';
import type { Env } from '../config/env.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { BudgetError } from '../core/errors.js';
import type { Ledger } from '../core/ledger.js';
import { redact } from '../core/redact.js';
import { tzOffset } from '../editorial/controller.js';
import { expertEnv, expertForecastRub, generateBatch, libraryCostEstimate, type PlanItem, type BatchResult, revalidate, batchCostEstimate } from '../editorial/library.js';
import { BudgetCeilingError, BudgetMeter, newJobBudget, remainingRub } from '../editorial/meter.js';
import { mergeProblems, researchCostEstimate, runResearch } from '../editorial/research.js';
import { zoned } from '../editorial/schedule.js';
import { emptyEditorial, type EditorialState, type LibraryScript, type Problem } from '../editorial/types.js';
import { voicingForecast, type VoicingDeps } from '../production/voicing.js';
import { qcForecastReserve, qcProductionBlock } from '../qc/providers.js';
import type { QcReport } from '../qc/types.js';
import { AUTONOMY_POLICY_VERSION, type AutonomyState, emptyAutonomy, preflight, scheduleDecision, validateActivation } from './autonomy.js';
import { volumeUsage } from '../editorial/volume.js';
import { MAX_EDIT_ATTEMPTS, OpenAiVisualEditor, remarkFrames, remarksFromIssues, runVisualRework, type EditResult } from './visualEditor.js';
import { activeVersion, addRevision, claimRepair, MAX_REPAIR_ATTEMPTS, releaseRepair, type RepairGate, type RevisionMeta } from './revisions.js';
import { verifyAndRepair } from './fixVerify.js';
import { MAX_REWORK_ATTEMPTS, MAX_TECH_RETRIES, planRework, type ReworkDecision } from './reworkPlan.js';
import { simplifyScenes } from '../qc/visualLayout.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import { analyzeCompetitors, classifyHook, factsDigest, guardHypotheses } from './analyzer.js';
import { composeAllCaptions, platformCta } from './cta.js';
import { analyzeOwn, applyStable, syncStats, valueLabel } from './feedback.js';
import type { KnowledgeBase } from './kb.js';
import { allocateSlots, type Candidate, categorize, selectTopics } from './strategy.js';
import { ANGLES, PILLAR_LABEL_RU } from '../generator/matrixLabels.js';
import { loadKnowledge } from '../generator/knowledge.js';
import { newsDue, newsQueries, storeNews, cachedUrls } from '../generator/news.js';
import { addTopics, isReserve, markUsed, nextAngle, planAngle, releaseAngle, reserveStats, reserveTopics, reusable, seedReserve, unusedCount } from '../generator/reserve.js';
import { SEED_TOPICS } from '../generator/seed.js';
import { generateTopics, refillCostEstimate } from '../generator/refill.js';
import { planText } from '../generator/quality.js';
import { reviewAutopilotPlan, scriptDirective } from './scriptAcceptance.js';
import type { TrendseeClient } from './trendsee.js';
import { estimateSpeechkitRequestRub } from '../adapters/pricing.js';
import { ScriptQueue } from '../queue/queue.js';
import { ADAPT_INSTRUCTIONS, adaptText } from '../queue/adapt.js';
import { normalizeStoryboard, classify, type Reason } from '../queue/normalize.js';
import { type AngleId, type Pillar, type AutopilotRun, type Category, CATEGORY_LABEL, type KbFile, type KbTopic, type RunBudget, type RunItem, type RunStage, SLOT_LABEL, STAGE_LABEL_RU, type Slot, type VideoTraits, HOOK_LABEL } from './types.js';

/**
 * Автопилот контент-завода (CF-05): один запуск → четыре готовых ролика с описаниями.
 *
 *   исследование (Tavily + Trendsee) → анализ → выбор тем → сценарии → озвучка → рендер → контроль качества → готовые MP4
 *
 * Одно подтверждение общего бюджета, дальше промежуточных подтверждений нет. Ручной режим не затронут (те же очереди,
 * рендер-воркер и доставка, но проекты автопилота помечены). Все платные запросы идут под потолком согласованной суммы
 * (BudgetMeter) и под лимитами BudgetGuard (5 / 20 / 300 ₽). Публикацию автопилот НЕ включает: до отдельного
 * разрешения владельца она выключена флагами; ролик с критическим дефектом исключается из публикации.
 *
 * Устойчивость:
 *  - состояние цикла хранится на Volume, этапы идемпотентны;
 *  - этап с платным запросом «в полёте» после перезапуска автоматически не повторяется (владелец жмёт «Продолжить»);
 *  - частичные ошибки (сценарий, рендер) не останавливают остальные ролики;
 *  - исчерпание дневного лимита переносит цикл на завтра, исчерпание согласованной суммы — завершает цикл готовым.
 */

export interface AutopilotDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  ledger: Ledger;
  kb: KnowledgeBase;
  ownerChatId: number;
  /** CF-06.5: утверждена ли политика автопубликации (нужна для полностью автоматического режима). */
  publicationPolicyApproved?: () => boolean;
  /** CF-06.5: автодопуск к публикации по политике владельца (только в режиме auto_publish). */
  autoPublish?: (projectId: string) => Promise<{ scheduled: string[]; reasons: string[] }>;
  search?: (o: TavilySearchOptions) => Promise<TavilyResult[]>;
  generate?: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
  speechkit?: VoicingDeps['speechkit'];
  trendsee?: TrendseeClient;
  /** CF-07: очередь внешних сценариев (основной источник производства). */
  queue?: ScriptQueue;
  /** Поставлена задача рендера — разбудить воркер. */
  onRenderQueued?: () => void;
  /** Поставить видео в очередь доставки владельцу. */
  deliver?: (projectId: string) => Promise<unknown>;
  log?: (l: string) => void;
  now?: () => Date;
}

type Reply = { text: string; keyboard?: InlineKeyboard; details?: string };
const ap = (s: BotState) => (s.autopilot ??= { seq: 0, runs: {} });
const ed = (s: BotState): EditorialState => (s.editorial ??= emptyEditorial());
const round2 = (v: number) => Math.round(v * 100) / 100;
const ACTIVE: AutopilotRun['status'][] = ['running', 'interrupted', 'waiting_budget'];

export const ANNOTATE_INSTRUCTIONS = `Ты — выпускающий редактор коротких сатирических мультфильмов про офисного кота Геннадия для сотрудников компаний.
Тебе переданы: проблемы сотрудников из исследования (с источниками и доказательствами), статистика популярных роликов (если есть) и первоначальная стратегия.
Для КАЖДОЙ проблемы верни: category (practical — практический совет; ai_mistakes — ошибки сотрудников при работе с ИИ; office — офисная ситуация;
newsbreak — актуальный инфоповод; career — карьерная рекомендация), hook (предполагаемый хук, до 110 символов), hookType, format (формат подачи, до 80 символов),
arguments (до 3 коротких аргументов выбора ТОЛЬКО на переданных фактах и evidence), potential (0–100: актуальность × острота × польза для сотрудника × связь с обучением применению ИИ),
productLink (как тема связана с навыками работы с ИИ, без названия продукта, цены и обещаний), hypotheses (твои предположения — каждое помечено как гипотеза и опирается на ключи фактов из factKeys; без выдуманных чисел),
trendSignals (какие переданные факты о популярных роликах подтверждают актуальность темы; пусто, если фактов нет).
ПРАВИЛА: не придумывай статистику конкурентов, просмотры, проценты и числа, которых нет во входных данных; не копируй чужие сценарии и тексты;
факты и гипотезы не смешивай; ориентация — наёмные сотрудники, не предприниматели.`;

const AnnotateJson = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['problemId', 'category', 'hook', 'hookType', 'format', 'arguments', 'potential', 'productLink', 'hypotheses', 'trendSignals'],
        properties: {
          problemId: { type: 'string' },
          category: { type: 'string', enum: ['practical', 'ai_mistakes', 'office', 'newsbreak', 'career'] },
          hook: { type: 'string' },
          hookType: { type: 'string', enum: ['question', 'number', 'contrast', 'address', 'negation', 'story', 'claim', 'other'] },
          format: { type: 'string' },
          arguments: { type: 'array', items: { type: 'string' } },
          potential: { type: 'number' },
          productLink: { type: 'string' },
          hypotheses: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'basis'], properties: { text: { type: 'string' }, basis: { type: 'array', items: { type: 'string' } } } } },
          trendSignals: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

interface Annotation {
  problemId: string;
  category: Category;
  hook: string;
  hookType: KbTopic['hookType'];
  format: string;
  arguments: string[];
  potential: number;
  productLink: string;
  hypotheses: { text: string; basis: string[] }[];
  trendSignals: string[];
}

/** Этапы, сбой которых не должен останавливать производство, и этап, на который переходим. */
const OPTIONAL_STAGES: Partial<Record<RunStage, RunStage>> = { research: 'analyze', analyze: 'reserve' };

/** Лимиты операции «анализ тем»: один и тот же набор параметров в запросе и в прогнозе (CF-05.2). */
export const ANNOTATE_MAX_OUT = 3000;
export const ANNOTATE_MAX_PROBLEMS = 8;

/** Результат подготовки предложения цикла (Telegram и Mini App). */
export type Offer =
  | { kind: 'active'; run: AutopilotRun; status: string }
  | { kind: 'empty'; message: string }
  | { kind: 'unknown'; unknown: string[] }
  | { kind: 'blocked'; forecast: Forecast; block: string; detail: string }
  | { kind: 'ok'; run: AutopilotRun; forecast: Forecast; detail: string; spentToday: number };

export interface Forecast {
  budget: RunBudget;
  /** Статьи, цена которых неизвестна: запуск блокируется (неизвестное ≠ 0). */
  unknown: string[];
  trendseeNote?: string;
  lines: { label: string; rub: number }[];
}

export class AutopilotController {
  private readonly log: (l: string) => void;
  private readonly now: () => Date;
  private running?: Promise<void>;

  constructor(private readonly d: AutopilotDeps) {
    this.log = d.log ?? (() => {});
    this.now = d.now ?? (() => new Date());
  }

  private get env() {
    return this.d.env;
  }
  private snap() {
    return this.d.store.snapshot();
  }
  private guard() {
    return new BudgetGuard(limitsFromEnv(this.env), this.d.ledger, this.now);
  }
  private send(text: string, keyboard?: InlineKeyboard) {
    return this.d.messenger.send(this.d.ownerChatId, text.slice(0, 1500), keyboard?.length ? { inline_keyboard: keyboard } : undefined);
  }

  // ------------------------------------------------------------ прогноз и предложение

  /** Каталог материалов AI Career на Volume (по умолчанию $CF_DATA_DIR/knowledge/ai-career). */
  private knowledgeDir(): string {
    return this.env.AI_CAREER_DIR ?? path.join(this.env.CF_DATA_DIR, 'knowledge', 'ai-career');
  }

  private knowledge() {
    return loadKnowledge(this.knowledgeDir());
  }

  /** Сколько пачек пополнения и тем нужно, чтобы вернуть резерв к целевому размеру. */
  private refillPlan(kb: KbFile, count: number): { topics: number; requests: number } {
    // резерв ещё не создан — он будет создан бесплатно до платных операций (50 тем), пополнение не закладывается
    const have = reserveTopics(kb).length ? unusedCount(kb) : SEED_TOPICS.length;
    const after = have - count;
    if (after >= this.env.RESERVE_MIN_UNUSED) return { topics: 0, requests: 0 };
    const topics = Math.max(this.env.RESERVE_REFILL_TARGET - Math.max(0, after), this.env.RESERVE_MIN_UNUSED);
    return { topics, requests: Math.ceil(topics / this.env.RESERVE_REFILL_BATCH) };
  }

  /**
   * Стоимость полного цикла по статьям. Tavily используется периодически (кеш новостей), поэтому исследование входит
   * в цикл только когда новости пора обновить; пополнение резерва — только когда неиспользованных тем остаётся мало;
   * сценарии считаются пачками. Trendsee — дополнительный модуль, по умолчанию выключен и в цену не входит.
   * Неизвестная цена → статья в unknown, запуск блокируется (неизвестное ≠ 0).
   */
  /** CF-07: режим очереди — внешние сценарии, без редакции. */
  get queueMode(): boolean {
    return this.env.CONTENT_SOURCE === 'queue' && !!this.d.queue;
  }

  /** Стоимость цикла из очереди: адаптация только обычных текстов (OpenAI), озвучка, обязательный QC и резерв на доработку. */
  private forecastQueue(count: number, ids?: string[]): Forecast {
    const env = this.env;
    const unknown: string[] = [];
    const must = (label: string, v: number): number => {
      if (!Number.isFinite(v)) {
        unknown.push(label);
        return 0;
      }
      return v;
    };
    const picks = this.d.queue!.pick(count, ids);
    const n = Math.max(picks.length, 1);
    const texts = picks.filter((i) => i.format === 'text' && !i.plan).length;
    const adaptOne = texts ? must('адаптация текста (тариф OpenAI)', estimateOpenAiRub(env, ADAPT_INSTRUCTIONS + 'x'.repeat(3500), 3000, modelFor(env, 'scripts'))) : 0;
    const adapt = adaptOne * texts;
    const ref = loadEpisode('ai-more-work');
    const voiceRef = this.d.speechkit ? must('озвучка (тариф SpeechKit)', expertForecastRub(env, ref)) : (unknown.push('озвучка не настроена (SpeechKit)'), 0);
    // озвучка считается по реальному тексту каждого сценария (плюс призыв ≈ 110 знаков и запас 15 %), но не меньше эталона
    const perItem = picks.map((i) => {
      const chars = i.plan ? i.plan.segments.reduce((a, x) => a + x.text.length + 1, 0) + i.plan.cta.primary.say.length : (i.sourceText ?? '').length + 110;
      return Math.max(voiceRef, must('озвучка (тариф SpeechKit)', estimateSpeechkitRequestRub(env, 'x'.repeat(chars))) * 1.15);
    });
    const voiceOne = perItem.length ? Math.max(...perItem) : voiceRef;
    const qcOne = qcForecastReserve(env);
    for (const u of qcOne.unknown) unknown.push(`ИИ-проверка: ${u}`);
    const voice = perItem.length ? perItem.reduce((a, b) => a + b, 0) : voiceRef;
    const qc = qcOne.rub * n;
    const rework = env.AUTOPILOT_AUTO_REWORK ? voiceOne + qcOne.rub * (MAX_REWORK_ATTEMPTS + MAX_TECH_RETRIES) : 0;
    const meterRub = Math.ceil(adapt * 100 - 1e-9) / 100;
    const total = meterRub + round2(voice) + round2(qc) + round2(rework);
    return {
      budget: { totalRub: round2(total), expectedRub: round2(total - round2(rework)), researchRub: 0, trendseeRub: 0, annotateRub: 0, refillRub: 0, scriptsRub: round2(adapt), voiceRub: round2(voice), qcRub: round2(qc), reworkReserveRub: round2(rework), meterRub: round2(meterRub) },
      unknown,
      trendseeNote: 'режим очереди: поиск тем, Tavily, Trendsee, исследования и генерация сценариев выключены',
      lines: [
        ...(texts ? [{ label: `Техническая адаптация текстов ×${texts} (OpenAI)`, rub: adapt }] : []),
        { label: `Озвучка ×${n} (SpeechKit)`, rub: voice },
        { label: 'ИИ-проверка качества', rub: qc },
        { label: 'Резерв на одну автодоработку', rub: rework },
      ],
    };
  }

  forecast(count = this.videosPerRun(), ids?: string[]): Forecast {
    if (this.queueMode) return this.forecastQueue(count, ids);
    const env = this.env;
    const kb = this.d.kb.read();
    const unknown: string[] = [];
    const must = (label: string, v: number): number => {
      if (!Number.isFinite(v)) {
        unknown.push(label);
        return 0;
      }
      return v;
    };
    const notes: string[] = [];
    const due = newsDue(kb, this.now(), env);
    const nq = newsQueries(env).length;
    const research = due.due ? must('новости: поиск и анализ (тарифы Tavily/OpenAI)', researchCostEstimate(env, nq).totalRub) : 0;
    notes.push(`новости: ${due.reason}`);
    const tr = env.TRENDSEE_ENABLED ? (this.d.trendsee?.forecastRub() ?? { rub: 0, mode: 'none' as const, note: 'Trendsee не подключён' }) : { rub: 0, mode: 'none' as const, note: 'модуль Trendsee выключен (TRENDSEE_ENABLED=false)' };
    const annotate = due.due ? must('анализ новостных тем (тариф OpenAI)', estimateOpenAiRub(env, ANNOTATE_INSTRUCTIONS + 'x'.repeat(ANNOTATE_MAX_PROBLEMS * 700 + 1500), ANNOTATE_MAX_OUT, modelFor(env, 'research'))) : 0;
    const rp = this.refillPlan(kb, count);
    const refill = rp.requests ? must('пополнение резерва тем (тариф OpenAI)', rp.requests * refillCostEstimate(env, Math.ceil(rp.topics / rp.requests))) : 0;
    if (rp.requests) notes.push(`резерв: неиспользованных ${unusedCount(kb)}, после цикла останется меньше ${env.RESERVE_MIN_UNUSED} — пополнение на ${rp.topics} тем`);
    const batchEnv = { ...expertEnv(env), LIBRARY_BATCH: env.AUTOPILOT_SCRIPT_BATCH } as Env;
    const scripts = must('сценарии (тариф OpenAI)', libraryCostEstimate(batchEnv, count).totalRub);
    const ref = loadEpisode('ai-more-work');
    const voiceOne = this.d.speechkit ? must('озвучка (тариф SpeechKit)', expertForecastRub(env, ref)) : (unknown.push('озвучка не настроена (SpeechKit)'), 0);
    const qcOne = qcForecastReserve(env);
    for (const u of qcOne.unknown) unknown.push(`ИИ-проверка: ${u}`);
    const voice = voiceOne * count;
    const qc = qcOne.rub * count;
    const rework = env.AUTOPILOT_AUTO_REWORK ? voiceOne + qcOne.rub * (MAX_REWORK_ATTEMPTS + MAX_TECH_RETRIES) : 0;
    // Один обрыв пачки может потребовать повторного создания каждого её сценария.
    const splitReserve = Math.min(count, env.AUTOPILOT_SCRIPT_BATCH) > 1
      ? must('резерв деления пачки', batchCostEstimate(batchEnv, 1) * Math.min(count, env.AUTOPILOT_SCRIPT_BATCH))
      : 0;
    const meterRub = Math.ceil((research + tr.rub + annotate + refill + scripts + splitReserve) * 100 - 1e-9) / 100;
    const total = meterRub + round2(voice) + round2(qc) + round2(rework);
    return {
      budget: { totalRub: round2(total), expectedRub: round2(total - round2(rework)), researchRub: round2(research), trendseeRub: round2(tr.rub), annotateRub: round2(annotate), refillRub: round2(refill), scriptsRub: round2(scripts), voiceRub: round2(voice), qcRub: round2(qc), reworkReserveRub: round2(rework), meterRub: round2(meterRub) },
      unknown,
      trendseeNote: [tr.note, ...notes].filter(Boolean).join('; '),
      lines: [
        { label: 'Новости (Tavily + OpenAI, по кадансу, с кешем)', rub: research },
        { label: 'Анализ новостных тем (OpenAI)', rub: annotate },
        { label: 'Пополнение резерва тем (OpenAI)', rub: refill },
        { label: `Сценарии ×${count} пачками по ${env.AUTOPILOT_SCRIPT_BATCH} (OpenAI)`, rub: scripts },
        ...(splitReserve ? [{ label: 'Резерв на деление оборванной пачки', rub: splitReserve }] : []),
        { label: `Озвучка ×${count} (SpeechKit)`, rub: voice },
        ...(tr.rub ? [{ label: 'Trendsee (дополнительный модуль)', rub: tr.rub }] : []),
        { label: 'ИИ-проверка качества', rub: qc },
        { label: 'Резерв на одну автодоработку', rub: rework },
      ],
    };
  }

  private spentToday() {
    return this.d.ledger.summary(this.now());
  }

  screen(): Reply {
    const st = this.snap();
    const run = this.currentRun(st);
    const f = this.forecast();
    const sp = this.spentToday();
    const head = run ? `🤖 Автопилот: цикл ${run.id} — ${this.statusLine(run, st)}` : '🤖 Автопилот: цикл не запущен.';
    const text = [head, `Сегодня потрачено ${rubs(sp.today)} из ${this.env.BUDGET_DAILY_RUB} ₽ · месяц ${rubs(sp.month)} из ${this.env.BUDGET_MONTHLY_RUB} ₽.`].join('\n');
    const kb: InlineKeyboard = [
      [{ text: Number.isFinite(f.budget.totalRub) && !f.unknown.length ? `▶️ Запустить цикл ≈ ${rubs(f.budget.totalRub)}` : '▶️ Запустить цикл', callback_data: 'ap|run' }, { text: '📊 Состояние', callback_data: 'ap|status' }],
      [{ text: '🎞 Готовые ролики', callback_data: 'ap|ready' }, { text: '🧭 Стратегия', callback_data: 'ap|strategy' }],
      [{ text: '📚 Резерв тем', callback_data: 'ap|reserve' }, { text: '📈 Аналитика', callback_data: 'ap|stats' }],
      [{ text: '💰 Расходы', callback_data: 'ap|costs' }],
    ];
    if (run && ACTIVE.includes(run.status)) kb.push([{ text: '⏹ Остановить', callback_data: `ap|stop|${run.id}|${run.token}` }]);
    return { text, keyboard: kb, details: this.helpText() };
  }

  private helpText(): string {
    return [
      '<b>🤖 Автопилот</b>',
      'Один запуск → четыре разных готовых ролика с описаниями: исследование → анализ → выбор тем → сценарии → озвучка (Василий) → рендер (Геннадий 3.1, образ по настройке) → контроль качества.',
      'Подтверждается один раз — общий бюджет цикла. Дальше промежуточных подтверждений нет.',
      'Доставка и утверждение доступны после обязательного контроля качества. Автодоработка ограничена бюджетом.',
      'Публикация выключена до вашего отдельного разрешения. Ручной режим работает как раньше.',
    ].join('\n');
  }

  currentRun(st: BotState): AutopilotRun | undefined {
    const runs = Object.values(st.autopilot?.runs ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return runs.find((r) => ACTIVE.includes(r.status) || r.status === 'proposed') ?? runs[0];
  }

  statusLine(r: AutopilotRun, st: BotState): string {
    const ready = Object.values(r.items).filter((i) => i.state === 'ready' && !videoReviewBlock(st.projects[i.projectId]?.video)).length;
    const label: Record<AutopilotRun['status'], string> = { proposed: 'ждёт подтверждения', running: `этап «${STAGE_LABEL_RU[r.stage]}»`, interrupted: 'прерван перезапуском — нужно «Продолжить»', waiting_budget: `ожидает бюджет${r.waitReason ? `: ${r.waitReason}` : ''}`, stopped: 'остановлен', done: 'завершён', failed: 'не удался', declined: 'отменён' };
    return `${label[r.status]}${Object.keys(r.items).length ? ` · готово ${ready} из ${Object.keys(r.items).length}` : ''}${r.status === 'running' || r.status === 'done' ? ` · ${rubs(this.runSpent(st, r))}` : ''}`;
  }

  /** Расходы цикла: поиск и ИИ-запросы (потолок задания) + озвучка и проверка (задачи рендера). */
  runSpent(st: BotState, r: AutopilotRun): number {
    const meter = r.proposalId ? (st.editorial?.proposals[r.proposalId]?.budget?.spentRub ?? 0) : 0;
    const jobs = Object.values(st.jobs).filter((j) => j.kind === 'render' && j.params?.autopilotRun === r.id).reduce((a, j) => a + (j.spentRub ?? 0), 0);
    return round2(meter + jobs);
  }

  /** Роликов в цикле: настройка Mini App (если задана) или AUTOPILOT_VIDEOS. */
  videosPerRun(): number {
    const a = this.autonomy();
    if (a.enabled && a.approval) return a.approval.videos;
    return this.snap().autopilot?.settings?.videos ?? this.env.AUTOPILOT_VIDEOS;
  }

  scheduleTime(): string {
    const set = this.snap().autopilot?.settings?.scheduleTime ?? this.env.AUTOPILOT_SCHEDULE_TIME;
    return set || (this.autonomy().enabled ? '09:00' : '');
  }

  // ------------------------------------------------------------ CF-06.4: автономность

  autonomy(): AutonomyState {
    return this.snap().autopilot?.autonomy ?? emptyAutonomy();
  }

  /** Редакционные расписания и автопилот не должны дублировать друг друга: при включённой автономности владеет автопилот. */
  autonomyEnabled(): boolean {
    const a = this.autonomy();
    return a.enabled && a.mode !== 'manual';
  }

  /** Включение режима владельцем: один раз, с явным согласием. Лимиты окружения не меняются и не обходятся. */
  async activateAutonomy(by: number, input: { mode: unknown; videos: unknown; maxRunRub: unknown; ack: unknown }): Promise<{ ok: true } | { error: string }> {
    const v = validateActivation(input, { perOperationRub: this.env.BUDGET_PER_OPERATION_RUB, dailyRub: this.env.BUDGET_DAILY_RUB, monthlyRub: this.env.BUDGET_MONTHLY_RUB });
    if ('error' in v) return v;
    if (v.mode === 'auto_publish' && !this.d.publicationPolicyApproved?.()) return { error: 'Полностью автоматический режим требует отдельно утверждённой политики автопубликации' };
    await this.d.store.tx((s) => {
      const a = ap(s);
      const prev = a.autonomy ?? emptyAutonomy();
      a.autonomy = v.mode === 'manual'
        ? { ...prev, mode: 'manual', enabled: false }
        : { ...prev, mode: v.mode, enabled: true, stoppedAt: undefined, approval: { at: this.now().toISOString(), by, policyVersion: AUTONOMY_POLICY_VERSION, videos: v.videos, maxRunRub: v.maxRunRub } };
    });
    return { ok: true };
  }

  /** Аварийная остановка: выключает автономность и останавливает идущий цикл (готовое сохраняется). */
  async emergencyStop(): Promise<{ stoppedRuns: number }> {
    await this.d.store.tx((s) => {
      const a = ap(s);
      a.autonomy = { ...(a.autonomy ?? emptyAutonomy()), enabled: false, stoppedAt: this.now().toISOString() };
      // публикации тоже останавливаются: политика автопубликации отзывается (повторное утверждение — только владельцем),
      // очередь ставится на паузу (уже запланированное не уходит на площадки)
      if (s.autoPublishPolicy) s.autoPublishPolicy.approved = false;
      s.publishPaused = { reason: 'аварийная остановка владельцем', at: this.now().toISOString() };
    });
    let n = 0;
    for (const r of Object.values(this.snap().autopilot?.runs ?? {})) {
      if (ACTIVE.includes(r.status) || r.status === 'proposed') {
        const res = await this.stopRun(r.id, r.token);
        if ('ok' in res) n++;
      }
    }
    return { stoppedRuns: n };
  }

  /**
   * Предложение цикла: резерв (бесплатно) → прогноз → проверка лимитов → запись предложения. Общая часть для кнопки Telegram и
   * Mini App; платных операций здесь нет.
   */
  async createOffer(count: number = this.videosPerRun(), ids?: string[]): Promise<Offer> {
    const st0 = this.snap();
    const active = Object.values(st0.autopilot?.runs ?? {}).find((r) => ACTIVE.includes(r.status));
    if (active) return { kind: 'active', run: structuredClone(active), status: this.statusLine(active, st0) };
    let picked: string[] | undefined;
    if (this.queueMode) {
      const picks = this.d.queue!.pick(count, ids);
      if (!picks.length) return { kind: 'empty', message: 'Очередь сценариев пуста: загрузите JSON-пакет в бот или Mini App.' };
      picked = picks.map((i) => i.id);
      count = picks.length;
    } else {
      // бесплатный резерв из 50 тем создаётся до любых платных операций: прогноз не закладывает его пополнение
      await this.d.kb.update((kb) => void seedReserve(kb, this.now().toISOString(), (k) => this.d.kb.nextId(k, 'kt')));
    }
    const f = this.forecast(count, picked);
    const sp = this.spentToday();
    if (f.unknown.length) return { kind: 'unknown', unknown: f.unknown };
    const block = this.guard().precheckTotal(f.budget.totalRub, true);
    const detail = [
      '<b>🤖 Цикл автопилота: стоимость</b>',
      ...f.lines.map((l) => `${esc(l.label)}: ${rubs(l.rub)}`),
      `<b>Ожидаемая стоимость: ${rubs(f.budget.expectedRub ?? f.budget.totalRub)}</b> (операции, которые будут выполнены; по максимуму токенов — реально обычно меньше)`,
      `Резерв на исправления: ${rubs(f.budget.reworkReserveRub)} — не расход, тратится только при дефекте`,
      `<b>Максимум к согласованию: ${rubs(f.budget.totalRub)}</b> — потолок, выше которого платных запросов нет`,
      '',
      f.trendseeNote ? `Trendsee: ${esc(f.trendseeNote)}` : '',
      `Лимиты: ${this.env.BUDGET_PER_OPERATION_RUB} ₽ / запрос, ${this.env.BUDGET_DAILY_RUB} ₽ / день (сегодня потрачено ${rubs(sp.today)}), ${this.env.BUDGET_MONTHLY_RUB} ₽ / месяц (потрачено ${rubs(sp.month)}).`,
      'Подтверждается один раз — общая сумма. Сверх неё платные запросы не выполняются; остаток возвращается неизрасходованным.',
      block ? `Причина блокировки: ${esc(block)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    if (block) return { kind: 'blocked', forecast: f, block, detail };
    const run = await this.d.store.tx((s) => {
      const a = ap(s);
      // непринятое предложение заменяется новым
      for (const r of Object.values(a.runs)) if (r.status === 'proposed') r.status = 'declined';
      a.seq += 1;
      const id = `ap${a.seq}`;
      const x = ed(s);
      x.seq += 1;
      const prop = { id: `bp${x.seq}`, kind: 'autopilot' as const, estimateRub: f.budget.totalRub, params: { runId: id }, token: Math.random().toString(36).slice(2, 10), status: 'proposed' as const, createdAt: this.now().toISOString() };
      x.proposals[prop.id] = prop;
      const r: AutopilotRun = { id, token: Math.random().toString(36).slice(2, 10), status: 'proposed', stage: picked ? 'intake' : 'research', ...(picked ? { source: 'queue' as const, queueIds: picked } : {}), createdAt: this.now().toISOString(), proposalId: prop.id, budget: f.budget, count, strategyVersion: this.d.kb.read().strategy.version, limitations: [], selected: [], scriptIds: [], items: {}, done: {}, log: [] };
      a.runs[id] = r;
      return structuredClone(r);
    });
    return { kind: 'ok', run, forecast: f, detail, spentToday: sp.today };
  }

  /** Предложение цикла в Telegram: стоимость до запуска, одно подтверждение общего бюджета. */
  async propose(): Promise<void> {
    const o = await this.createOffer();
    if (o.kind === 'active') {
      await this.send(`🤖 Цикл ${o.run.id} уже идёт: ${o.status}.`, [[{ text: '📊 Состояние', callback_data: 'ap|status' }]]);
      return;
    }
    if (o.kind === 'empty') {
      await this.send(`📭 ${esc(o.message)}`);
      return;
    }
    if (o.kind === 'unknown') {
      await this.send('⛔ Не выполнены условия запуска цикла. Проверьте настройки и тарифы.', [[await this.d.store.detailsButton(`Не заданы: ${o.unknown.map(esc).join('; ')}.\nЗадайте тарифы (OPENAI_PRICES, TAVILY_PRICE_USD_PER_CREDIT, USD_RUB_RATE) и озвучку.`)]]);
      return;
    }
    if (o.kind === 'blocked') {
      await this.send(`⛔ Цикл ≈ ${rubs(o.forecast.budget.totalRub)}: сейчас нельзя — ${esc(o.block)}.`, [[await this.d.store.detailsButton(o.detail)]]);
      return;
    }
    const { run, forecast: f } = o;
    await this.send(`🤖 Цикл на ${run.count} ролика ≈ ${rubs(f.budget.expectedRub ?? f.budget.totalRub)} — одно подтверждение.\nМаксимум к согласованию ${rubs(f.budget.totalRub)} (в нём резерв на исправления ${rubs(f.budget.reworkReserveRub)}).\nСегодня потрачено ${rubs(o.spentToday)} из ${this.env.BUDGET_DAILY_RUB} ₽.`, [
      [{ text: `▶️ Запустить за ≈ ${rubs(f.budget.totalRub)}`, callback_data: `ap|go|${run.id}|${run.token}` }, { text: 'Отмена', callback_data: `ap|no|${run.id}|${run.token}` }],
      [await this.d.store.detailsButton(o.detail)],
    ]);
  }

  /** Подтверждение (go) или отмена (no) предложения: общий путь для Telegram и Mini App. Повторное нажатие безвредно. */
  async decide(id: string, token: string, op: 'go' | 'no'): Promise<{ ok: true } | { error: string }> {
    const res = await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (!r || r.token !== token || r.status !== 'proposed') return { error: 'Уже обработано' };
      if (op === 'go') {
        const qc = qcForecastReserve(this.env);
        const blocked = qcProductionBlock(this.env) ?? this.guard().precheckTotal(r.budget.totalRub, true);
        if (blocked) return { error: blocked };
        if (qc.rub * r.count > r.budget.qcRub + 1e-9) return { error: 'Бюджет QC изменился. Запросите новый прогноз.' };
      }
      r.token = Math.random().toString(36).slice(2, 10);
      const prop = ed(s).proposals[r.proposalId!];
      if (op === 'no') {
        r.status = 'declined';
        if (prop) prop.status = 'declined';
        return { ok: true as const };
      }
      // защита от второго цикла при повторном нажатии из другого сообщения
      if (Object.values(ap(s).runs).some((x) => x.id !== r.id && ACTIVE.includes(x.status))) return { error: 'Другой цикл уже идёт' };
      r.status = 'running';
      r.startedAt = this.now().toISOString();
      if (prop) {
        prop.status = 'approved';
        prop.budget = newJobBudget(round2(r.budget.totalRub - r.budget.voiceRub - r.budget.qcRub - r.budget.reworkReserveRub));
      }
      return { ok: true as const };
    });
    if ('error' in res) return res;
    if (op === 'go') {
      await this.live(id, true);
      void this.tick();
    }
    return res;
  }

  // ------------------------------------------------------------ кнопки

  async onCallback(q: TgCallbackQuery, args: string[]): Promise<void> {
    const [op = '', id = '', token = ''] = args;
    const answer = (t?: string) => this.d.messenger.answerCallback(q.id, t);
    const chat = q.message!.chat.id;
    switch (op) {
      case 'run':
        await answer();
        return this.propose();
      case 'go':
      case 'no': {
        const res = await this.decide(id, token, op);
        if ('error' in res) return void (await answer(res.error));
        await answer(op === 'go' ? 'Запущено' : 'Отменено');
        await this.d.messenger.clearButtons(chat, q.message!.message_id);
        return;
      }
      case 'stop':
        return this.stop(q, id, token);
      case 'resume':
        return this.resume(q, id, token);
      case 'status':
        await answer();
        return this.showStatus();
      case 'ready':
        await answer();
        return this.showReady();
      case 'strategy':
        await answer();
        return this.showStrategy();
      case 'reserve':
        await answer();
        return this.showReserve();
      case 'stats':
        await answer();
        return this.showStats();
      case 'costs':
        await answer();
        return this.showCosts();
      default:
        await answer('Неизвестная кнопка');
    }
  }

  /** Остановка цикла (Telegram и Mini App): готовое сохраняется, очередь рендера отменяется. Повторное нажатие безвредно. */
  async stopRun(id: string, token: string): Promise<{ ok: true; cancelled: number } | { error: string }> {
    const res = await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (!r || r.token !== token || !ACTIVE.includes(r.status)) return undefined;
      r.status = 'stopped';
      r.finishedAt = this.now().toISOString();
      r.token = Math.random().toString(36).slice(2, 10);
      let cancelled = 0;
      for (const j of Object.values(s.jobs)) if (j.params?.autopilotRun === id && j.status === 'queued') {
          j.status = 'cancelled';
          cancelled++;
        }
      return { cancelled };
    });
    if (!res) return { error: 'Уже остановлен или кнопка устарела' };
    await this.releasePlanned(id).catch(() => {});
    const st = this.snap();
    await this.send(`⏹ Цикл ${id} остановлен. Уже потрачено ${rubs(this.runSpent(st, st.autopilot!.runs[id]!))}; готовое сохранено.${res.cancelled ? ` Отменено рендеров: ${res.cancelled}.` : ''}`);
    return { ok: true, cancelled: res.cancelled };
  }

  private async stop(q: TgCallbackQuery, id: string, token: string): Promise<void> {
    const res = await this.stopRun(id, token);
    if ('error' in res) return void (await this.d.messenger.answerCallback(q.id, res.error));
    await this.d.messenger.answerCallback(q.id, 'Остановлено');
    await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
  }

  private async resume(q: TgCallbackQuery, id: string, token: string): Promise<void> {
    const blockAfter: string[] = [];
    const res = await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (!r || r.token !== token || (r.status !== 'interrupted' && r.status !== 'waiting_budget')) return undefined;
      // прерванный платный этап повторно не выполняется (повтор мог бы заплатить дважды): отмечается пропущенным
      if (r.inFlight && r.stage === r.inFlight && (r.inFlight === 'research' || r.inFlight === 'analyze' || r.inFlight === 'reserve')) {
        r.done[r.inFlight] = true;
        r.stage = r.inFlight === 'research' ? 'analyze' : r.inFlight === 'analyze' ? 'reserve' : 'select';
        r.limitations.push(`этап «${STAGE_LABEL_RU[r.inFlight]}» прерван перезапуском и пропущен (повтор запроса мог бы оплатиться дважды); использованы ранее сохранённые данные`);
      }
      const request = r.scriptRequest;
      if (r.inFlight === 'intake' && request) {
        // адаптация текста была в полёте: повтор мог бы оплатиться дважды — сценарий блокируется до решения владельца
        blockAfter.push(...request.problemIds);
        r.limitations.push('прерванный запрос технической адаптации не повторён (повтор мог бы оплатиться дважды); сценарий заблокирован, его можно вернуть в очередь вручную');
      }
      if (r.inFlight === 'scripts' && request && this.scriptCharge(request.ledgerId)) {
        r.failedProblems = [...new Set([...(r.failedProblems ?? []), ...request.problemIds])];
        r.limitations.push('прерванный оплаченный или неопределённый запрос не повторён; сохранённые сценарии доступны');
      }
      delete r.scriptRequest;
      delete r.inFlight;
      delete r.notBefore;
      delete r.waitReason;
      r.status = 'running';
      r.token = Math.random().toString(36).slice(2, 10);
      return true;
    });
    if (!res) return void (await this.d.messenger.answerCallback(q.id, 'Кнопка устарела'));
    for (const qid of blockAfter) await this.d.queue?.block(qid, [{ code: 'adaptation', message: 'запрос адаптации прерван перезапуском; повтор не выполнялся, чтобы не оплатить дважды', hint: 'Нажмите «Вернуть в очередь», если хотите повторить адаптацию' }]);
    await this.d.messenger.answerCallback(q.id, 'Продолжаю');
    await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
    void this.tick();
  }

  // ------------------------------------------------------------ перезапуск

  /** После перезапуска: цикл с платным запросом «в полёте» ждёт кнопки; остальные продолжаются сами. */
  async recover(): Promise<{ interrupted: string[]; resumed: string[] }> {
    const out = await this.d.store.tx((s) => {
      const interrupted: string[] = [];
      const resumed: string[] = [];
      for (const r of Object.values(ap(s).runs)) {
        if (r.status !== 'running') continue;
        if (r.inFlight) {
          const budget = s.editorial?.proposals[r.proposalId!]?.budget;
          if (budget && budget.reservedRub > 0) {
            const charge = r.scriptRequest && this.scriptCharge(r.scriptRequest.ledgerId);
            if (charge?.actualRub !== undefined) budget.spentRub += charge.actualRub;
            else budget.uncertainRub += budget.reservedRub;
            budget.reservedRub = 0;
          }
          r.status = 'interrupted';
          r.token = Math.random().toString(36).slice(2, 10);
          r.log.push(`${this.now().toISOString()}: перезапуск во время этапа «${STAGE_LABEL_RU[r.inFlight]}»`);
          interrupted.push(r.id);
        } else resumed.push(r.id);
      }
      return { interrupted, resumed };
    });
    const state = this.snap();
    const runs = [...out.resumed, ...out.interrupted].map((id) => state.autopilot!.runs[id]!);
    if (runs.some((r) => r.scriptIds.length)) {
      await this.d.kb.update((kb) => {
        for (const r of runs) {
          for (const scriptId of r.scriptIds) {
            const script = state.editorial?.scripts[scriptId];
            const selected = r.selected.find((item) => item.problemId === script?.problemId);
            if (!selected?.angle) continue;
            const angle = kb.topics[selected.topicId]?.angles?.find((a) => a.id === selected.angle);
            if (angle?.status === 'planned') markUsed(kb, selected.topicId, selected.angle, scriptId, r.id, this.now().toISOString());
          }
        }
      });
    }
    for (const id of out.interrupted) {
      const r = this.snap().autopilot!.runs[id]!;
      await this.send(`⚠️ Сервер перезапускался во время этапа «${STAGE_LABEL_RU[r.inFlight!]}» цикла ${id}. Повторной оплаты не было.`, [[{ text: '▶️ Продолжить', callback_data: `ap|resume|${id}|${r.token}` }, { text: '⏹ Остановить', callback_data: `ap|stop|${id}|${r.token}` }]]).catch(() => {});
    }
    if (out.resumed.length) void this.tick();
    return out;
  }

  // ------------------------------------------------------------ конвейер

  /** Контроль зависания: цикл без изменений дольше AUTOPILOT_STALL_MIN. Ожидание рендера (jobs в работе) зависанием не считается. */
  private stalled(r: AutopilotRun): string | undefined {
    const last = Date.parse(r.heartbeatAt ?? r.startedAt ?? r.createdAt);
    if (!Number.isFinite(last)) return undefined;
    const minutes = (this.now().getTime() - last) / 60_000;
    if (minutes < this.env.AUTOPILOT_STALL_MIN) return undefined;
    const busy = Object.values(this.snap().jobs).some((j) => j.params?.autopilotRun === r.id && (j.status === 'running' || j.status === 'queued') && Date.parse(j.startedAt ?? j.createdAt) > this.now().getTime() - this.env.AUTOPILOT_STALL_MIN * 60_000);
    return busy ? undefined : `нет прогресса ${Math.floor(minutes)} мин`;
  }

  /** Один проход по активным циклам (одновременно — один). Вызывается таймером и после действий. */
  async tick(): Promise<void> {
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async loop(): Promise<void> {
    for (const r0 of Object.values(this.snap().autopilot?.runs ?? {})) {
      let r = r0;
      if (r.status === 'waiting_budget' && r.notBefore && r.notBefore <= this.now().toISOString()) {
        await this.d.store.tx((s) => {
          const x = ap(s).runs[r.id]!;
          if (x.status === 'waiting_budget') {
            x.status = 'running';
            x.heartbeatAt = this.now().toISOString(); // ожидание бюджета — не зависание
            delete x.notBefore;
            delete x.waitReason;
          }
        });
        r = this.snap().autopilot!.runs[r.id]!;
      }
      if (r.status !== 'running') continue;
      const stalled = this.stalled(r);
      if (stalled) {
        await this.setRun(r.id, (x) => {
          x.status = 'interrupted';
          x.token = Math.random().toString(36).slice(2, 10);
          x.log.push(`${this.now().toISOString()}: ${stalled}`);
        });
        await this.send(`⚠️ Цикл ${r.id} завис: ${esc(stalled)}. Готовое сохранено; повторной оплаты не было.`, [[{ text: '▶️ Продолжить', callback_data: `ap|resume|${r.id}|${this.snap().autopilot!.runs[r.id]!.token}` }, { text: '⏹ Остановить', callback_data: `ap|stop|${r.id}|${this.snap().autopilot!.runs[r.id]!.token}` }]]).catch(() => {});
        continue;
      }
      try {
        await this.advance(r.id);
      } catch (e) {
        const msg = redact(String((e as Error).message ?? e)).slice(0, 200);
        this.log(`автопилот ${r.id}: ${msg}`);
        await this.setRun(r.id, (x) => {
          x.status = 'failed';
          x.error = msg;
          x.finishedAt = this.now().toISOString();
          delete x.inFlight;
        });
        await this.releasePlanned(r.id).catch(() => {});
        await this.live(r.id, false);
        await this.send(`⚠️ Цикл ${r.id} остановлен ошибкой: ${esc(msg.slice(0, 120))}. Готовое сохранено.`).catch(() => {});
      }
    }
    await this.maybeScheduled().catch((e: unknown) => this.log(`расписание: ${redact(String((e as Error).message))}`));
    if (!this.queueMode) await this.feedbackSync().catch((e: unknown) => this.log(`обратная связь: ${redact(String((e as Error).message))}`));
  }

  /**
   * Непрерывное производство по расписанию (AUTOPILOT_SCHEDULE_TIME, МСК): раз в сутки владельцу приходит предложение
   * цикла с ценой — подтверждается одним нажатием. Без подтверждения ничего платного не запускается.
   */
  async maybeScheduled(): Promise<boolean> {
    const at = this.scheduleTime();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return false;
    const z = zoned(this.now(), this.env.EDITORIAL_TIMEZONE);
    const st = this.snap();
    const auto = this.autonomyEnabled();
    const verdict = scheduleDecision({ now: z, at, lastDate: st.autopilot?.lastScheduledDate, lateWindowMin: auto ? this.env.AUTONOMY_LATE_WINDOW_MIN : 24 * 60 });
    if (verdict === 'wait' || verdict === 'done') return false;
    // дата фиксируется ДО работы: повторный тик и перезапуск второй запуск не создают
    await this.d.store.tx((s) => void (ap(s).lastScheduledDate = z.date));
    if (verdict === 'skip-late') {
      await this.recordAutonomy(z.date, 'skipped', 'время запуска пропущено (сервер был недоступен); догоняющий запуск не выполняется');
      return false;
    }
    if (Object.values(st.autopilot?.runs ?? {}).some((r) => ACTIVE.includes(r.status))) {
      if (auto) await this.recordAutonomy(z.date, 'skipped', 'предыдущий цикл ещё идёт');
      return false;
    }
    if (!auto) {
      await this.propose();
      return true;
    }
    return this.runAutonomous(z.date);
  }

  private async recordAutonomy(date: string, outcome: 'started' | 'skipped' | 'blocked', reason?: string, runId?: string): Promise<void> {
    await this.d.store.tx((s) => {
      const a = ap(s);
      const cur = (a.autonomy ??= emptyAutonomy());
      cur.last = { date, at: this.now().toISOString(), outcome, ...(reason ? { reason } : {}), ...(runId ? { runId } : {}) };
      if (outcome !== 'started') cur.skipped = [...cur.skipped, { date, reason: reason ?? outcome }].slice(-30);
    });
  }

  /** Ежедневный автоматический запуск: предпроверки → предложение → запуск по согласованной политике (без кнопки цены). */
  async runAutonomous(date: string): Promise<boolean> {
    const a = this.autonomy();
    const vol = volumeUsage(this.env.CF_DATA_DIR);
    const wanted = a.approval?.videos ?? this.env.AUTOPILOT_VIDEOS;
    if (this.queueMode) {
      // CF-07: только очередь внешних сценариев; пусто — одно уведомление и никакого автоматического поиска тем
      if (this.d.queue!.readyCount() === 0) {
        await this.recordAutonomy(date, 'skipped', 'очередь сценариев пуста');
        await this.send(`📭 Очередь сценариев пуста — автоматический запуск ${date} пропущен. Загрузите JSON-пакет сценариев в бот или Mini App; автоматический поиск тем в этом режиме не выполняется.`).catch(() => {});
        return false;
      }
    }
    const f = this.forecast(wanted);
    const unused = this.queueMode ? Math.max(wanted, this.d.queue!.readyCount()) : unusedCount(this.d.kb.read());
    const why = preflight({
      unknown: f.unknown,
      budgetBlock: f.unknown.length ? undefined : this.guard().precheckTotal(f.budget.totalRub, true),
      totalRub: f.budget.totalRub,
      freeMb: vol?.freeMb,
      minFreeMb: this.env.AUTONOMY_MIN_FREE_MB,
      unusedTopics: unused,
      videos: a.approval?.videos ?? this.env.AUTOPILOT_VIDEOS,
      refillPossible: this.queueMode ? true : !!this.d.generate,
      activeRun: false,
      approval: a.approval,
    });
    // резерв создаётся бесплатно при предложении, поэтому нехватка тем без пополнения учитывается только после seed
    if (why.length && !(why.length === 1 && why[0]!.startsWith('в резерве'))) {
      await this.recordAutonomy(date, 'blocked', why.join('; '));
      await this.send(`⛔ Автоматический запуск ${date} не выполнен: ${esc(why.join('; ')).slice(0, 400)}`).catch(() => {});
      return false;
    }
    const o = await this.createOffer(wanted);
    if (o.kind !== 'ok') {
      await this.recordAutonomy(date, 'blocked', o.kind === 'active' ? 'цикл уже идёт' : o.kind === 'empty' ? o.message : o.kind === 'unknown' ? `не настроено: ${o.unknown.join(', ')}` : o.block);
      return false;
    }
    await this.d.store.tx((s) => {
      const r = ap(s).runs[o.run.id];
      if (r) r.autoStart = { basis: 'owner-policy', policyVersion: a.approval!.policyVersion, approvedAt: a.approval!.at, mode: a.mode, startedAt: this.now().toISOString() };
    });
    const res = await this.decide(o.run.id, o.run.token, 'go');
    if ('error' in res) {
      await this.recordAutonomy(date, 'blocked', res.error);
      return false;
    }
    await this.recordAutonomy(date, 'started', undefined, o.run.id);
    return true;
  }

  private async setRun(id: string, fn: (r: AutopilotRun) => void): Promise<void> {
    await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (r) {
        fn(r);
        r.heartbeatAt = this.now().toISOString();
      }
    });
  }

  private async advance(id: string): Promise<void> {
    for (;;) {
      const r = this.snap().autopilot!.runs[id]!;
      if (r.status !== 'running') return;
      const before = `${r.stage}:${Object.values(r.items).map((i) => i.state).join()}`;
      const qcBlock = r.stage === 'finish' ? undefined : qcProductionBlock(this.env);
      if (qcBlock) throw new Error(qcBlock);
      if (r.stage !== 'finish' && qcForecastReserve(this.env).rub * r.count > r.budget.qcRub + 1e-9) {
        throw new Error('Согласованный бюджет цикла не покрывает обязательный QC. Запросите новый прогноз.');
      }
      try {
        switch (r.stage) {
          case 'intake':
            await this.stageIntake(r);
            break;
          case 'research':
            await this.stageResearch(r);
            break;
          case 'analyze':
            await this.stageAnalyze(r);
            break;
          case 'reserve':
            await this.stageReserve(r);
            break;
          case 'select':
            await this.stageSelect(r);
            break;
          case 'scripts':
            await this.stageScripts(r);
            break;
          case 'produce':
            if (!(await this.stageProduce(r))) return;
            break;
          case 'finish':
            await this.stageFinish(r);
            return;
        }
      } catch (e) {
        if (await this.handleBudget(r, e)) return;
        // необязательное исследование не останавливает производство: этап пропускается, тема берётся из резерва
        const next = OPTIONAL_STAGES[r.stage];
        if (next) {
          this.log(`автопилот ${id}: этап «${r.stage}» пропущен — ${redact(String((e as Error).message)).slice(0, 160)}`);
          await this.flight(id, undefined);
          await this.advanceTo(id, r.stage, next, (x) => void x.limitations.push(`этап «${STAGE_LABEL_RU[r.stage]}» пропущен (${redact(String((e as Error).message)).slice(0, 100)}) — выпускается практический контент из резерва`));
          continue;
        }
        throw e;
      }
      const after = this.snap().autopilot!.runs[id]!;
      await this.live(id, false);
      if (after.status !== 'running') return;
      if (`${after.stage}:${Object.values(after.items).map((i) => i.state).join()}` === before && after.stage === 'produce') return;
    }
  }

  /** Дневной лимит — перенос на завтра; исчерпание согласованной суммы — разбирает вызывающий этап. */
  private async handleBudget(r: AutopilotRun, e: unknown): Promise<boolean> {
    if (e instanceof BudgetError && /дневной/i.test(e.message)) {
      const next = new Date(this.now().getTime() + 86_400_000);
      const notBefore = new Date(`${zoned(next, this.env.EDITORIAL_TIMEZONE).date}T00:10:00${tzOffset(this.env.EDITORIAL_TIMEZONE, next)}`).toISOString();
      await this.setRun(r.id, (x) => {
        x.status = 'waiting_budget';
        x.waitReason = 'дневной лимит';
        x.notBefore = notBefore;
        delete x.inFlight;
      });
      await this.live(r.id, false);
      await this.send(`⏸ Дневной лимит ${this.env.BUDGET_DAILY_RUB} ₽: цикл ${r.id} продолжится завтра после 00:10. Готовое сохранено.`, [[{ text: '⏹ Остановить', callback_data: `ap|stop|${r.id}|${this.snap().autopilot!.runs[r.id]!.token}` }]]);
      return true;
    }
    if (e instanceof BudgetError && /месячный|стоп|PAID_OPERATIONS/i.test(e.message)) {
      await this.setRun(r.id, (x) => {
        x.status = 'waiting_budget';
        x.waitReason = e.message.slice(0, 80);
        delete x.inFlight;
      });
      await this.send(`⏸ Цикл ${r.id} приостановлен: ${esc(e.message.slice(0, 120))}.`, [[{ text: '▶️ Продолжить', callback_data: `ap|resume|${r.id}|${this.snap().autopilot!.runs[r.id]!.token}` }]]);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ вспомогательное: платные вызовы под потолком

  private scriptCharge(ledgerId: string) {
    return [...this.d.ledger.reservations().values()].find(
      (entry) => entry.videoId === ledgerId && entry.operation === 'library.generate' && entry.status !== 'released',
    );
  }

  private meter(r: AutopilotRun): BudgetMeter {
    return new BudgetMeter(this.d.store, r.proposalId!, r.id);
  }

  private metered(r: AutopilotRun) {
    const meter = this.meter(r);
    const env = this.env;
    return {
      search: async (o: TavilySearchOptions) => {
        if (!this.d.search) throw new Error('Tavily не настроен');
        const credits = o.depth === 'advanced' ? 2 : 1;
        let usage: { credits: number; costRub: number } | undefined;
        const out = await meter.run(estimateTavilyRub(env, credits), async () => {
          const results = await this.d.search!({ ...o, onUsage: (u) => (usage = u) });
          return { results, costRub: usage?.costRub ?? Number.NaN, tavilyCredits: usage?.credits ?? credits };
        });
        return out.results;
      },
      generate: async (o: GenerateOptions) => {
        if (!this.d.generate) throw new Error('OpenAI не настроен');
        const est = o.operation === 'library.generate'
          ? estimateScriptRequestRub(env, o)
          : estimateOpenAiRub(env, o.instructions + o.input, o.maxOutputTokens ?? env.OPENAI_MAX_OUTPUT_TOKENS, modelFor(env, o.task));
        return meter.run(est, () => this.d.generate!(o));
      },
    };
  }

  private async flight(id: string, stage: RunStage | undefined): Promise<void> {
    await this.setRun(id, (x) => {
      if (stage) x.inFlight = stage;
      else delete x.inFlight;
    });
  }

  private async advanceTo(id: string, from: RunStage, to: RunStage, mut?: (r: AutopilotRun) => void): Promise<void> {
    await this.setRun(id, (x) => {
      x.done[from] = true;
      x.stage = to;
      delete x.inFlight;
      mut?.(x);
    });
  }

  // ------------------------------------------------------------ этап 1: новости (периодически, с кешем)

  /**
   * Tavily — не каждый цикл: инфоповоды обновляются раз в NEWS_EVERY_DAYS дней по небольшому набору запросов, результаты
   * кешируются (kb.news). Пока кеш свеж — поиска нет, цикл идёт на резерве тем. Нет новостей — практический контент.
   * Trendsee — дополнительный модуль: вызывается только при TRENDSEE_ENABLED=true.
   */
  /**
   * CF-07: приём сценариев из очереди. Готовая раскадровка идёт в производство без запросов OpenAI; обычный текст
   * проходит один платный этап технической адаптации (слова текста не меняются). Отказ одного сценария не останавливает
   * остальные: причина сохраняется точно, на его место берётся следующий сценарий очереди.
   */
  private async stageIntake(r: AutopilotRun): Promise<void> {
    const queue = this.d.queue;
    if (!queue) throw new Error('очередь сценариев не подключена');
    const m = this.metered(r);
    const limits: string[] = [];
    const failures: string[] = [];
    const tried = new Set<string>(Object.values(this.snap().autopilot!.runs[r.id]!.items).map((i) => i.topicId.replace(/^queue:/, '')));
    const order = (): string[] => {
      const wanted = (r.queueIds ?? []).filter((id) => queue.get(id) && !tried.has(id));
      const rest = queue.pick(Number.MAX_SAFE_INTEGER).map((i) => i.id).filter((id) => !tried.has(id) && !wanted.includes(id));
      return [...wanted, ...rest];
    };
    let adaptBlocked = false;
    for (;;) {
      const cur = this.snap().autopilot!.runs[r.id]!;
      if (cur.status !== 'running') return;
      if (Object.keys(cur.items).length >= cur.count) break;
      const id = order().find((x) => queue.get(x)?.status !== 'removed');
      if (!id) break;
      tried.add(id);
      const item = queue.get(id)!;
      if (item.status === 'blocked' || item.status === 'removed') continue;
      let plan = item.plan;
      if (!plan) {
        if (adaptBlocked) continue;
        if (!this.d.generate) {
          await queue.block(id, [{ code: 'adaptation', message: 'для обычного текста нужна техническая адаптация, а OpenAI не настроен' }]);
          failures.push(`«${item.title.slice(0, 40)}»: OpenAI не настроен для адаптации текста`);
          continue;
        }
        const requestId = `adapt:${r.id}:${id}`;
        await this.setRun(r.id, (x) => {
          x.inFlight = 'intake';
          x.scriptRequest = { ledgerId: requestId, problemIds: [id] };
        });
        try {
          const out = await adaptText({ generate: m.generate, env: this.env, title: item.title, text: item.sourceText ?? '', descriptions: item.descriptions as never, requestId });
          if ('error' in out) throw new Error(out.error.message);
          const n = normalizeStoryboard(this.env, out.storyboard);
          await this.flight(r.id, undefined);
          await this.setRun(r.id, (x) => void delete x.scriptRequest);
          if (!n.ok) {
            await queue.block(id, n.reasons);
            failures.push(`«${item.title.slice(0, 40)}»: ${n.reasons[0]!.message.slice(0, 140)}`);
            continue;
          }
          plan = n.plan;
          await queue.attach(id, { plan: n.plan, descriptions: n.plan.descriptions, adapted: true, repairs: [...n.repairs, ...out.notes], warnings: n.warnings, words: n.words, durationSec: n.durationSec }, 'adapted', 'техническая адаптация выполнена; текст озвучки не изменён');
        } catch (e) {
          if (e instanceof BudgetCeilingError) {
            limits.push(`адаптация текстов: ${e.message.slice(0, 100)}`);
            adaptBlocked = true;
            await this.flight(r.id, undefined);
            await this.setRun(r.id, (x) => void delete x.scriptRequest);
            continue;
          }
          throw e;
        }
      }
      // содержательная и техническая проверка, сборка эпизода (тот же путь, что у остальных сценариев)
      const scriptId = await this.d.store.tx((s) => `ls${++ed(s).seq}`);
      const val = revalidate(expertEnv(this.env), { plan }, scriptId, 1);
      if (!val.version || val.errors.length) {
        const reasons: Reason[] = val.errors.map(classify);
        await queue.block(id, reasons);
        failures.push(`«${item.title.slice(0, 40)}»: ${reasons[0]?.message.slice(0, 140) ?? 'не прошёл проверку'}`);
        continue;
      }
      const version = val.version;
      const caps = composeAllCaptions(this.env, version.descriptions);
      if (caps.errors.length) {
        await queue.block(id, [{ code: 'content', message: `описания публикаций: ${caps.errors[0]}`, hint: 'Исправьте описания в сценарии и верните его в очередь' }]);
        failures.push(`«${item.title.slice(0, 40)}»: описания не прошли проверку`);
        continue;
      }
      const made = await this.d.store.tx((s) => {
        const x = ed(s);
        const script: LibraryScript = { id: scriptId, problemId: `queue:${id}`, week: zoned(this.now(), this.env.EDITORIAL_TIMEZONE).date, angle: 'main', status: 'approved', versions: [{ ...version, source: 'owner', createdAt: this.now().toISOString() }], current: 1, forecastRub: Number.NaN, createdAt: this.now().toISOString(), approvedHash: version.hash, autopilotRun: r.id };
        x.scripts[scriptId] = script;
        const proj = this.d.store.createProject(s, { title: version.storyboard.title, episode: version.episode!, source: 'owner' });
        this.d.store.transition(proj, 'script_approved', `очередь ${r.id}: сценарий ${id}`);
        proj.approvedVersion = 1;
        proj.approvedHash = proj.versions[0]!.hash;
        script.projectId = proj.id;
        const first = version.episode!.scenes[0]?.lines[0]?.text ?? version.storyboard.hook;
        proj.autopilot = {
          runId: r.id,
          topicId: `queue:${id}`,
          slot: 'proven',
          traits: { topic: version.storyboard.title, category: 'practical', hookType: classifyHook(first), hook: first.slice(0, 160), durationSec: Math.round(episodeDurationSec(version.episode!) * 10) / 10, visualFormat: [...new Set(version.episode!.scenes.map((sc) => sc.mode).filter(Boolean))].sort().join('+') || 'не определён', cta: `${platformCta(this.env, 'youtube').kind}/${platformCta(this.env, 'instagram').kind}`, strategyVersion: 0, slot: 'proven', look: version.episode!.look ?? this.env.GENNADY_LOOK },
          captions: caps.captions,
          reworks: 0,
        };
        const run = ap(s).runs[r.id]!;
        run.scriptIds.push(scriptId);
        run.items[proj.id] = { projectId: proj.id, topicId: `queue:${id}`, title: proj.title, category: 'practical', slot: 'proven', reworks: 0, state: 'queued' };
        return proj.id;
      });
      await queue.attach(id, { projectId: made, runId: r.id }, 'in_production', `цикл ${r.id}`);
      await this.live(r.id, false);
    }
    const final = this.snap().autopilot!.runs[r.id]!;
    if (final.status !== 'running') return;
    const got = Object.keys(final.items).length;
    if (failures.length) await this.setRun(r.id, (x) => void x.log.push(...failures.map((f) => `сценарий не принят: ${f}`)));
    if (got < final.count) limits.push(`принято сценариев ${got} из ${final.count}${failures.length ? ` (${failures.length} не прошли проверку)` : ''}`);
    if (!got) {
      await this.setRun(r.id, (x) => {
        x.status = 'failed';
        x.error = failures[0] ?? 'в очереди нет сценариев, пригодных к производству';
        x.finishedAt = this.now().toISOString();
        x.limitations.push(...limits);
        delete x.inFlight;
      });
      await this.live(r.id, false);
      await this.send(`⚠️ Цикл ${r.id}: ни один сценарий не принят. Озвучка не запускалась.\n${failures.slice(0, 5).map((f) => `• ${esc(f)}`).join('\n')}`.slice(0, 1400));
      return;
    }
    await this.advanceTo(r.id, 'intake', 'produce', (x) => void x.limitations.push(...limits));
  }

  private async stageResearch(r: AutopilotRun): Promise<void> {
    const limits: string[] = [];
    const today = zoned(this.now(), this.env.EDITORIAL_TIMEZONE).date;
    const kb0 = this.d.kb.read();
    const due = newsDue(kb0, this.now(), this.env);
    let snapshotId: string | undefined;
    let trendsee: AutopilotRun['trendsee'];
    const log: string[] = [];

    if (this.env.TRENDSEE_ENABLED && this.d.trendsee) {
      await this.flight(r.id, 'research');
      const price = this.d.trendsee.forecastRub();
      let fetched: Awaited<ReturnType<TrendseeClient['fetchVideos']>> | undefined;
      try {
        if (price.mode === 'api' && price.rub > 0) {
          await this.meter(r).run(price.rub, async () => {
            fetched = await this.d.trendsee!.fetchVideos();
            return { costRub: fetched.status.costRub };
          });
        } else fetched = await this.d.trendsee.fetchVideos();
      } catch (e) {
        fetched = { videos: [], status: { state: 'unavailable', source: price.mode === 'import' ? 'import' : 'api', reason: `Trendsee: ${redact((e as Error).message).slice(0, 120)}`, n: 0, costRub: 0, fetchedAt: this.now().toISOString(), requests: 0 } };
      }
      const st = fetched!.status;
      trendsee = { state: st.state, source: st.source, ...(st.reason ? { reason: st.reason } : {}), n: st.n, costRub: st.costRub };
      if (st.state === 'ok') {
        const facts = analyzeCompetitors(fetched!.videos);
        snapshotId = await this.d.kb.update((kb) => {
          const sid = this.d.kb.nextId(kb, 'cs');
          kb.snapshots[sid] = { id: sid, at: this.now().toISOString(), source: st.source === 'import' ? 'import' : 'api', facts };
          return sid;
        });
        if (facts.limitations.length) limits.push(...facts.limitations.map((l) => `Trendsee: ${l}`));
      } else limits.push(`Анализ конкурентов недоступен — ${st.reason ?? st.state}.`);
    }

    if (!due.due) {
      log.push(`новости не обновлялись: ${due.reason}`);
    } else {
      await this.flight(r.id, 'research');
      const found: { url: string; title: string; content: string; published_date?: string }[] = [];
      try {
        const known = Object.values(this.snap().editorial?.problems ?? {}).filter((p) => p.origin !== 'demo' && p.origin !== 'reserve');
        const m = this.metered(r);
        const run = await runResearch(
          {
            env: this.env,
            search: async (o) => {
              const res = await m.search(o);
              found.push(...res);
              return res;
            },
            generate: m.generate,
            log: this.log,
            queries: newsQueries(this.env),
          },
          known,
          today,
        );
        await this.d.store.tx((s) => {
          const mg = mergeProblems(ed(s), run.problems, { week: today, origin: 'research', now: this.now().toISOString() }, this.env.RESEARCH_POOL_SIZE, this.env.EDITORIAL_AGENDA_SHARE);
          this.log(`автопилот ${r.id}: новости — материалов ${run.found}, новых тем ${mg.added}, объединено ${mg.merged}`);
        });
        for (const e of run.errors) limits.push(e);
        if (!run.found) log.push('свежих новостей нет — выпускается практический контент из резерва');
      } catch (e) {
        if (e instanceof BudgetCeilingError) limits.push(`новости: ${e.message.slice(0, 100)} — выпускается практический контент из резерва`);
        else if (e instanceof BudgetError) throw e;
        else limits.push(`поиск новостей недоступен: ${redact(String((e as Error).message)).slice(0, 100)} — выпускается практический контент из резерва`);
      }
      // кеш обновляется даже при пустом результате: повторный поиск — только через NEWS_EVERY_DAYS дней
      await this.d.kb.update((kb) => void storeNews(kb, found, this.now()));
    }
    await this.advanceTo(r.id, 'research', 'analyze', (x) => {
      x.limitations.push(...limits);
      x.log.push(...log);
      if (trendsee) x.trendsee = trendsee;
      if (snapshotId) x.snapshotId = snapshotId;
    });
  }

  // ------------------------------------------------------------ этап 2: анализ и аннотация тем

  private async stageAnalyze(r: AutopilotRun): Promise<void> {
    const snapshotId = r.snapshotId;
    const kb0 = this.d.kb.read();
    const facts = snapshotId ? kb0.snapshots[snapshotId]?.facts : undefined;
    const digest = facts ? factsDigest(facts) : [];
    const problems = Object.values(this.snap().editorial?.problems ?? {})
      .filter((p) => p.status === 'new' && p.origin !== 'demo' && p.sources.length)
      .sort((a, b) => b.score - a.score)
      .slice(0, ANNOTATE_MAX_PROBLEMS);
    const fresh = problems.filter((p) => !Object.values(kb0.topics).some((t) => t.problemId === p.id));
    const limits: string[] = [];
    let ann = new Map<string, Annotation>();
    if (fresh.length && this.d.generate) {
      await this.flight(r.id, 'analyze');
      try {
        const m = this.metered(r);
        const input = JSON.stringify({
          strategy: { version: kb0.strategy.version, provenHookTypes: kb0.strategy.provenHookTypes, provenFormats: kb0.strategy.provenFormats },
          factKeys: digest.map((d, i) => `F${i + 1}`),
          competitorFacts: digest.map((d, i) => ({ key: `F${i + 1}`, text: d })),
          problems: fresh.map((p) => ({ problemId: p.id, title: p.title, description: p.description.slice(0, 260), direction: p.direction ?? 'pains', evidence: p.evidence.slice(0, 260), sources: p.sources.slice(0, 2).map((s) => s.url), score: p.score })),
        });
        const out = await m.generate({ instructions: ANNOTATE_INSTRUCTIONS, input, allowPaid: true, jsonSchema: { name: 'annotations', schema: AnnotateJson as unknown as Record<string, unknown> }, maxOutputTokens: ANNOTATE_MAX_OUT, operation: 'autopilot.annotate', task: 'research' });
        const parsed = JSON.parse(out.text) as { items?: Annotation[] };
        // CF-06.1: негодная запись пропускается, остальные сохраняются (оценка по правилам только для пропущенных)
        ann = new Map((Array.isArray(parsed.items) ? parsed.items : []).filter((i) => i && typeof i.problemId === 'string' && typeof i.category === 'string' && Array.isArray(i.hypotheses) && fresh.some((p) => p.id === i.problemId)).map((i) => [i.problemId, i]));
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        limits.push(e instanceof BudgetCeilingError ? 'анализ тем ИИ остановлен: согласованная сумма исчерпана — оценка по правилам' : `анализ тем ИИ не выполнен (${redact(String((e as Error).message)).slice(0, 80)}) — оценка по правилам`);
      }
    } else if (fresh.length) limits.push('OpenAI не настроен — темы оценены по правилам.');

    const at = this.now().toISOString();
    let droppedHyp = 0;
    const factText = digest.join(' ') + fresh.map((p) => `${p.title} ${p.evidence}`).join(' ');
    await this.d.kb.update((kb) => {
      for (const p of fresh) {
        const a = ann.get(p.id);
        const category = a?.category ?? categorize(p);
        const hypotheses = a ? guardHypotheses(a.hypotheses.map((h) => ({ ...h, at })), factText) : { kept: [], dropped: [] };
        droppedHyp += hypotheses.dropped.length;
        const id = this.d.kb.nextId(kb, 'kt');
        kb.topics[id] = {
          id,
          problemId: p.id,
          title: p.title,
          category,
          direction: p.direction ?? 'pains',
          audience: p.audience,
          hook: a?.hook ?? '',
          hookType: a?.hookType ?? 'claim',
          format: a?.format ?? 'экспертный ролик: ведущий + инфографика + инструкция',
          arguments: (a?.arguments ?? []).slice(0, 3),
          potential: Math.max(0, Math.min(100, Math.round(a?.potential ?? p.score))),
          // факты — только то, что подтверждено источниками исследования; гипотезы ИИ хранятся отдельно
          facts: [{ text: p.evidence.slice(0, 300), source: p.sources[0]!.url, at }, ...p.sources.slice(0, 2).map((s) => ({ text: s.title.slice(0, 200), source: s.url, at: s.date }))],
          hypotheses: hypotheses.kept.map((h) => ({ text: h.text, basis: h.basis, at })),
          sources: p.sources.map((s) => ({ url: s.url, title: s.title, date: s.date })),
          productLink: a?.productLink ?? p.productLink,
          trendSignals: (a?.trendSignals ?? []).filter((t) => digest.some((d) => d.includes(t) || /^F\d+$/.test(t))).slice(0, 3),
          status: 'candidate',
          strategyVersion: kb.strategy.version,
          createdAt: at,
          updatedAt: at,
        };
      }
    });
    if (droppedHyp) limits.push(`отброшено гипотез с неподтверждёнными числами: ${droppedHyp}`);
    await this.advanceTo(r.id, 'analyze', 'reserve', (x) => void x.limitations.push(...limits));
  }

  // ------------------------------------------------------------ этап 2б: резерв тем

  /** Начальный резерв (50 тем, бесплатно) и пополнение, если неиспользованных тем меньше порога. */
  private async stageReserve(r: AutopilotRun): Promise<void> {
    const at = this.now().toISOString();
    const seeded = await this.d.kb.update((kb) => seedReserve(kb, at, (k) => this.d.kb.nextId(k, 'kt')));
    const notes: string[] = [];
    if (seeded.added.length) notes.push(`создан начальный резерв: ${seeded.added.length} тем по матрице`);
    const note = await this.refillIfNeeded(r);
    if (note) notes.push(note);
    await this.advanceTo(r.id, 'reserve', 'select', (x) => void x.log.push(...notes));
  }

  /**
   * Пополнение резерва: когда неиспользованных тем меньше RESERVE_MIN_UNUSED, ИИ создаёт пачки тем по квотам столпов
   * (с учётом весов стратегии) с опорой на материалы AI Career. Платный шаг под потолком цикла; сбой не фатален.
   */
  private async refillIfNeeded(r: AutopilotRun, flight = true): Promise<string | undefined> {
    const kb0 = this.d.kb.read();
    const unused = unusedCount(kb0);
    if (unused >= this.env.RESERVE_MIN_UNUSED) return undefined;
    if (!this.d.generate) return `резерв: неиспользованных ${unused}, но OpenAI не настроен — не пополнен`;
    const want = Math.max(this.env.RESERVE_REFILL_TARGET - unused, this.env.RESERVE_MIN_UNUSED);
    const m = this.metered(r);
    const cards = this.knowledge().cards;
    let added = 0;
    const rejected: string[] = [];
    let spentNote = '';
    try {
      for (let left = want, attempt = 0; left > 0 && attempt < Math.ceil(want / this.env.RESERVE_REFILL_BATCH) + 1; attempt++) {
        const n = Math.min(left, this.env.RESERVE_REFILL_BATCH);
        const est = refillCostEstimate(this.env, n);
        const budget = this.snap().editorial?.proposals[r.proposalId!]?.budget;
        if (!budget || est > remainingRub(budget) + 1e-9) {
          spentNote = `; остановлено: согласованной суммы не хватает на запрос (${Number.isFinite(est) ? est.toFixed(2) : '?'} ₽)`;
          break;
        }
        if (flight) await this.flight(r.id, 'reserve');
        const res = await generateTopics({ env: this.env, generate: m.generate }, this.d.kb.read(), cards, n);
        const at = this.now().toISOString();
        const out = await this.d.kb.update((kb) => addTopics(kb, res.topics, at, (k) => this.d.kb.nextId(k, 'kt')));
        added += out.added.length;
        rejected.push(...out.rejected.map((x) => x.reason));
        left -= Math.max(out.added.length, 0);
        if (!out.added.length) break; // ИИ ничего пригодного не дал — повторять бессмысленно
      }
    } catch (e) {
      if (e instanceof BudgetError) throw e;
      spentNote = `; сбой: ${redact(String((e as Error).message)).slice(0, 80)}`;
    } finally {
      if (flight) await this.flight(r.id, undefined);
    }
    const dup = rejected.filter((x) => /повтор по смыслу/.test(x)).length;
    return `резерв пополнен: +${added} тем (отклонено ${rejected.length}${dup ? `, из них смысловых повторов ${dup}` : ''})${spentNote}; неиспользованных ${unusedCount(this.d.kb.read())}`;
  }

  /** Возвращает в резерв запланированные, но не использованные углы и темы цикла. */
  private async releasePlanned(runId: string, reason = 'не использована в цикле'): Promise<void> {
    const at = this.now().toISOString();
    await this.d.kb.update((kb) => {
      for (const t of Object.values(kb.topics)) {
        if (t.runId !== runId || t.status !== 'selected') continue;
        if (isReserve(t)) {
          for (const a of t.angles ?? []) if (a.status === 'planned') releaseAngle(kb, t.id, a.id, runId, at, false);
          if (t.status === 'selected') t.status = 'candidate';
        } else t.status = 'candidate';
        t.updatedAt = at;
        void reason;
      }
    });
  }

  // ------------------------------------------------------------ этап 3: выбор тем

  private async stageSelect(r: AutopilotRun): Promise<void> {
    const kb = this.d.kb.read();
    const st = this.snap();
    const used = new Set(Object.values(st.editorial?.scripts ?? {}).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => s.problemId));
    const toCand = (t: KbTopic, k = 1): Candidate | undefined => {
      if (isReserve(t)) return nextAngle(t) ? { topic: t, problemScore: t.potential * k } : undefined;
      const pr = t.problemId ? st.editorial?.problems[t.problemId] : undefined;
      return pr && pr.status === 'new' && !used.has(pr.id) ? { topic: t, problemScore: pr.score * k } : undefined;
    };
    const cands: Candidate[] = Object.values(kb.topics)
      .filter((t) => t.status === 'candidate')
      .map((t) => toCand(t, isReserve(t) ? 1 : 1.25)) // свежие новостные темы — с небольшим приоритетом над резервом
      .filter((c): c is Candidate => !!c);
    // мало свежих тем — в оборот возвращаются темы с неиспользованными углами (другой смысл той же проблемы), с небольшой скидкой
    if (cands.length < r.count * 2) for (const t of reusable(kb, this.now(), this.env.REUSE_COOLDOWN_DAYS)) cands.push({ topic: t, problemScore: t.potential * 0.85 });
    const recent = Object.values(kb.videos).slice(-8).map((v) => v.traits.category);
    const sel = selectTopics(cands, r.count, kb.strategy, recent);
    if (!sel.chosen.length) {
      await this.setRun(r.id, (x) => {
        x.status = 'failed';
        x.error = 'нет подходящих тем: резерв пуст и не пополнен';
        x.finishedAt = this.now().toISOString();
        x.limitations.push(...sel.notes);
      });
      await this.live(r.id, false);
      await this.send('⚠️ Тем для производства нет: резерв исчерпан, а пополнить его не удалось. Деньги на сценарии и озвучку не тратились.');
      return;
    }
    const { slots, debt } = allocateSlots(kb.strategy, sel.chosen.length);
    const selected = await this.prepare(r.id, sel.chosen.map((c, i) => ({ c, slot: slots[i]! })), debt);
    await this.advanceTo(r.id, 'select', 'scripts', (x) => {
      x.selected = selected;
      x.limitations.push(...sel.notes);
    });
  }

  /**
   * Подготовка выбранных тем к сценариям: для тем резерва создаётся «проблема» редакции (на ней строится запрос
   * сценаристу; скрыта из ручных пулов), следующий неиспользованный угол помечается «запланирован».
   */
  private async prepare(runId: string, chosen: { c: Candidate; slot: Slot }[], debt?: Record<Slot, number>): Promise<AutopilotRun['selected']> {
    const problemIds = await this.d.store.tx((s) => {
      const out = new Map<string, string>();
      for (const { c } of chosen) {
        const t = c.topic;
        if (!isReserve(t)) {
          out.set(t.id, t.problemId!);
          continue;
        }
        const have = t.problemId ? ed(s).problems[t.problemId] : undefined;
        if (have) {
          out.set(t.id, have.id);
          continue;
        }
        const x = ed(s);
        x.seq += 1;
        const id = `pr${x.seq}`;
        x.problems[id] = {
          id,
          title: t.title,
          description: `${t.situation ?? ''} Практический вывод: ${t.takeaway ?? ''}`.trim(),
          audience: t.audience,
          sources: [],
          evidence: `Гипотетическая рабочая ситуация (не исследование и не новость): ${t.situation ?? ''}`.slice(0, 300),
          trigger: t.pillar ? PILLAR_LABEL_RU[t.pillar] : 'рабочая ситуация',
          humorPotential: 3,
          productLink: t.productLink,
          score: t.potential,
          week: zoned(this.now(), this.env.EDITORIAL_TIMEZONE).date,
          fingerprint: t.title.toLowerCase().slice(0, 60),
          status: 'used',
          origin: 'reserve',
          createdAt: this.now().toISOString(),
        };
        out.set(t.id, id);
      }
      return out;
    });
    const angles = new Map<string, AngleId | undefined>();
    await this.d.kb.update((k) => {
      if (debt) k.strategy.allocDebt = debt;
      const at = this.now().toISOString();
      for (const { c, slot } of chosen) {
        const t = k.topics[c.topic.id]!;
        t.problemId = problemIds.get(t.id);
        t.slot = slot;
        t.runId = runId;
        const ang = isReserve(t) ? nextAngle(t) : undefined;
        angles.set(t.id, ang?.id);
        if (isReserve(t) && ang) planAngle(k, t.id, ang.id, runId, at);
        else {
          t.status = 'selected';
          t.updatedAt = at;
        }
      }
    });
    return chosen.map(({ c, slot }) => ({ topicId: c.topic.id, problemId: problemIds.get(c.topic.id)!, category: c.topic.category, slot, title: c.topic.title, origin: c.topic.origin ?? ('news' as const), ...(angles.get(c.topic.id) ? { angle: angles.get(c.topic.id) } : {}) }));
  }

  // ------------------------------------------------------------ этап 4: сценарии

  private async stageScripts(r: AutopilotRun): Promise<void> {
    if (!this.d.generate) throw new Error('OpenAI не настроен');
    const strategy = this.d.kb.read().strategy;
    const genEnv = expertEnv(this.env);
    const m = this.metered(r);
    const scriptedProblems = () => new Set(Object.values(this.snap().editorial?.scripts ?? {}).filter((s) => s.autopilotRun === r.id).map((s) => s.problemId));
    const limits: string[] = [];
    let round = 0;
    for (;;) {
      const cur = this.snap().autopilot!.runs[r.id]!;
      if (cur.status !== 'running') return;
      const kb = this.d.kb.read();
      const have = scriptedProblems();
      const pending = cur.selected.filter((s) => !have.has(s.problemId) && !cur.failedProblems?.includes(s.problemId));
      if (!pending.length) break;
      const knowledge = this.knowledge().cards;
      const items: PlanItem[] = pending.map((s) => ({ problemId: s.problemId, angle: 'main' as const, directive: scriptDirective(s, kb.topics[s.topicId]!, strategy, knowledge) }));
      const batch = Math.max(1, this.env.AUTOPILOT_SCRIPT_BATCH);
      const queue: PlanItem[][] = [];
      for (let i = 0; i < items.length; i += batch) queue.push(items.slice(i, i + batch));
      while (queue.length) {
        if (this.snap().autopilot!.runs[r.id]!.status !== 'running') return;
        const chunk = queue.shift()!;
        const ids = await this.d.store.tx((s) => new Map(chunk.map((item) => [item.problemId, `ls${++ed(s).seq}`])));
        const requestId = `script:${r.id}:${ids.values().next().value!}`;
        let res: Awaited<ReturnType<typeof generateBatch>>;
        try {
          res = await generateBatch({
            env: genEnv,
            generate: m.generate,
          }, this.snap().editorial!, chunk, (k) => ids.get(chunk[k]!.problemId)!, {
            checkPlan: (plan, item) => {
              const selected = cur.selected.find((topic) => topic.problemId === item.problemId);
              const urls = selected ? kb.topics[selected.topicId]?.sources.map((source) => source.url) ?? [] : [];
              const review = reviewAutopilotPlan(this.env, plan, { sourcedUrls: [...cachedUrls(kb), ...urls] });
              return [...review.editorial, ...review.captions.errors];
            },
            onAccepted: (results) => this.saveScriptResults(r, results, ids, strategy.version),
            beforeRequest: async (items, repair) => {
              const ledgerId = repair ? `${requestId}:repair` : requestId;
              await this.setRun(r.id, (x) => {
                x.inFlight = 'scripts';
                x.scriptRequest = { ledgerId, problemIds: items.map((item) => item.problemId) };
              });
              return ledgerId;
            },
          });
        } catch (e) {
          if (e instanceof BudgetCeilingError) {
            limits.push(`сценарии: ${e.message.slice(0, 100)}`);
            round = 99;
            break;
          }
          if (e instanceof CfError && e.code === 'OPENAI_INCOMPLETE') {
            // ответ оборван лимитом токенов и оплачен: цикл не падает. Пачка делится на одиночные запросы
            // (по 3500 токенов на сценарий), каждый — под проверкой остатка согласованной суммы; одиночный сбой
            // отклоняет только свою тему. Уже готовые сценарии не пересоздаются и не оплачиваются повторно.
            await this.flight(r.id, undefined);
            if (chunk.length > 1) {
              limits.push(`сценарии: ответ OpenAI оборван лимитом токенов — пачка из ${chunk.length} разделена на одиночные запросы`);
              queue.unshift(...chunk.map((x) => [x]));
              continue;
            }
            const bad = chunk[0]!;
            const sel = this.snap().autopilot!.runs[r.id]!.selected.find((q) => q.problemId === bad.problemId);
            await this.setRun(r.id, (x) => {
              (x.failedProblems ??= []).push(bad.problemId);
              x.log.push(`сценарий для «${(sel?.title ?? bad.problemId).slice(0, 40)}» не получен: ответ OpenAI оборван лимитом токенов`);
            });
            if (sel?.angle) {
              const at0 = this.now().toISOString();
              await this.d.kb.update((k) => void (k.topics[sel.topicId] && isReserve(k.topics[sel.topicId]!) && releaseAngle(k, sel.topicId, sel.angle!, r.id, at0, false)));
            }
            continue;
          }
          throw e;
        }
        await this.saveScriptResults(r, res.results, ids, strategy.version);
        await this.setRun(r.id, (x) => {
          delete x.inFlight;
          delete x.scriptRequest;
        });
        await this.live(r.id, false);
      }
      if (round >= 1) break;
      // замена отклонённых сценариев запасными темами (один раунд)
      const after = this.snap().autopilot!.runs[r.id]!;
      const failed = after.failedProblems ?? [];
      const missing = after.count - Object.keys(after.items).length;
      if (!failed.length || missing <= 0) break;
      round++;
      const extra = await this.reserveTopics(r.id, Math.min(missing, failed.length));
      if (!extra) break;
    }
    const final = this.snap().autopilot!.runs[r.id]!;
    if (final.status !== 'running') return;
    const got = Object.keys(final.items).length;
    if (got < final.count) limits.push(`сценариев готово ${got} из ${final.count}`);
    if (!got) {
      await this.setRun(r.id, (x) => {
        x.status = 'failed';
        x.error = 'ни один сценарий не прошёл проверку';
        x.finishedAt = this.now().toISOString();
        x.limitations.push(...limits);
        delete x.inFlight;
      });
      await this.releasePlanned(r.id);
      await this.live(r.id, false);
      await this.send(`⚠️ Цикл ${r.id}: ни один сценарий не прошёл проверку. Озвучка не запускалась.`);
      return;
    }
    await this.advanceTo(r.id, 'scripts', 'produce', (x) => void x.limitations.push(...limits));
  }

  private async saveScriptResults(r: AutopilotRun, results: BatchResult[], ids: ReadonlyMap<string, string>, strategyVersion: number): Promise<void> {
    if (!results.length) return;
    const outcomes: { sel: AutopilotRun['selected'][number]; scriptId?: string; reject?: string; hard?: boolean }[] = [];
    const trusted = cachedUrls(this.d.kb.read());
    await this.d.store.tx((s) => {
      const x = ed(s);
      // все выпущенные ранее сценарии: смысловой повтор определяется по тексту рассказчика, а не по заголовку
      const known = Object.values(x.scripts)
        .filter((q) => !q.demo && q.status !== 'invalid' && q.status !== 'rejected')
        .map((q) => {
          const v = q.versions.at(-1)!;
          return { id: q.id, text: v.expertPlan ? planText(v.expertPlan) : `${v.storyboard.title}. ${v.storyboard.hook}` };
        });
      results.forEach((rr) => {
        if (Object.values(x.scripts).some((q) => q.autopilotRun === r.id && q.problemId === rr.item.problemId)) return;
        const sel = ap(s).runs[r.id]!.selected.find((q) => q.problemId === rr.item.problemId)!;
        if (!rr.storyboard) {
          const run = ap(s).runs[r.id]!;
          const fp = (run.failedProblems ??= []);
          fp.push(rr.item.problemId);
          run.log.push(`сценарий для «${sel.title.slice(0, 40)}» отклонён проверкой: ${rr.errors.slice(0, 1).join('; ').slice(0, 120)}`);
          outcomes.push({ sel, reject: rr.errors[0] ?? 'не прошёл проверку' });
          return;
        }
        // редакторские ворота: хук, проблема, объяснение, практика, 45–60 с, честность, смысловой повтор
        if (rr.plan) {
          const topicSources = (this.d.kb.read().topics[sel.topicId]?.sources ?? []).map((q) => q.url);
          const q = reviewAutopilotPlan(this.env, rr.plan, { sourcedUrls: [...trusted, ...topicSources], existing: known }).editorial;
          if (q.length) {
            const run = ap(s).runs[r.id]!;
            (run.failedProblems ??= []).push(rr.item.problemId);
            run.log.push(`сценарий «${sel.title.slice(0, 40)}» не прошёл редакторские ворота: ${q[0]!.slice(0, 110)}`);
            outcomes.push({ sel, reject: q[0], hard: /повторяет по смыслу/.test(q[0]!) });
            return;
          }
          known.push({ id: ids.get(rr.item.problemId)!, text: planText(rr.plan) });
        }
        const id = ids.get(rr.item.problemId)!;
        const val = revalidate(expertEnv(this.env), rr, id, 1);
        const version = val.version!;
        const caps = composeAllCaptions(this.env, version.descriptions);
        if (caps.errors.length) {
          const run = ap(s).runs[r.id]!;
          (run.failedProblems ??= []).push(rr.item.problemId);
          run.log.push(`описания «${sel.title.slice(0, 40)}» не прошли проверку: ${caps.errors[0]!.slice(0, 100)}`);
          outcomes.push({ sel, reject: caps.errors[0] });
          return;
        }
        const script: LibraryScript = { id, problemId: rr.item.problemId, week: zoned(this.now(), this.env.EDITORIAL_TIMEZONE).date, angle: 'main', status: 'approved', versions: [{ ...version, source: 'openai', createdAt: this.now().toISOString() }], current: 1, forecastRub: Number.NaN, createdAt: this.now().toISOString(), approvedHash: version.hash, autopilotRun: r.id };
        x.scripts[id] = script;
        const pr = x.problems[rr.item.problemId];
        if (pr) pr.status = 'scripted';
        // авто-утверждение: мультфильм для производства — та же версия эпизода
        const proj = this.d.store.createProject(s, { title: version.storyboard.title, episode: version.episode!, source: 'openai' });
        this.d.store.transition(proj, 'script_approved', `автопилот ${r.id}: сценарий ${id}`);
        proj.approvedVersion = 1;
        proj.approvedHash = proj.versions[0]!.hash;
        script.projectId = proj.id;
        const topic = this.d.kb.read().topics[sel.topicId]!;
        proj.autopilot = { runId: r.id, topicId: sel.topicId, slot: sel.slot, traits: this.traitsOf(version.episode!, version.storyboard.hook, topic, sel.slot, strategyVersion), captions: caps.captions, reworks: 0 };
        const run = ap(s).runs[r.id]!;
        run.scriptIds.push(id);
        run.items[proj.id] = { projectId: proj.id, topicId: sel.topicId, title: proj.title, category: sel.category, slot: sel.slot, reworks: 0, state: 'queued' };
        outcomes.push({ sel, scriptId: id });
      });
    });
    // история резерва: угол использован (с номером сценария) или возвращён / отклонён (с причиной)
    const at = this.now().toISOString();
    await this.d.kb.update((k) => {
      for (const o of outcomes) {
        const t = k.topics[o.sel.topicId];
        if (!t || !isReserve(t) || !o.sel.angle) continue;
        if (o.scriptId) markUsed(k, t.id, o.sel.angle, o.scriptId, r.id, at);
        else releaseAngle(k, t.id, o.sel.angle, r.id, at, o.hard ? { reason: o.reject ?? 'повтор' } : false);
      }
    });
  }

  /** Запасные темы вместо отклонённых сценариев (из резерва и инфоповодов). */
  private async reserveTopics(runId: string, n: number): Promise<number> {
    const kb = this.d.kb.read();
    const st = this.snap();
    const run = st.autopilot!.runs[runId]!;
    const taken = new Set(run.selected.map((s) => s.topicId));
    const used = new Set(Object.values(st.editorial?.scripts ?? {}).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => s.problemId));
    const pool: Candidate[] = Object.values(kb.topics)
      .filter((t) => t.status === 'candidate' && !taken.has(t.id))
      .flatMap((t): Candidate[] => {
        if (isReserve(t)) return nextAngle(t) ? [{ topic: t, problemScore: t.potential }] : [];
        const pr = t.problemId ? st.editorial?.problems[t.problemId] : undefined;
        return pr && pr.status === 'new' && !used.has(pr.id) ? [{ topic: t, problemScore: pr.score }] : [];
      });
    const sel = selectTopics(pool, n, kb.strategy, []);
    if (!sel.chosen.length) return 0;
    const selected = await this.prepare(runId, sel.chosen.map((c) => ({ c, slot: 'proven' as Slot })));
    await this.setRun(runId, (x) => void x.selected.push(...selected));
    return sel.chosen.length;
  }

  /**
   * Указание сценаристу для темы: слот 70/20/10, угол (какой именно смысл раскрыть), краткие идеи из знаний AI Career
   * и правила честности. Одна проблема — разные сценарии за счёт разных углов.
   */
  private traitsOf(ep: EpisodeT, hookLine: string, topic: KbTopic, slot: Slot, strategyVersion: number): VideoTraits {
    const first = ep.scenes[0]?.lines[0]?.text ?? hookLine;
    const modes = [...new Set(ep.scenes.map((s) => s.mode).filter(Boolean))].sort().join('+');
    return {
      topic: topic.title,
      category: topic.category,
      hookType: classifyHook(first),
      hook: first.slice(0, 160),
      durationSec: Math.round(episodeDurationSec(ep) * 10) / 10,
      visualFormat: modes || 'не определён',
      cta: `${platformCta(this.env, 'youtube').kind}/${platformCta(this.env, 'instagram').kind}`,
      strategyVersion,
      slot,
      look: ep.look ?? this.env.GENNADY_LOOK,
    };
  }

  // ------------------------------------------------------------ этап 5: производство и контроль качества

  /** true — все ролики решены, можно завершать; false — ждём рендер. */
  private async stageProduce(r: AutopilotRun): Promise<boolean> {
    const st = this.snap();
    // 1) постановка в очередь (один раз; повторный проход идемпотентен — ключ задачи)
    const toQueue = Object.values(r.items).filter((i) => i.state === 'queued' && !Object.values(st.jobs).some((j) => j.kind === 'render' && j.projectId === i.projectId && j.params?.autopilotRun === r.id && j.status !== 'cancelled' && j.status !== 'failed'));
    if (toQueue.length) {
      if (!this.d.speechkit) throw new Error('озвучка не настроена (SpeechKit)');
      const qcPer = qcForecastReserve(this.env).rub;
      await this.d.store.tx((s) => {
        const live = ap(s).runs[r.id]!;
        if (live.status !== 'running') return;
        const meter = s.editorial?.proposals[r.proposalId!]?.budget;
        const editorialExposure = meter ? meter.spentRub + meter.reservedRub + meter.uncertainRub : r.budget.meterRub;
        let available = r.budget.totalRub - editorialExposure - r.budget.reworkReserveRub -
          Object.values(s.jobs).filter((j) => j.params?.autopilotRun === r.id && !j.params.rework)
            .reduce((sum, j) => sum + (j.approvedBudgetRub ?? 0), 0);
        const jobs: string[] = [];
        for (const it of toQueue) {
          const p = s.projects[it.projectId]!;
          if (p.status !== 'script_approved') continue;
          const v = voicingForecast(this.env, activeVersion(p).episode, this.d.speechkit!);
          const f = Math.ceil((v.rub + qcPer) * 100 - 1e-9) / 100;
          if (!Number.isFinite(f) || f > available + 1e-9) {
            Object.assign(live.items[it.projectId]!, { state: 'failed', note: 'озвучка и QC не помещаются в остаток согласованного бюджета' });
            continue;
          }
          available -= f;
          const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: p.id, version: 1, scriptHash: p.approvedHash!, paid: f > 0, ...(f > 0 ? { approvedBudgetRub: f } : {}) });
          job.params = { voiced: 1, autopilotRun: r.id };
          jobs.push(job.id);
        }
        if (jobs.length) {
          const batch = `b${r.id}`;
          const b = ((s.batches ??= {})[batch] ??= { id: batch, jobIds: [], approvedRub: r.budget.voiceRub + r.budget.qcRub, startedAt: this.now().toISOString() });
          for (const jid of jobs) {
            b.jobIds.push(jid);
            s.jobs[jid]!.params = { ...s.jobs[jid]!.params, batch };
          }
        }
      });
      this.d.onRenderQueued?.();
      await this.live(r.id, false);
    }
    // 2) оценка результатов
    const cur = this.snap();
    let waiting = false;
    for (const it of Object.values(this.snap().autopilot!.runs[r.id]!.items)) {
      if (it.state === 'ready' || it.state === 'blocked' || it.state === 'failed') continue;
      const p = cur.projects[it.projectId];
      if (!p) continue;
      if (p.status === 'needs_attention' || p.status === 'rejected') {
        const diagnosis = latestRenderJob(cur, p)?.diagnosis;
        // CF-08: технический сбой не требует ручной команды — автоповтор с оплаченной озвучкой из кеша (до MAX_TECH_RETRIES)
        if (p.status === 'needs_attention' && diagnosis?.kind !== 'visual-layout' && (await this.recoverTechnical(r, it, p))) {
          waiting = true;
          continue;
        }
        const prev = this.snap().autopilot!.runs[r.id]!.items[it.projectId]?.note;
        await this.markItem(r.id, it.projectId, { state: 'failed', note: diagnosis?.kind === 'visual-layout' ? diagnosis.reason.split('; ')[0] : prev?.startsWith('автоповтор') || prev?.startsWith('рендер не удался после') ? `${prev}; результат сохранён, остальные ролики продолжены` : 'рендер не удался (повтор доступен вручную)' });
        await this.release(it.projectId);
        continue;
      }
      if (p.status === 'rendered' && p.video) await this.evaluate(r, it, p);
      else {
        waiting = true;
        if (it.state === 'queued' && (p.status === 'rendering' || p.status === 'voicing')) await this.markItem(r.id, it.projectId, { state: 'rendering' });
      }
    }
    const items = Object.values(this.snap().autopilot!.runs[r.id]!.items);
    const open = items.some((i) => i.state === 'queued' || i.state === 'rendering');
    if (open || waiting) {
      await this.live(r.id, false);
      return false;
    }
    await this.advanceTo(r.id, 'produce', 'finish');
    return true;
  }

  /**
   * CF-08: автоматическое восстановление после технического сбоя сборки. Озвучка берётся из кеша (повторной оплаты нет),
   * платным остаётся обязательный QC; расход идёт из резерва доработок. Состояние (число повторов) хранится в элементе цикла,
   * поэтому после перезапуска повтор не удваивается. false — повтор невозможен (лимит, резерв, остановка): причина пишется в элемент.
   */
  private async recoverTechnical(r: AutopilotRun, it: RunItem, p: Project): Promise<boolean> {
    const tries = it.techRetries ?? 0;
    if (this.stopped() || !this.d.speechkit) return false;
    if (tries >= MAX_TECH_RETRIES) {
      await this.markItem(r.id, p.id, { note: `рендер не удался после ${tries} автоповторов (причина — в «Подробнее»)` });
      return false;
    }
    const st = this.snap();
    const version = p.versions.find((v) => v.v === p.approvedVersion && v.hash === p.approvedHash);
    if (!version) return false;
    const v = voicingForecast(this.env, version.episode, this.d.speechkit);
    const f = Math.ceil((v.rub + qcForecastReserve(this.env).rub) * 100 - 1e-9) / 100;
    const reserveLeft = r.budget.reworkReserveRub - Object.values(st.jobs).filter((j) => j.params?.autopilotRun === r.id && j.params?.rework).reduce((a, j) => a + (j.approvedBudgetRub ?? 0), 0);
    if (!Number.isFinite(f) || f > reserveLeft + 1e-9) {
      await this.markItem(r.id, p.id, { note: `автоповтор невозможен: нужно ${Number.isFinite(f) ? f.toFixed(2) : '?'} ₽, резерв ${Math.max(0, reserveLeft).toFixed(2)} ₽` });
      return false;
    }
    const ok = await this.d.store.tx((s) => {
      const x = s.projects[p.id];
      if (!x || ap(s).runs[r.id]?.status !== 'running' || x.status !== 'needs_attention') return false;
      this.d.store.transition(x, 'script_approved', `CF-08: автоповтор после технического сбоя (${tries + 1})`);
      for (const j of Object.values(s.jobs)) if (j.projectId === x.id && j.kind === 'render' && j.status === 'needs_attention') j.status = 'cancelled';
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: x.id, version: x.approvedVersion!, scriptHash: x.approvedHash!, paid: f > 0, ...(f > 0 ? { approvedBudgetRub: f } : {}) });
      job.params = { voiced: 1, autopilotRun: r.id, rework: 1, techRetry: tries + 1, ...(s.batches?.[`b${r.id}`] ? { batch: `b${r.id}` } : {}) };
      const b = s.batches?.[`b${r.id}`];
      if (b && !b.jobIds.includes(job.id)) b.jobIds.push(job.id);
      Object.assign(ap(s).runs[r.id]!.items[x.id]!, { state: 'rendering', techRetries: tries + 1, note: `автоповтор ${tries + 1}/${MAX_TECH_RETRIES} после технического сбоя; озвучка из кеша` });
      return true;
    });
    if (ok) this.d.onRenderQueued?.();
    return ok;
  }

  private async markItem(runId: string, pid: string, patch: Partial<RunItem>): Promise<void> {
    await this.setRun(runId, (x) => void Object.assign(x.items[pid]!, patch));
  }

  /** Выдать ролик владельцу: после оценки автопилота разрешается обычная доставка. */
  private async release(pid: string): Promise<void> {
    await this.d.store.tx((s) => {
      const p = s.projects[pid];
      if (p?.autopilot) p.autopilot.released = true;
    });
    const p = this.snap().projects[pid];
    // автономный цикл: ролики смотрят в Mini App, поштучная отправка в чат не нужна (итоговый отчёт — один)
    const quiet = !!(p?.autopilot && this.snap().autopilot?.runs[p.autopilot.runId]?.autoStart);
    if (p?.video && !videoReviewBlock(p.video) && !quiet) await this.d.deliver?.(pid);
    // полностью автоматический режим: допуск к публикации по политике владельца (не ручное одобрение)
    if (p?.video && !videoReviewBlock(p.video) && this.autonomyEnabled() && this.autonomy().mode === 'auto_publish') {
      const r = await this.d.autoPublish?.(pid).catch((e: unknown) => ({ scheduled: [] as string[], reasons: [redact(String((e as Error).message)).slice(0, 120)] }));
      if (r && !r.scheduled.length) this.log(`автопубликация ${pid}: не допущен — ${r.reasons.join('; ')}`);
    }
  }

  private readReport(p: Project): QcReport | undefined {
    const f = p.video?.qc?.reportFile;
    try {
      return f && existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as QcReport) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Оценка готового ролика: критический дефект блокирует публикацию; одна автодоработка в рамках бюджета. */
  private async evaluate(r: AutopilotRun, it: RunItem, p: Project): Promise<void> {
    const qc = p.video!.qc;
    const verdict = qc?.verdict;
    const rep = this.readReport(p);
    const blocked = videoReviewBlock(p.video);
    const major = (rep?.issues ?? []).filter((i) => i.severity === 'major');
    const needsFix = verdict === 'blocked' || verdict === 'reject' || (verdict === 'rework' && major.length > 0);
    // CF-06.3: решение о доработке — только проблемный компонент, до MAX_REWORK_ATTEMPTS попыток, без повторов одного и того же
    const decision = needsFix && rep && activeVersion(p)?.episode
      ? planRework({ report: rep, episode: activeVersion(p).episode, attempts: it.reworks, history: p.autopilot?.reworkHistory ?? [], sha: p.video!.sha256, prevShas: (p.autopilot?.prevVideos ?? []).map((v) => v.sha256) })
      : undefined;
    if (needsFix && this.env.AUTOPILOT_AUTO_REWORK && decision && decision.kind !== 'block' && it.reworks < MAX_REWORK_ATTEMPTS && (await this.rework(r, it, p, decision))) return;
    if (needsFix && decision?.replace) await this.markItem(r.id, p.id, { needsReplacement: true });
    if (blocked) {
      const reason = blocked.slice(0, 160);
      await this.d.store.tx((s) => {
        const x = s.projects[p.id];
        if (x?.autopilot) x.autopilot.blocked = { reason, sha: p.video!.sha256 };
      });
      await this.markItem(r.id, p.id, { state: 'blocked', verdict, note: reason });
    } else {
      await this.markItem(r.id, p.id, { state: 'ready', verdict });
    }
    await this.release(p.id);
  }

  /** CF-07.2: после повторной ИИ-проверки готового видео — переоценка ролика (разблокировка и выдача либо блокировка). */
  async afterRecheck(projectId: string): Promise<void> {
    const st = this.snap();
    const p = st.projects[projectId];
    if (!p?.autopilot || !p.video || p.status !== 'rendered') return;
    const run = st.autopilot?.runs[p.autopilot.runId];
    const it = run?.items[projectId];
    if (!run || !it) return;
    await this.evaluate(run, it, p);
  }

  /**
   * CF-07.1: повторная сборка ролика, остановленного технической ошибкой (например, длительность после синхронизации),
   * с уже оплаченной озвучкой: реплики берутся только из кеша (0 ₽), платным остаётся лишь обязательный QC.
   * Сценарий и текст озвучки не меняются; повтор неизменённой сборки с той же ошибкой композиции блокируется.
   */
  async rebuild(projectId: string): Promise<{ ok: true; jobId: string } | { error: string }> {
    const st = this.snap();
    const p = st.projects[projectId];
    if (!p?.autopilot || p.supersededAt) return { error: 'Ролик не найден' };
    const run = st.autopilot?.runs[p.autopilot.runId];
    const it = run?.items[p.id];
    if (!run || !it) return { error: 'Ролик не относится к циклу автопилота' };
    if (p.video && it.state === 'ready') return { error: 'Ролик уже собран' };
    if (Object.values(st.jobs).some((j) => j.projectId === p.id && (j.status === 'queued' || j.status === 'running'))) return { error: 'Сборка уже идёт' };
    const last = latestRenderJob(st, p);
    if (last?.diagnosis?.kind === 'visual-layout' && last.params?.visualLayoutRevision === VISUAL_LAYOUT_REVISION) return { error: 'Сначала нужно исправить композицию: повтор той же сборки заблокирован' };
    const version = p.versions.find((v) => v.v === p.approvedVersion && v.hash === p.approvedHash);
    if (!version || !this.d.speechkit) return { error: 'Нет утверждённой версии сценария или адаптера озвучки' };
    const voice = voicingForecast(this.env, version.episode, this.d.speechkit);
    if (voice.lines === 0 || voice.cachedLines !== voice.lines) return { error: 'Не все реплики есть в кеше озвучки — повтор без новой оплаты невозможен' };
    const qcRub = qcForecastReserve(this.env).rub;
    const block = qcProductionBlock(this.env) ?? this.guard().precheckTotal(qcRub, true);
    if (block) return { error: block };
    const out = await this.d.store.tx((s) => {
      const x = s.projects[projectId]!;
      if (x.status !== 'script_approved') {
        if (!TRANSITIONS[x.status]?.includes('script_approved')) return { error: `Ролик в статусе «${x.status}» нельзя пересобрать` };
        this.d.store.transition(x, 'script_approved', 'CF-07.1: повторная сборка с оплаченной озвучкой');
      }
      for (const j of Object.values(s.jobs)) if (j.projectId === x.id && j.kind === 'render' && j.status === 'needs_attention') j.status = 'cancelled';
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: x.id, version: x.approvedVersion!, scriptHash: x.approvedHash!, paid: true, approvedBudgetRub: qcRub });
      job.params = { voiced: 1, cachedVoiceOnly: 1, autopilotRun: run.id, rebuild: 1 };
      const live = ap(s).runs[run.id]!.items[x.id]!;
      Object.assign(live, { state: 'rendering', note: 'повторная сборка: озвучка из кеша' });
      if (x.autopilot) delete x.autopilot.blocked;
      return { ok: true as const, jobId: job.id };
    });
    if ('error' in out) return out;
    this.d.onRenderQueued?.();
    return out;
  }

  /**
   * CF-07.3 / 07.3.1: единая правка визуала через GPT-редактор — и для ремонта после цикла (`/repair`), и для штатной
   * автодоработки. Реальные кадры проблемных сцен и их реплики передаются редактору; изображения учтены в смете.
   * Защиты: общий предел попыток (MAX_REPAIR_ATTEMPTS), атомарный захват (нет двойного запуска), согласованная смета
   * (попытка, не укладывающаяся в неё, не начинается), аварийная остановка (проверяется до и после запроса).
   */
  private editorAttemptRub(images: number): number {
    return estimateVisionRub(this.env, 'x'.repeat(14_000), images, 4096, modelFor(this.env, 'qc'));
  }

  private stopped(): boolean {
    return !!this.snap().autopilot?.autonomy?.stoppedAt;
  }

  repairForecast(projectId: string): { ok: true; rub: number; editorRub: number; qcRub: number; scenes: string[]; remarks: number; images: number } | { error: string } {
    const p = this.snap().projects[projectId];
    if (!p || p.supersededAt || !p.video) return { error: 'У ролика нет готового видео' };
    if (!videoReviewBlock(p.video) && p.video.qc?.verdict !== 'rework') return { error: 'Ролик не заблокирован — ремонт не нужен' };
    if (this.stopped()) return { error: 'Включена аварийная остановка — ремонт не выполняется' };
    if ((p.repair?.attempts ?? 0) >= MAX_REPAIR_ATTEMPTS) return { error: `Исчерпан предел попыток ремонта (${MAX_REPAIR_ATTEMPTS})` };
    if (p.repair?.running) return { error: 'Ремонт уже идёт' };
    const rep = this.readReport(p);
    const ep = activeVersion(p).episode;
    if (!rep) return { error: 'Нет отчёта QC' };
    const remarks = remarksFromIssues(ep, rep.issues);
    if (!remarks.length) return { error: 'В отчёте QC нет визуальных замечаний, которые можно исправить автоматически (дефект сценария/речи не чинится)' };
    if (!this.d.generate || !this.d.speechkit) return { error: 'Нет адаптера GPT или озвучки' };
    const voice = voicingForecast(this.env, ep, this.d.speechkit);
    if (voice.lines === 0 || voice.cachedLines !== voice.lines) return { error: 'Не все реплики есть в кеше озвучки — ремонт без новой оплаты озвучки невозможен' };
    const images = Math.min(4, new Set(remarks.filter((r) => r.at !== undefined).map((r) => Math.round(r.at! * 10))).size);
    const attempt = this.editorAttemptRub(images);
    if (!Number.isFinite(attempt)) return { error: 'Цена запроса с изображениями неизвестна (QC_IMAGE_INPUT_TOKENS / тариф) — прогноз невозможен' };
    const editorRub = Math.ceil(attempt * MAX_EDIT_ATTEMPTS * 100 - 1e-9) / 100;
    const qcRub = qcForecastReserve(this.env).rub;
    const rub = Math.ceil((editorRub + qcRub) * 100 - 1e-9) / 100;
    const block = qcProductionBlock(this.env) ?? this.guard().precheckTotal(rub, true);
    if (block) return { error: block };
    return { ok: true, rub, editorRub, qcRub, scenes: [...new Set(remarks.map((r) => r.sceneId))], remarks: remarks.length, images };
  }

  /** Запрос правок у редактора. Захват права и освобождение — в вызывающем коде (одна транзакция с новой версией). */
  private async runEditor(p: Project, o: { editorRub: number; images: number }): Promise<EditResult & { stopped?: string }> {
    const rep = this.readReport(p)!;
    const base = activeVersion(p).episode;
    const remarks = remarksFromIssues(base, rep.issues);
    let frames: string[] = [];
    try {
      frames = await remarkFrames({ file: p.video!.file, remarks, dir: path.join(this.env.CF_DATA_DIR, 'repair', `${p.id}-${p.video!.sha256.slice(0, 12)}`), max: o.images });
    } catch (e) {
      this.log(`ремонт ${p.id}: кадры не получены (${redact(String((e as Error).message)).slice(0, 80)}) — редактор работает по тексту`);
    }
    // с изображениями: цена попытки пересчитывается по фактическому числу кадров
    const attemptRub = this.editorAttemptRub(frames.length);
    return runVisualRework({
      episode: base,
      remarks,
      images: frames,
      budgetRub: o.editorRub,
      attemptRub: Number.isFinite(attemptRub) ? attemptRub : o.editorRub,
      shouldStop: () => this.stopped(),
      editor: new OpenAiVisualEditor({ generate: async (g) => this.d.generate!(g) as never }, { videoId: p.id }),
    });
  }

  async repair(projectId: string, o: { approvedRub: number }): Promise<{ ok: true; jobId: string; version: number; applied: string[]; rejected: string[]; costRub: number } | { error: string }> {
    const f = this.repairForecast(projectId);
    if ('error' in f) return f;
    if (!(o.approvedRub + 1e-9 >= f.rub)) return { error: `Расход ${f.rub.toFixed(2)} ₽ не согласован (согласовано ${o.approvedRub.toFixed(2)} ₽)` };
    const now = this.now().toISOString();
    const claim = await this.d.store.tx((s) => {
      const x = s.projects[projectId];
      if (!x) return { error: 'Ролик не найден' } as RepairGate;
      if (Object.values(s.jobs).some((j) => j.projectId === x.id && (j.status === 'queued' || j.status === 'running'))) return { error: 'Сборка уже идёт' } as RepairGate;
      return claimRepair(x, { kind: 'repair', approvedRub: f.rub, now });
    });
    if ('error' in claim) return claim;
    let res: EditResult & { stopped?: string };
    try {
      res = await this.runEditor(this.snap().projects[projectId]!, { editorRub: f.editorRub, images: f.images });
    } catch (e) {
      await this.d.store.tx((s) => releaseRepair(s.projects[projectId]!, { kind: 'repair', at: now, costRub: 0, applied: 0, note: redact(String((e as Error).message)).slice(0, 120) }));
      return { error: `GPT-редактор недоступен: ${redact(String((e as Error).message)).slice(0, 120)}` };
    }
    if (!res.ok || this.stopped()) {
      const note = res.stopped ?? (res.rejected.slice(0, 2).join('; ') || 'пусто');
      await this.d.store.tx((s) => releaseRepair(s.projects[projectId]!, { kind: 'repair', at: now, costRub: res.costRub, applied: 0, note }));
      return { error: `GPT-редактор не дал подтверждённых правок (${res.attempts} поп.): ${note}. Расход ${res.costRub.toFixed(2)} ₽` };
    }
    const snapP = this.snap().projects[projectId]!;
    const prevFile = snapP.video!.file.replace(/\.mp4$/, `.prev-repair${snapP.repair?.attempts ?? 1}.mp4`);
    copyFileSync(snapP.video!.file, prevFile);
    const out = await this.d.store.tx((s) => {
      const x = s.projects[projectId]!;
      const ver = addRevision(x, res.episode, { kind: 'repair', edits: res.applied, rejected: res.rejected, costRub: res.costRub, at: now });
      releaseRepair(x, { kind: 'repair', at: now, costRub: res.costRub, applied: res.applied.length, version: ver.v });
      if (x.autopilot) x.autopilot.prevVideos = [...(x.autopilot.prevVideos ?? []), { file: prevFile, sha256: x.video!.sha256, verdict: x.video!.qc?.verdict }];
      if (x.status !== 'script_approved') {
        if (!TRANSITIONS[x.status]?.includes('script_approved')) return { error: `Ролик в статусе «${x.status}» нельзя пересобрать` };
        this.d.store.transition(x, 'script_approved', 'CF-07.3: ремонт после цикла');
      }
      for (const j of Object.values(s.jobs)) if (j.projectId === x.id && j.kind === 'render' && j.status === 'done') j.status = 'cancelled';
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: x.id, version: ver.v, scriptHash: ver.hash, paid: true, approvedBudgetRub: f.qcRub });
      job.params = { voiced: 1, cachedVoiceOnly: 1, repair: 1, ...(x.autopilot ? { autopilotRun: x.autopilot.runId } : {}) };
      if (x.autopilot) delete x.autopilot.blocked;
      return { jobId: job.id, version: ver.v };
    });
    if (!out.jobId) return { error: out.error ?? 'ремонт не выполнен' };
    this.d.onRenderQueued?.();
    return { ok: true, jobId: out.jobId, version: out.version!, applied: res.applied, rejected: res.rejected, costRub: res.costRub };
  }

  /** Автодоработка (максимум одна на ролик): новая сборка той же версии; озвучка из кеша бесплатна. */
  private async rework(r: AutopilotRun, it: RunItem, p: Project, decision: ReworkDecision): Promise<boolean> {
    const activeEp = activeVersion(p).episode;
    const remarks = decision.kind === 'visual' && this.readReport(p) ? remarksFromIssues(activeEp, this.readReport(p)!.issues) : [];
    // CF-07.3.1: штатная доработка визуала идёт через GPT-редактор (кадры + реплики); упрощение сцен — запасной вариант
    const editorImages = Math.min(4, new Set(remarks.filter((x) => x.at !== undefined).map((x) => Math.round(x.at! * 10))).size);
    const editorAttempt = remarks.length && this.d.generate ? this.editorAttemptRub(editorImages) : Number.NaN;
    const editorWanted = Number.isFinite(editorAttempt) ? Math.ceil(editorAttempt * MAX_EDIT_ATTEMPTS * 100 - 1e-9) / 100 : 0;
    const baseRub = (() => {
      const v = voicingForecast(this.env, activeEp, this.d.speechkit!);
      return Math.ceil((v.rub + qcForecastReserve(this.env).rub) * 100 - 1e-9) / 100;
    })();
    const st = this.snap();
    const reserveLeft = r.budget.reworkReserveRub - Object.values(st.jobs).filter((j) => j.params?.autopilotRun === r.id && j.params?.rework).reduce((a, j) => a + (j.approvedBudgetRub ?? 0), 0);
    if (!Number.isFinite(baseRub) || baseRub > reserveLeft + 1e-9) {
      this.log(`автопилот ${r.id}: доработка ${p.id} не выполнена — резерв ${reserveLeft.toFixed(2)} ₽ меньше ${baseRub.toFixed(2)} ₽`);
      return false;
    }
    // бюджеты цикла не менялись: редактор подключается, только если его смета помещается в оставшийся резерв, иначе — упрощение сцен
    const editorRub = editorWanted > 0 && baseRub + editorWanted <= reserveLeft + 1e-9 ? editorWanted : 0;
    if (editorWanted > 0 && editorRub === 0) this.log(`автопилот ${r.id}: GPT-редактор для ${p.id} пропущен — резерв ${reserveLeft.toFixed(2)} ₽ не покрывает ${(baseRub + editorWanted).toFixed(2)} ₽, упрощение сцен`);
    const f = Math.ceil((baseRub + editorRub) * 100 - 1e-9) / 100;
    let episode: EpisodeT | undefined;
    let meta: RevisionMeta = { kind: 'simplify', edits: [], rejected: [], costRub: 0, at: this.now().toISOString() };
    let claimed = false;
    if (editorRub > 0 && !this.stopped()) {
      const claim = await this.d.store.tx((s) => (s.projects[p.id] ? claimRepair(s.projects[p.id]!, { kind: 'rework', approvedRub: editorRub, now: meta.at }) : ({ error: 'нет ролика' } as RepairGate)));
      claimed = 'ok' in claim;
      if (claimed) {
        try {
          const res = await this.runEditor(this.snap().projects[p.id]!, { editorRub, images: editorImages });
          meta = { ...meta, costRub: res.costRub, rejected: res.rejected };
          if (res.ok && !this.stopped()) {
            episode = res.episode;
            meta = { ...meta, kind: 'rework', edits: res.applied };
          }
        } catch (e) {
          this.log(`автопилот ${r.id}: GPT-редактор ${p.id} недоступен — ${redact(String((e as Error).message)).slice(0, 100)}`);
        }
      }
    }
    if (this.stopped()) {
      if (claimed) await this.d.store.tx((s) => releaseRepair(s.projects[p.id]!, { kind: 'rework', at: meta.at, costRub: meta.costRub, applied: 0, note: 'аварийная остановка' }));
      return false;
    }
    if (!episode) episode = simplifyScenes(activeEp, decision.sceneIds);
    // CF-08: исправление подтверждается до рендера: остаточные проблемы устраняются бесплатно, итог попадает в заметку ролика
    const checked = verifyAndRepair(episode, decision.sceneIds);
    episode = checked.episode;
    if (checked.steps.length) this.log(`автопилот ${r.id}: проверка исправления ${p.id}: ${checked.steps.join('; ')}${checked.residual.length ? `; остаётся: ${checked.residual.slice(0, 2).join('; ')}` : ''}`);
    const prevFile = p.video!.file.replace(/\.mp4$/, `.prev${it.reworks + 1}.mp4`);
    copyFileSync(p.video!.file, prevFile);
    const ok = await this.d.store.tx((s) => {
      const x = s.projects[p.id];
      if (claimed && x) releaseRepair(x, { kind: 'rework', at: meta.at, costRub: meta.costRub, applied: meta.edits.length });
      if (ap(s).runs[r.id]!.status !== 'running' || !x?.autopilot || x.status !== 'rendered') return false;
      x.autopilot.prevVideos = [...(x.autopilot.prevVideos ?? []), { file: prevFile, sha256: x.video!.sha256, verdict: x.video!.qc?.verdict }];
      x.autopilot.reworks += 1;
      x.autopilot.reworkHistory = [...(x.autopilot.reworkHistory ?? []), decision.fingerprint];
      const ver = decision.kind === 'visual' ? addRevision(x, episode!, meta) : activeVersion(x);
      this.d.store.transition(x, 'script_approved', `автодоработка ${r.id}: вердикт ${x.video!.qc?.verdict}`);
      for (const j of Object.values(s.jobs)) if (j.projectId === x.id && j.kind === 'render' && j.params?.autopilotRun === r.id && j.status === 'done') j.status = 'cancelled';
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: x.id, version: ver.v, scriptHash: ver.hash, paid: f > 0, ...(f > 0 ? { approvedBudgetRub: f } : {}) });
      job.params = { voiced: 1, autopilotRun: r.id, rework: 1, ...(s.batches?.[`b${r.id}`] ? { batch: `b${r.id}` } : {}) };
      const b = s.batches?.[`b${r.id}`];
      if (b && !b.jobIds.includes(job.id)) b.jobIds.push(job.id);
      return true;
    });
    if (!ok) return false;
    await this.markItem(r.id, p.id, { state: 'rendering', reworks: it.reworks + 1, note: `автодоработка: ${meta.kind === 'rework' ? `GPT-редактор, правок ${meta.edits.length}` : decision.reason}` });
    this.d.onRenderQueued?.();
    return true;
  }


  // ------------------------------------------------------------ этап 6: итог

  private async stageFinish(r: AutopilotRun): Promise<void> {
    const st = this.snap();
    const run = st.autopilot!.runs[r.id]!;
    const items = Object.values(run.items);
    await this.d.kb.update((kb) => {
      for (const it of items) {
        const p = st.projects[it.projectId];
        const t = kb.topics[it.topicId];
        // тема резерва получает статус при выпуске сценария (угол «использован»), здесь — только инфоповоды
        if (t && !isReserve(t)) {
          t.status = 'produced';
          t.updatedAt = this.now().toISOString();
        }
        if (p?.autopilot) kb.videos[p.id] = { projectId: p.id, runId: r.id, topicId: it.topicId, traits: { ...p.autopilot.traits, durationSec: p.video?.durationSec ? Math.round(p.video.durationSec * 10) / 10 : p.autopilot.traits.durationSec }, stats: kb.videos[p.id]?.stats ?? {} };
      }
    });
    await this.releasePlanned(r.id);
    // резерв пополняется сразу после расхода, чтобы между циклами не оставаться на дне (сбой не фатален)
    let refillNote: string | undefined;
    try {
      // CF-07: в режиме очереди резерв тем не пополняется (платных запросов редакции нет)
      refillNote = this.queueMode ? undefined : await this.refillIfNeeded(this.snap().autopilot!.runs[r.id]!, false);
    } catch (e) {
      refillNote = `резерв не пополнен: ${redact(String((e as Error).message)).slice(0, 100)}`;
    }
    await this.setRun(r.id, (x) => {
      x.status = 'done';
      x.finishedAt = this.now().toISOString();
      if (refillNote) x.log.push(refillNote);
    });
    const ready = items.filter((i) => i.state === 'ready').length;
    const blocked = items.filter((i) => i.state === 'blocked').length;
    const failed = items.filter((i) => i.state === 'failed').length;
    const spent = this.runSpent(this.snap(), run);
    await this.live(r.id, false);
    const det = this.runDetails(this.snap().autopilot!.runs[r.id]!);
    await this.send(
      `🤖 Цикл ${r.id} завершён: готово ${ready} из ${items.length}${blocked ? `, заблокировано ${blocked}` : ''}${failed ? `, ошибок ${failed}` : ''}.\nРасходы ${rubs(spent)} из ${rubs(run.budget.totalRub)}.${blocked ? '\n⛔ Ролики с дефектом не публикуются.' : ''}`,
      [[{ text: '🎞 Готовые ролики', callback_data: 'ap|ready' }, await this.d.store.detailsButton(det)]],
    );
    await this.maybeReplace(r.id).catch((e: unknown) => this.log(`замена роликов: ${redact(String((e as Error).message)).slice(0, 120)}`));
  }

  /**
   * CF-06.3: заблокированный после доработок ролик заменяется другим сценарием — дочерним циклом в ОСТАТКЕ потолка,
   * согласованного владельцем для родительского цикла. Один раунд замены; остальные ролики цикла не затрагиваются.
   */
  private async maybeReplace(parentId: string): Promise<void> {
    const parent = this.snap().autopilot?.runs[parentId];
    const a = this.autonomy();
    if (!parent?.autoStart || parent.replaces || parent.replacedBy || !a.enabled || !a.approval) return;
    const need = Object.values(parent.items).filter((i) => i.state === 'blocked' && i.needsReplacement).length;
    if (!need) return;
    const remaining = a.approval.maxRunRub - this.runSpent(this.snap(), parent);
    const offer = await this.createOffer(need);
    if (offer.kind !== 'ok') return;
    if (offer.forecast.budget.totalRub > remaining + 1e-9) {
      await this.setRun(offer.run.id, (x) => void (x.status = 'declined'));
      await this.setRun(parentId, (x) => void x.limitations.push(`замена ${need} ролика не выполнена: остаток согласованного потолка ${remaining.toFixed(2)} ₽ меньше нужных ${offer.forecast.budget.totalRub.toFixed(2)} ₽`));
      return;
    }
    await this.d.store.tx((s) => {
      const c = ap(s).runs[offer.run.id];
      const p = ap(s).runs[parentId];
      if (c) {
        c.replaces = parentId;
        c.autoStart = { basis: 'owner-policy', policyVersion: a.approval!.policyVersion, approvedAt: a.approval!.at, mode: a.mode, startedAt: this.now().toISOString() };
      }
      if (p) p.replacedBy = offer.run.id;
    });
    await this.decide(offer.run.id, offer.run.token, 'go');
  }

  private runDetails(r: AutopilotRun): string {
    const st = this.snap();
    const items = Object.values(r.items);
    return [
      `<b>🤖 Цикл ${r.id}</b> · стратегия v${r.strategyVersion} · ${STAGE_LABEL_RU[r.stage]} · ${r.status}`,
      r.trendsee ? `Trendsee: ${esc(r.trendsee.state)}${r.trendsee.reason ? ` — ${esc(r.trendsee.reason)}` : ` (роликов ${r.trendsee.n})`}` : '',
      '',
      ...items.map((i) => {
        const p = st.projects[i.projectId];
        const qc = p?.video?.qc;
        return `${{ ready: '✅', blocked: '⛔', failed: '⚠️', queued: '◽', rendering: '⏳' }[i.state]} <b>${esc(i.title)}</b> · ${CATEGORY_LABEL[i.category]} · ${SLOT_LABEL[i.slot]}${qc?.score !== undefined ? ` · качество ${qc.score}/100` : ''}${i.reworks ? ' · доработан' : ''}${i.note ? ` · ${esc(i.note)}` : ''}${p?.autopilot ? `\n   хук: ${HOOK_LABEL[p.autopilot.traits.hookType]} · ${p.autopilot.traits.durationSec} с · ${esc(p.autopilot.traits.visualFormat)}` : ''}`;
      }),
      '',
      r.limitations.length ? `<b>Ограничения</b>\n${[...new Set(r.limitations)].map((l) => `• ${esc(l)}`).join('\n')}` : 'Ограничений нет.',
      '',
      `Потрачено ${rubs(this.runSpent(st, r))} из ${rubs(r.budget.totalRub)}.`,
      r.log.length ? `\n<b>Журнал</b>\n${r.log.slice(-6).map(esc).join('\n')}` : '',
    ]
      .filter((x) => x !== '')
      .join('\n');
  }

  // ------------------------------------------------------------ живое сообщение

  /** Одно живое сообщение на цикл: правится по мере хода (минимум сообщений). */
  private async live(id: string, first: boolean): Promise<void> {
    const st = this.snap();
    const r = st.autopilot?.runs[id];
    if (!r) return;
    // CF-06.6: в автономном режиме владелец получает один итоговый отчёт, а не поток служебных обновлений
    if (r.autoStart) return;
    const items = Object.values(r.items);
    const parts = [
      `🤖 Цикл ${r.id}: ${this.statusLine(r, st)}`,
      `💰 Расходы ${rubs(this.runSpent(st, r))} из ${rubs(r.budget.totalRub)} (согласованный максимум)`,
      items.length ? `Ролики: ${items.map((i) => ({ ready: '✅', blocked: '⛔', failed: '⚠️', queued: '◽', rendering: '⏳' }[i.state])).join('')} · из ${r.count}` : '',
    ].filter(Boolean);
    const text = parts.join('\n').slice(0, 240);
    const kb: InlineKeyboard = [[await this.d.store.detailsButton(this.runDetails(r))]];
    if (ACTIVE.includes(r.status)) kb[0]!.push({ text: '⏹ Остановить', callback_data: `ap|stop|${r.id}|${r.token}` });
    try {
      if (r.messageId && !first) await this.d.messenger.edit(this.d.ownerChatId, r.messageId, text, { inline_keyboard: kb });
      else {
        const m = await this.send(text, kb);
        await this.setRun(id, (x) => void (x.messageId = m.message_id));
      }
    } catch {
      /* «message is not modified» и сетевые сбои не критичны */
    }
  }

  // ------------------------------------------------------------ экраны

  private async showStatus(): Promise<void> {
    const st = this.snap();
    const r = this.currentRun(st);
    if (!r) return void (await this.send('🤖 Циклов ещё не было.', [[{ text: '▶️ Запустить цикл', callback_data: 'ap|run' }]]));
    await this.send(`🤖 Цикл ${r.id}: ${this.statusLine(r, st)}.`, [[await this.d.store.detailsButton(this.runDetails(r))]]);
  }

  private async showReady(): Promise<void> {
    const st = this.snap();
    const videos = Object.values(st.projects).filter((p) => p.autopilot && p.video).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
    if (!videos.length) return void (await this.send('🎞 Готовых роликов автопилота пока нет.'));
    const ready = videos.filter((p) => !p.autopilot!.blocked && !videoReviewBlock(p.video));
    const ok = ready.length;
    const kb: InlineKeyboard = ready.map((p) => [{ text: `📥 ${p.title.slice(0, 28)}`, callback_data: `vg|${p.id}|${p.video!.sha256.slice(0, 12)}` }]);
    const det = videos
      .map((p, i) => {
        const a = p.autopilot!;
        const blocked = videoReviewBlock(p.video) ?? a.blocked?.reason;
        return [reviewText(p.video!), `<b>${i + 1}. ${esc(p.title)}</b>${blocked ? ` — ⛔ ${esc(blocked)}` : ''}`, `YouTube: ${esc(a.captions.youtube.title)} — ${esc(a.captions.youtube.caption.slice(0, 220))}`, `Instagram: ${esc(a.captions.instagram.caption.slice(0, 220))}`].join('\n');
      })
      .join('\n\n');
    await this.send(`🎞 Готовых роликов: ${ok} из ${videos.length}. Нажмите, чтобы получить видео.`, [...kb, [await this.d.store.detailsButton(`<b>Описания и CTA для площадок</b>\n\n${det}`)]]);
  }

  private async showStrategy(): Promise<void> {
    const kb = this.d.kb.read();
    const s = kb.strategy;
    const det = [
      `<b>🧭 Редакционная стратегия v${s.version}</b>`,
      `Распределение: 70 % проверенные форматы · 20 % новые варианты · 10 % эксперименты (накоплено: ${(['proven', 'variant', 'experiment'] as const).map((k) => `${SLOT_LABEL[k]} ${s.allocDebt[k].toFixed(1)}`).join(', ')}).`,
      `Проверенные хуки: ${s.provenHookTypes.map((h) => HOOK_LABEL[h]).join(', ')}. Форматы: ${s.provenFormats.map(esc).join(', ')}.`,
      `Веса категорий: ${Object.entries(s.categoryWeights).map(([c, w]) => `${CATEGORY_LABEL[c as Category]} ${w}`).join('; ')}.`,
      ...s.notes.map((n) => `• ${esc(n)}`),
      '',
      '<b>История изменений</b>',
      ...(kb.strategyHistory.length ? kb.strategyHistory.slice(-8).map((c) => `v${c.from} → v${c.to} (${c.at.slice(0, 10)}): ${esc(c.reason)}\n${c.evidence.map((e) => `  – ${esc(e)}`).join('\n')}`) : ['изменений нет — действует первоначальная стратегия']),
      '',
      `<b>База знаний</b>: тем ${Object.keys(kb.topics).length}, срезов анализа конкурентов ${Object.keys(kb.snapshots).length}, роликов с характеристиками ${Object.keys(kb.videos).length}.`,
    ].join('\n');
    await this.send(`🧭 Стратегия v${s.version}: 70/20/10, первоначальная${kb.strategyHistory.length ? ` (изменений ${kb.strategyHistory.length})` : ''}. Тем в базе: ${Object.keys(kb.topics).length}.`, [[await this.d.store.detailsButton(det)]]);
  }

  private async showReserve(): Promise<void> {
    const kb = this.d.kb.read();
    const st = reserveStats(kb);
    const know = this.knowledge();
    const hist = (kb.reserveHistory ?? []).slice(-10).reverse();
    const label = { created: 'создана', planned: 'запланирована', used: 'использована', released: 'возвращена', rejected: 'отклонена', angle_rejected: 'угол отклонён' } as const;
    const det = [
      '<b>📚 Резерв тем</b>',
      `Всего ${st.total}: неиспользованных ${st.unused}, запланировано ${st.planned}, использовано ${st.used}, отклонено ${st.rejected}.`,
      `Пополнение автоматически, когда неиспользованных меньше ${this.env.RESERVE_MIN_UNUSED} (до ${this.env.RESERVE_REFILL_TARGET}).`,
      `Неиспользованные по столпам: ${(Object.keys(st.byPillar) as Pillar[]).map((p) => `${PILLAR_LABEL_RU[p]} ${st.byPillar[p]}`).join('; ')}.`,
      `Знания: материалов AI Career ${know.fromAiCareer}${know.fromAiCareer ? '' : ' (каталог не загружен — используются встроенные принципы)'}, всего карточек ${know.cards.length}.`,
      `Новости (Tavily): ${kb.news?.lastRunAt ? `обновлены ${kb.news.lastRunAt.slice(0, 10)}, в кеше ${kb.news.items.length}` : 'ещё не собирались'}; раз в ${this.env.NEWS_EVERY_DAYS} дн.`,
      '',
      hist.length ? '<b>История</b>' : 'Истории пока нет.',
      ...hist.map((h) => `${h.at.slice(0, 10)} · ${label[h.event]} · ${esc(kb.topics[h.topicId]?.title.slice(0, 50) ?? h.note ?? h.topicId)}${h.angle ? ` · ${ANGLES[h.angle].label}` : ''}`),
    ].join('\n');
    await this.send(`📚 Резерв: неиспользованных ${st.unused} из ${st.total}${st.unused < this.env.RESERVE_MIN_UNUSED ? ' — пополнится в следующем цикле' : ''}. Использовано ${st.used}, отклонено ${st.rejected}.`, [[await this.d.store.detailsButton(det)]]);
  }

  private async showStats(): Promise<void> {
    const kb = this.d.kb.read();
    const a = analyzeOwn(kb, this.env.AUTOPILOT_MIN_SAMPLE);
    const recs = kb.recommendations.slice(-8);
    const det = [
      '<b>📈 Аналитика собственных публикаций</b>',
      `Роликов с характеристиками: ${Object.keys(kb.videos).length}; с данными площадок: ${a.videosWithData}.`,
      ...a.notes.map((n) => `• ${esc(n)}`),
      '',
      recs.length ? '<b>Рекомендации</b>' : 'Рекомендаций пока нет.',
      ...recs.map((r) => `${r.strength === 'stable' ? '✅' : '◽'} ${esc(r.text)}`),
      '',
      'Показываются только показатели, которые вернули API площадок. Выводы по одному ролику не делаются.',
    ].join('\n');
    await this.send(a.enough ? `📈 Роликов с данными: ${a.videosWithData}. Рекомендаций: ${recs.length}.` : `📈 Данных мало (${a.videosWithData} роликов): выводов нет, действует первоначальная стратегия.`, [[await this.d.store.detailsButton(det)]]);
  }

  private async showCosts(): Promise<void> {
    const st = this.snap();
    const sp = this.spentToday();
    const f = this.forecast();
    const runs = Object.values(st.autopilot?.runs ?? {}).filter((r) => r.startedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    const det = [
      '<b>💰 Расходы автопилота</b>',
      `Сегодня ${rubs(sp.today)} из ${this.env.BUDGET_DAILY_RUB} ₽ · месяц ${rubs(sp.month)} из ${this.env.BUDGET_MONTHLY_RUB} ₽ (все операции).`,
      '',
      '<b>Следующий цикл (прогноз)</b>',
      ...f.lines.map((l) => `${esc(l.label)}: ${rubs(l.rub)}`),
      `Итого ${rubs(f.budget.totalRub)}${f.unknown.length ? ` — цена неизвестна: ${f.unknown.map(esc).join('; ')}` : ''}.`,
      f.trendseeNote ? `Trendsee: ${esc(f.trendseeNote)}` : '',
      '',
      ...(runs.length ? ['<b>Прошлые циклы</b>', ...runs.map((r) => `${r.id}: ${rubs(this.runSpent(st, r))} из ${rubs(r.budget.totalRub)} · ${r.status}`)] : []),
    ]
      .filter((x) => x !== '')
      .join('\n');
    await this.send(`💰 Сегодня ${rubs(sp.today)} из ${this.env.BUDGET_DAILY_RUB} ₽ · месяц ${rubs(sp.month)} из ${this.env.BUDGET_MONTHLY_RUB} ₽. Следующий цикл ≈ ${rubs(f.budget.totalRub)}.`, [[await this.d.store.detailsButton(det)]]);
  }

  // ------------------------------------------------------------ обратная связь по публикациям

  /** Раз в час: метрики публикаций → база знаний → рекомендации → (только устойчивые) изменение стратегии с историей. */
  async feedbackSync(force = false): Promise<{ changed: number; strategyChanged: boolean }> {
    const kb0 = this.d.kb.read();
    const last = kb0.lastFeedbackAt ? Date.parse(kb0.lastFeedbackAt) : 0;
    if (!force && this.now().getTime() - last < 3_600_000) return { changed: 0, strategyChanged: false };
    const pubs = Object.values(this.snap().publications ?? {});
    let strategyChanged = false;
    let changed = 0;
    await this.d.kb.update((kb) => {
      changed = syncStats(kb, pubs);
      const a = analyzeOwn(kb, this.env.AUTOPILOT_MIN_SAMPLE);
      const at = this.now().toISOString();
      const old = new Map(kb.recommendations.map((r) => [`${r.dimension}:${r.value}:${r.action}`, r]));
      kb.recommendations = a.recommendations.map((r) => {
        const prev = old.get(`${r.dimension}:${r.value}:${r.action}`);
        kb.seq += 0;
        return { ...r, id: prev?.id ?? this.d.kb.nextId(kb, 'rc'), at: prev?.at ?? at, applied: prev?.applied };
      });
      const res = applyStable(kb.strategy, kb.recommendations.filter((r) => !r.applied), at);
      if (res.change) {
        kb.strategy = res.strategy;
        kb.strategyHistory.push(res.change);
        for (const r of kb.recommendations) if (r.strength === 'stable') r.applied = true;
        strategyChanged = true;
      }
      kb.lastFeedbackAt = at;
    });
    if (strategyChanged) {
      const s = this.d.kb.read().strategy;
      await this.send(`🧭 Стратегия обновлена до v${s.version} по устойчивым выводам. Подробности — в «Автопилот → Стратегия».`).catch(() => {});
    }
    return { changed, strategyChanged };
  }
}

export { valueLabel };
export type { Problem };
