import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import type { GenerateOptions } from '../adapters/openai.js';
import { modelFor } from '../adapters/openaiModels.js';
import { estimateOpenAiRub, estimateTavilyRub } from '../adapters/pricing.js';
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
import { expertEnv, expertForecastRub, generateBatch, libraryCostEstimate, type PlanItem, revalidate, batchCostEstimate } from '../editorial/library.js';
import { BudgetCeilingError, BudgetMeter, newJobBudget, remainingRub } from '../editorial/meter.js';
import { cycleQueries, mergeProblems, researchCostEstimate, runResearch } from '../editorial/research.js';
import { zoned } from '../editorial/schedule.js';
import { emptyEditorial, type EditorialState, type LibraryScript, type Problem } from '../editorial/types.js';
import { voicingForecast, type VoicingDeps } from '../production/voicing.js';
import { qcForecast } from '../qc/providers.js';
import type { QcReport } from '../qc/types.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import { analyzeCompetitors, classifyHook, factsDigest, guardHypotheses } from './analyzer.js';
import { composeAllCaptions, platformCta } from './cta.js';
import { analyzeOwn, applyStable, syncStats, valueLabel } from './feedback.js';
import type { KnowledgeBase } from './kb.js';
import { allocateSlots, type Candidate, categorize, selectTopics, slotDirective } from './strategy.js';
import type { TrendseeClient } from './trendsee.js';
import { type AutopilotRun, type Category, CATEGORY_LABEL, type KbTopic, type RunBudget, type RunItem, type RunStage, SLOT_LABEL, STAGE_LABEL_RU, type Slot, type VideoTraits, HOOK_LABEL } from './types.js';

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
  search?: (o: TavilySearchOptions) => Promise<TavilyResult[]>;
  generate?: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
  speechkit?: VoicingDeps['speechkit'];
  trendsee?: TrendseeClient;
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

  /** Стоимость полного цикла по статьям (включая Trendsee). Неизвестная цена → статья в unknown, запуск блокируется. */
  forecast(count = this.env.AUTOPILOT_VIDEOS): Forecast {
    const env = this.env;
    const unknown: string[] = [];
    const must = (label: string, v: number): number => {
      if (!Number.isFinite(v)) {
        unknown.push(label);
        return 0;
      }
      return v;
    };
    const research = must('исследование (тарифы Tavily/OpenAI)', researchCostEstimate(env, cycleQueries(env).length).totalRub);
    const tr = this.d.trendsee?.forecastRub() ?? { rub: 0, mode: 'none' as const, note: 'Trendsee не подключён' };
    const annotate = must('анализ и выбор тем (тариф OpenAI)', estimateOpenAiRub(env, ANNOTATE_INSTRUCTIONS + 'x'.repeat(12 * 600 + 2500), 3000, modelFor(env, 'research')));
    const scripts = must('сценарии (тариф OpenAI)', libraryCostEstimate(expertEnv(env), count).totalRub);
    const ref = loadEpisode('ai-more-work');
    const voiceOne = this.d.speechkit ? must('озвучка (тариф SpeechKit)', expertForecastRub(env, ref)) : (unknown.push('озвучка не настроена (SpeechKit)'), 0);
    const qcOne = qcForecast(env, 60);
    for (const u of qcOne.unknown) unknown.push(`ИИ-проверка: ${u}`);
    const voice = voiceOne * count;
    const qc = qcOne.rub * count;
    const rework = env.AUTOPILOT_AUTO_REWORK ? voiceOne + qcOne.rub : 0;
    const meterRub = research + tr.rub + annotate + scripts;
    const total = meterRub + voice + qc + rework;
    return {
      budget: { totalRub: round2(total), researchRub: round2(research), trendseeRub: round2(tr.rub), annotateRub: round2(annotate), scriptsRub: round2(scripts), voiceRub: round2(voice), qcRub: round2(qc), reworkReserveRub: round2(rework), meterRub: round2(meterRub) },
      unknown,
      trendseeNote: tr.note,
      lines: [
        { label: 'Исследование (Tavily + OpenAI)', rub: research },
        { label: 'Trendsee (анализ конкурентов)', rub: tr.rub },
        { label: 'Анализ и выбор тем (OpenAI)', rub: annotate },
        { label: `Сценарии ×${count} (OpenAI)`, rub: scripts },
        { label: `Озвучка ×${count} (SpeechKit)`, rub: voice },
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
      [{ text: '📈 Аналитика', callback_data: 'ap|stats' }, { text: '💰 Расходы', callback_data: 'ap|costs' }],
    ];
    if (run && ACTIVE.includes(run.status)) kb.push([{ text: '⏹ Остановить', callback_data: `ap|stop|${run.id}|${run.token}` }]);
    return { text, keyboard: kb, details: this.helpText() };
  }

  private helpText(): string {
    return [
      '<b>🤖 Автопилот</b>',
      'Один запуск → четыре разных готовых ролика с описаниями: исследование → анализ → выбор тем → сценарии → озвучка (Василий) → рендер (Геннадий 3.1, образ по настройке) → контроль качества.',
      'Подтверждается один раз — общий бюджет цикла. Дальше промежуточных подтверждений нет.',
      'Критический дефект блокирует публикацию; допускается одна автоматическая доработка ролика в рамках бюджета.',
      'Публикация выключена до вашего отдельного разрешения. Ручной режим работает как раньше.',
    ].join('\n');
  }

  private currentRun(st: BotState): AutopilotRun | undefined {
    const runs = Object.values(st.autopilot?.runs ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return runs.find((r) => ACTIVE.includes(r.status) || r.status === 'proposed') ?? runs[0];
  }

  private statusLine(r: AutopilotRun, st: BotState): string {
    const ready = Object.values(r.items).filter((i) => i.state === 'ready').length;
    const label: Record<AutopilotRun['status'], string> = { proposed: 'ждёт подтверждения', running: `этап «${STAGE_LABEL_RU[r.stage]}»`, interrupted: 'прерван перезапуском — нужно «Продолжить»', waiting_budget: `ожидает бюджет${r.waitReason ? `: ${r.waitReason}` : ''}`, stopped: 'остановлен', done: 'завершён', failed: 'не удался', declined: 'отменён' };
    return `${label[r.status]}${Object.keys(r.items).length ? ` · готово ${ready} из ${Object.keys(r.items).length}` : ''}${r.status === 'running' || r.status === 'done' ? ` · ${rubs(this.runSpent(st, r))}` : ''}`;
  }

  /** Расходы цикла: поиск и ИИ-запросы (потолок задания) + озвучка и проверка (задачи рендера). */
  runSpent(st: BotState, r: AutopilotRun): number {
    const meter = r.proposalId ? (st.editorial?.proposals[r.proposalId]?.budget?.spentRub ?? 0) : 0;
    const jobs = Object.values(st.jobs).filter((j) => j.kind === 'render' && j.params?.autopilotRun === r.id).reduce((a, j) => a + (j.spentRub ?? 0), 0);
    return round2(meter + jobs);
  }

  /** Предложение цикла: стоимость до запуска, одно подтверждение общего бюджета. */
  async propose(): Promise<void> {
    const st0 = this.snap();
    const active = Object.values(st0.autopilot?.runs ?? {}).find((r) => ACTIVE.includes(r.status));
    if (active) {
      await this.send(`🤖 Цикл ${active.id} уже идёт: ${this.statusLine(active, st0)}.`, [[{ text: '📊 Состояние', callback_data: 'ap|status' }]]);
      return;
    }
    const f = this.forecast();
    const sp = this.spentToday();
    if (f.unknown.length) {
      await this.send('⛔ Цена неизвестна — запуск заблокирован. Неизвестная цена не считается нулевой.', [[await this.d.store.detailsButton(`Не заданы: ${f.unknown.map(esc).join('; ')}.\nЗадайте тарифы (OPENAI_PRICES, TAVILY_PRICE_USD_PER_CREDIT, USD_RUB_RATE) и озвучку.`)]]);
      return;
    }
    const block = this.guard().precheckTotal(f.budget.totalRub, true);
    const detail = [
      '<b>🤖 Цикл автопилота: стоимость</b>',
      ...f.lines.map((l) => `${esc(l.label)}: ${rubs(l.rub)}`),
      `<b>Итого: ${rubs(f.budget.totalRub)}</b>`,
      '',
      f.trendseeNote ? `Trendsee: ${esc(f.trendseeNote)}` : '',
      `Лимиты: ${this.env.BUDGET_PER_OPERATION_RUB} ₽ / запрос, ${this.env.BUDGET_DAILY_RUB} ₽ / день (сегодня потрачено ${rubs(sp.today)}), ${this.env.BUDGET_MONTHLY_RUB} ₽ / месяц (потрачено ${rubs(sp.month)}).`,
      'Подтверждается один раз — общая сумма. Сверх неё платные запросы не выполняются; остаток возвращается неизрасходованным.',
      block ? `Причина блокировки: ${esc(block)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    if (block) {
      await this.send(`⛔ Цикл ≈ ${rubs(f.budget.totalRub)}: сейчас нельзя — ${esc(block)}.`, [[await this.d.store.detailsButton(detail)]]);
      return;
    }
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
      const r: AutopilotRun = { id, token: Math.random().toString(36).slice(2, 10), status: 'proposed', stage: 'research', createdAt: this.now().toISOString(), proposalId: prop.id, budget: f.budget, count: this.env.AUTOPILOT_VIDEOS, strategyVersion: this.d.kb.read().strategy.version, limitations: [], selected: [], scriptIds: [], items: {}, done: {}, log: [] };
      a.runs[id] = r;
      return structuredClone(r);
    });
    await this.send(`🤖 Цикл на ${run.count} ролика ≈ ${rubs(f.budget.totalRub)} — одно подтверждение.\nСегодня потрачено ${rubs(sp.today)} из ${this.env.BUDGET_DAILY_RUB} ₽.`, [
      [{ text: `▶️ Запустить за ≈ ${rubs(f.budget.totalRub)}`, callback_data: `ap|go|${run.id}|${run.token}` }, { text: 'Отмена', callback_data: `ap|no|${run.id}|${run.token}` }],
      [await this.d.store.detailsButton(detail)],
    ]);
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
        const res = await this.d.store.tx((s) => {
          const r = ap(s).runs[id];
          if (!r || r.token !== token || r.status !== 'proposed') return { error: 'Уже обработано' as const };
          r.token = Math.random().toString(36).slice(2, 10);
          const prop = ed(s).proposals[r.proposalId!];
          if (op === 'no') {
            r.status = 'declined';
            if (prop) prop.status = 'declined';
            return { ok: true as const };
          }
          // защита от второго цикла при повторном нажатии из другого сообщения
          if (Object.values(ap(s).runs).some((x) => x.id !== r.id && ACTIVE.includes(x.status))) return { error: 'Другой цикл уже идёт' as const };
          r.status = 'running';
          r.startedAt = this.now().toISOString();
          if (prop) {
            prop.status = 'approved';
            prop.budget = newJobBudget(r.budget.meterRub);
          }
          return { ok: true as const };
        });
        if ('error' in res) return void (await answer(res.error));
        await answer(op === 'go' ? 'Запущено' : 'Отменено');
        await this.d.messenger.clearButtons(chat, q.message!.message_id);
        if (op === 'go') {
          await this.live(id, true);
          void this.tick();
        }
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

  private async stop(q: TgCallbackQuery, id: string, token: string): Promise<void> {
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
    if (!res) return void (await this.d.messenger.answerCallback(q.id, 'Уже остановлен или кнопка устарела'));
    await this.d.messenger.answerCallback(q.id, 'Остановлено');
    await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
    const st = this.snap();
    await this.send(`⏹ Цикл ${id} остановлен. Уже потрачено ${rubs(this.runSpent(st, st.autopilot!.runs[id]!))}; готовое сохранено.${res.cancelled ? ` Отменено рендеров: ${res.cancelled}.` : ''}`);
  }

  private async resume(q: TgCallbackQuery, id: string, token: string): Promise<void> {
    const res = await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (!r || r.token !== token || (r.status !== 'interrupted' && r.status !== 'waiting_budget')) return undefined;
      // прерванный платный этап повторно не выполняется (повтор мог бы заплатить дважды): отмечается пропущенным
      if (r.inFlight && (r.inFlight === 'research' || r.inFlight === 'analyze')) {
        r.done[r.inFlight] = true;
        r.stage = r.inFlight === 'research' ? 'analyze' : 'select';
        r.limitations.push(`этап «${STAGE_LABEL_RU[r.inFlight]}» прерван перезапуском и пропущен (повтор запроса мог бы оплатиться дважды); использованы ранее сохранённые данные`);
      }
      delete r.inFlight;
      delete r.notBefore;
      delete r.waitReason;
      r.status = 'running';
      r.token = Math.random().toString(36).slice(2, 10);
      return true;
    });
    if (!res) return void (await this.d.messenger.answerCallback(q.id, 'Кнопка устарела'));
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
          r.status = 'interrupted';
          r.token = Math.random().toString(36).slice(2, 10);
          r.log.push(`${this.now().toISOString()}: перезапуск во время этапа «${STAGE_LABEL_RU[r.inFlight]}»`);
          interrupted.push(r.id);
        } else resumed.push(r.id);
      }
      return { interrupted, resumed };
    });
    for (const id of out.interrupted) {
      const r = this.snap().autopilot!.runs[id]!;
      await this.send(`⚠️ Сервер перезапускался во время этапа «${STAGE_LABEL_RU[r.inFlight!]}» цикла ${id}. Повторной оплаты не было.`, [[{ text: '▶️ Продолжить', callback_data: `ap|resume|${id}|${r.token}` }, { text: '⏹ Остановить', callback_data: `ap|stop|${id}|${r.token}` }]]).catch(() => {});
    }
    if (out.resumed.length) void this.tick();
    return out;
  }

  // ------------------------------------------------------------ конвейер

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
            delete x.notBefore;
            delete x.waitReason;
          }
        });
        r = this.snap().autopilot!.runs[r.id]!;
      }
      if (r.status !== 'running') continue;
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
        await this.live(r.id, false);
        await this.send(`⚠️ Цикл ${r.id} остановлен ошибкой: ${esc(msg.slice(0, 120))}. Готовое сохранено.`).catch(() => {});
      }
    }
    await this.feedbackSync().catch((e: unknown) => this.log(`обратная связь: ${redact(String((e as Error).message))}`));
  }

  private async setRun(id: string, fn: (r: AutopilotRun) => void): Promise<void> {
    await this.d.store.tx((s) => {
      const r = ap(s).runs[id];
      if (r) fn(r);
    });
  }

  private async advance(id: string): Promise<void> {
    for (;;) {
      const r = this.snap().autopilot!.runs[id]!;
      if (r.status !== 'running') return;
      const before = `${r.stage}:${Object.values(r.items).map((i) => i.state).join()}`;
      try {
        switch (r.stage) {
          case 'research':
            await this.stageResearch(r);
            break;
          case 'analyze':
            await this.stageAnalyze(r);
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

  private meter(r: AutopilotRun): BudgetMeter {
    return new BudgetMeter(this.d.store, r.proposalId!);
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
        const est = estimateOpenAiRub(env, o.instructions + o.input, o.maxOutputTokens ?? env.OPENAI_MAX_OUTPUT_TOKENS, modelFor(env, o.task));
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

  // ------------------------------------------------------------ этап 1: исследование

  private async stageResearch(r: AutopilotRun): Promise<void> {
    const limits: string[] = [];
    const today = zoned(this.now(), this.env.EDITORIAL_TIMEZONE).date;
    await this.flight(r.id, 'research');

    // Trendsee: недоступность не останавливает цикл, а явно фиксируется в ограничениях
    let snapshotId: string | undefined;
    let trendsee: AutopilotRun['trendsee'];
    if (this.d.trendsee) {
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
      } else limits.push(`Анализ конкурентов недоступен — ${st.reason ?? st.state}. Цикл продолжен по Tavily и первоначальной стратегии.`);
    } else limits.push('Анализ конкурентов (Trendsee) не подключён — цикл продолжен по Tavily и первоначальной стратегии.');

    // Tavily: проблемы сотрудников и актуальные инфоповоды
    try {
      const known = Object.values(this.snap().editorial?.problems ?? {}).filter((p) => p.origin !== 'demo');
      const m = this.metered(r);
      const run = await runResearch({ env: this.env, search: m.search, generate: m.generate, log: this.log, queries: cycleQueries(this.env) }, known, today);
      await this.d.store.tx((s) => {
        const mg = mergeProblems(ed(s), run.problems, { week: today, origin: 'research', now: this.now().toISOString() }, this.env.RESEARCH_POOL_SIZE, this.env.EDITORIAL_AGENDA_SHARE);
        this.log(`автопилот ${r.id}: исследование — материалов ${run.found}, новых тем ${mg.added}, объединено ${mg.merged}`);
      });
      for (const e of run.errors) limits.push(e);
      if (!run.found) limits.push('Tavily не дал свежих материалов — использованы ранее сохранённые темы.');
    } catch (e) {
      if (e instanceof BudgetCeilingError) limits.push(`исследование остановлено: ${e.message.slice(0, 100)} — использованы ранее сохранённые темы`);
      else if (e instanceof BudgetError) throw e;
      else limits.push(`исследование Tavily недоступно: ${redact(String((e as Error).message)).slice(0, 100)} — использованы ранее сохранённые темы`);
    }
    await this.advanceTo(r.id, 'research', 'analyze', (x) => {
      x.limitations.push(...limits);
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
      .slice(0, 12);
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
        const out = await m.generate({ instructions: ANNOTATE_INSTRUCTIONS, input, allowPaid: true, jsonSchema: { name: 'annotations', schema: AnnotateJson as unknown as Record<string, unknown> }, maxOutputTokens: 3000, operation: 'autopilot.annotate', task: 'research' });
        const parsed = JSON.parse(out.text) as { items?: Annotation[] };
        ann = new Map((parsed.items ?? []).filter((i) => fresh.some((p) => p.id === i.problemId)).map((i) => [i.problemId, i]));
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
    await this.advanceTo(r.id, 'analyze', 'select', (x) => void x.limitations.push(...limits));
  }

  // ------------------------------------------------------------ этап 3: выбор тем

  private async stageSelect(r: AutopilotRun): Promise<void> {
    const kb = this.d.kb.read();
    const st = this.snap();
    const used = new Set(Object.values(st.editorial?.scripts ?? {}).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => s.problemId));
    const cands: Candidate[] = Object.values(kb.topics)
      .filter((t) => t.status === 'candidate' && t.problemId && st.editorial?.problems[t.problemId]?.status === 'new' && !used.has(t.problemId))
      .map((t) => ({ topic: t, problemScore: st.editorial!.problems[t.problemId!]!.score }));
    const recent = Object.values(kb.videos).slice(-8).map((v) => v.traits.category);
    const sel = selectTopics(cands, r.count, kb.strategy, recent);
    if (!sel.chosen.length) {
      await this.setRun(r.id, (x) => {
        x.status = 'failed';
        x.error = 'нет подходящих тем: пул пуст — нужно исследование';
        x.finishedAt = this.now().toISOString();
        x.limitations.push(...sel.notes);
      });
      await this.live(r.id, false);
      await this.send('⚠️ Тем для производства нет: исследование не дало подтверждённых проблем. Деньги на сценарии и озвучку не тратились.');
      return;
    }
    const { slots, debt } = allocateSlots(kb.strategy, sel.chosen.length);
    const chosen = sel.chosen.map((c, i) => ({ c, slot: slots[i]! }));
    await this.d.kb.update((k) => {
      k.strategy.allocDebt = debt;
      for (const { c, slot } of chosen) {
        const t = k.topics[c.topic.id]!;
        t.status = 'selected';
        t.slot = slot;
        t.runId = r.id;
        t.updatedAt = this.now().toISOString();
      }
    });
    await this.advanceTo(r.id, 'select', 'scripts', (x) => {
      x.selected = chosen.map(({ c, slot }) => ({ topicId: c.topic.id, problemId: c.topic.problemId!, category: c.topic.category, slot, title: c.topic.title }));
      x.limitations.push(...sel.notes);
    });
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
      const kb = this.d.kb.read();
      const have = scriptedProblems();
      const pending = cur.selected.filter((s) => !have.has(s.problemId) && !cur.failedProblems?.includes(s.problemId));
      if (!pending.length) break;
      const items: PlanItem[] = pending.map((s) => {
        const t = kb.topics[s.topicId]!;
        return { problemId: s.problemId, angle: 'main' as const, directive: `${slotDirective(s.slot, strategy, t)}${t.hook ? ` Предполагаемый хук редактора (гипотеза, можно улучшить): «${t.hook}».` : ''}` };
      });
      const batch = Math.max(1, this.env.LIBRARY_BATCH);
      for (let i = 0; i < items.length; i += batch) {
        const chunk = items.slice(i, i + batch);
        const est = batchCostEstimate(genEnv, chunk.length);
        const left = remainingRub(this.snap().editorial!.proposals[r.proposalId!]!.budget!);
        if (est > left + 1e-9) {
          limits.push(`сценарии: согласованная сумма исчерпана (осталось ${left.toFixed(2)} ₽ при оценке запроса ${est.toFixed(2)} ₽) — цикл продолжен с готовыми`);
          round = 99;
          break;
        }
        const block = this.guard().precheckTotal(est, true);
        if (block) throw new BudgetError(block);
        const ids = await this.d.store.tx((s) => chunk.map(() => `ls${++ed(s).seq}`));
        await this.flight(r.id, 'scripts');
        let res: Awaited<ReturnType<typeof generateBatch>>;
        try {
          res = await generateBatch({ env: genEnv, generate: m.generate }, this.snap().editorial!, chunk, (k) => ids[k]!, {});
        } catch (e) {
          if (e instanceof BudgetCeilingError) {
            limits.push(`сценарии: ${e.message.slice(0, 100)}`);
            round = 99;
            break;
          }
          throw e;
        }
        await this.d.store.tx((s) => {
          const x = ed(s);
          res.results.forEach((rr, k) => {
            const sel = ap(s).runs[r.id]!.selected.find((q) => q.problemId === rr.item.problemId)!;
            if (!rr.storyboard) {
              const run = ap(s).runs[r.id]!;
              const fp = (run.failedProblems ??= []);
              fp.push(rr.item.problemId);
              run.log.push(`сценарий для «${sel.title.slice(0, 40)}» отклонён проверкой: ${rr.errors.slice(0, 1).join('; ').slice(0, 120)}`);
              return;
            }
            const id = ids[k]!;
            const val = revalidate(genEnv, rr, id, 1);
            const version = val.version!;
            const caps = composeAllCaptions(this.env, version.descriptions);
            if (caps.errors.length) {
              const run = ap(s).runs[r.id]!;
              (run.failedProblems ??= []).push(rr.item.problemId);
              run.log.push(`описания «${sel.title.slice(0, 40)}» не прошли проверку: ${caps.errors[0]!.slice(0, 100)}`);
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
            proj.autopilot = { runId: r.id, topicId: sel.topicId, slot: sel.slot, traits: this.traitsOf(version.episode!, version.storyboard.hook, topic, sel.slot, strategy.version), captions: caps.captions, reworks: 0 };
            const run = ap(s).runs[r.id]!;
            run.scriptIds.push(id);
            run.items[proj.id] = { projectId: proj.id, topicId: sel.topicId, title: proj.title, category: sel.category, slot: sel.slot, reworks: 0, state: 'queued' };
          });
        });
        await this.flight(r.id, undefined);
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
      await this.live(r.id, false);
      await this.send(`⚠️ Цикл ${r.id}: ни один сценарий не прошёл проверку. Озвучка не запускалась.`);
      return;
    }
    await this.advanceTo(r.id, 'scripts', 'produce', (x) => void x.limitations.push(...limits));
  }

  /** Запасные темы вместо отклонённых сценариев. */
  private async reserveTopics(runId: string, n: number): Promise<number> {
    const kb = this.d.kb.read();
    const st = this.snap();
    const run = st.autopilot!.runs[runId]!;
    const taken = new Set(run.selected.map((s) => s.topicId));
    const used = new Set(Object.values(st.editorial?.scripts ?? {}).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => s.problemId));
    const pool: Candidate[] = Object.values(kb.topics)
      .filter((t) => t.status === 'candidate' && !taken.has(t.id) && t.problemId && st.editorial?.problems[t.problemId]?.status === 'new' && !used.has(t.problemId))
      .map((t) => ({ topic: t, problemScore: st.editorial!.problems[t.problemId!]!.score }));
    const sel = selectTopics(pool, n, kb.strategy, []);
    if (!sel.chosen.length) return 0;
    await this.d.kb.update((k) => {
      for (const c of sel.chosen) {
        k.topics[c.topic.id]!.status = 'selected';
        k.topics[c.topic.id]!.slot = 'proven';
        k.topics[c.topic.id]!.runId = runId;
      }
    });
    await this.setRun(runId, (x) => void x.selected.push(...sel.chosen.map((c) => ({ topicId: c.topic.id, problemId: c.topic.problemId!, category: c.topic.category, slot: 'proven' as Slot, title: c.topic.title }))));
    return sel.chosen.length;
  }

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
      const qcPer = qcForecast(this.env, 60).rub;
      await this.d.store.tx((s) => {
        const jobs: string[] = [];
        for (const it of toQueue) {
          const p = s.projects[it.projectId]!;
          if (p.status !== 'script_approved') continue;
          const v = voicingForecast(this.env, p.versions[0]!.episode, this.d.speechkit!);
          const f = round2(v.rub + qcPer);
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
        await this.markItem(r.id, it.projectId, { state: 'failed', note: 'рендер не удался (повтор доступен вручную)' });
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

  private async markItem(runId: string, pid: string, patch: Partial<RunItem>): Promise<void> {
    await this.setRun(runId, (x) => void Object.assign(x.items[pid]!, patch));
  }

  /** Выдать ролик владельцу: после оценки автопилота разрешается обычная доставка. */
  private async release(pid: string): Promise<void> {
    await this.d.store.tx((s) => {
      const p = s.projects[pid];
      if (p?.autopilot) p.autopilot.released = true;
    });
    if (this.snap().projects[pid]?.video) await this.d.deliver?.(pid);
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
    const critical = (rep?.issues ?? []).filter((i) => i.severity === 'critical');
    const major = (rep?.issues ?? []).filter((i) => i.severity === 'major');
    const needsFix = verdict === 'blocked' || verdict === 'reject' || (verdict === 'rework' && major.length > 0);
    const fixable = !(rep?.issues ?? []).some((i) => (i.severity === 'critical' || i.severity === 'major') && i.area === 'script');
    if (needsFix && this.env.AUTOPILOT_AUTO_REWORK && it.reworks < 1 && fixable && (await this.rework(r, it, p))) return;
    if (verdict === 'blocked') {
      const reason = (critical[0]?.problem ?? 'критический дефект').slice(0, 160);
      await this.d.store.tx((s) => {
        const x = s.projects[p.id];
        if (x?.autopilot) x.autopilot.blocked = { reason, sha: p.video!.sha256 };
      });
      await this.markItem(r.id, p.id, { state: 'blocked', verdict, note: reason });
    } else {
      const note = qc?.error ? 'автопроверка не выполнена' : verdict === 'rework' || verdict === 'reject' ? 'замечания остались после доработки' : undefined;
      await this.markItem(r.id, p.id, { state: 'ready', verdict, ...(note ? { note } : {}) });
    }
    await this.release(p.id);
  }

  /** Автодоработка (максимум одна на ролик): новая сборка той же версии; озвучка из кеша бесплатна. */
  private async rework(r: AutopilotRun, it: RunItem, p: Project): Promise<boolean> {
    const f = (() => {
      const v = voicingForecast(this.env, p.versions[0]!.episode, this.d.speechkit!);
      return round2(v.rub + qcForecast(this.env, 60).rub);
    })();
    const st = this.snap();
    const reserveLeft = r.budget.reworkReserveRub - Object.values(st.jobs).filter((j) => j.params?.autopilotRun === r.id && j.params?.rework).reduce((a, j) => a + (j.approvedBudgetRub ?? 0), 0);
    if (f > reserveLeft + 1e-9) {
      this.log(`автопилот ${r.id}: доработка ${p.id} не выполнена — резерв ${reserveLeft.toFixed(2)} ₽ меньше ${f.toFixed(2)} ₽`);
      return false;
    }
    const prevFile = p.video!.file.replace(/\.mp4$/, `.prev${it.reworks + 1}.mp4`);
    copyFileSync(p.video!.file, prevFile);
    const ok = await this.d.store.tx((s) => {
      const x = s.projects[p.id];
      if (!x?.autopilot || x.status !== 'rendered') return false;
      x.autopilot.prevVideos = [...(x.autopilot.prevVideos ?? []), { file: prevFile, sha256: x.video!.sha256, verdict: x.video!.qc?.verdict }];
      x.autopilot.reworks += 1;
      this.d.store.transition(x, 'script_approved', `автодоработка ${r.id}: вердикт ${x.video!.qc?.verdict}`);
      for (const j of Object.values(s.jobs)) if (j.projectId === x.id && j.kind === 'render' && j.params?.autopilotRun === r.id && j.status === 'done') j.status = 'cancelled';
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: x.id, version: 1, scriptHash: x.approvedHash!, paid: f > 0, ...(f > 0 ? { approvedBudgetRub: f } : {}) });
      job.params = { voiced: 1, autopilotRun: r.id, rework: 1, ...(s.batches?.[`b${r.id}`] ? { batch: `b${r.id}` } : {}) };
      const b = s.batches?.[`b${r.id}`];
      if (b && !b.jobIds.includes(job.id)) b.jobIds.push(job.id);
      return true;
    });
    if (!ok) return false;
    await this.markItem(r.id, p.id, { state: 'rendering', reworks: it.reworks + 1, note: 'автодоработка' });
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
        if (t) {
          t.status = 'produced';
          t.updatedAt = this.now().toISOString();
        }
        if (p?.autopilot) kb.videos[p.id] = { projectId: p.id, runId: r.id, topicId: it.topicId, traits: { ...p.autopilot.traits, durationSec: p.video?.durationSec ? Math.round(p.video.durationSec * 10) / 10 : p.autopilot.traits.durationSec }, stats: kb.videos[p.id]?.stats ?? {} };
      }
    });
    await this.setRun(r.id, (x) => {
      x.status = 'done';
      x.finishedAt = this.now().toISOString();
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
    const items = Object.values(r.items);
    const parts = [
      `🤖 Цикл ${r.id}: ${this.statusLine(r, st)}`,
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
    const ok = videos.filter((p) => !p.autopilot!.blocked).length;
    const kb: InlineKeyboard = videos.map((p, i) => [{ text: `${p.autopilot!.blocked ? '⛔' : '📥'} ${i + 1}. ${p.title.slice(0, 28)}`, callback_data: `vg|${p.id}|${p.video!.sha256.slice(0, 12)}` }]);
    const det = videos
      .map((p, i) => {
        const a = p.autopilot!;
        return [`<b>${i + 1}. ${esc(p.title)}</b>${a.blocked ? ` — ⛔ ${esc(a.blocked.reason)} (публикация заблокирована)` : ''}`, `YouTube: ${esc(a.captions.youtube.title)} — ${esc(a.captions.youtube.caption.slice(0, 220))}`, `Instagram: ${esc(a.captions.instagram.caption.slice(0, 220))}`].join('\n');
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
