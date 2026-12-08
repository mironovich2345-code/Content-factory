import type { AutonomyState } from './autonomy.js';
import type { StatPoint } from '../publish/queue.js';

/**
 * CF-05: автономный контент-завод. Общие типы базы знаний редакции, стратегии и запусков автопилота.
 * Принцип: ФАКТЫ (с источником и датой) и ГИПОТЕЗЫ ИИ хранятся раздельно и никогда не смешиваются в одном поле.
 */

export const CATEGORIES = ['practical', 'ai_mistakes', 'office', 'newsbreak', 'career'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  practical: 'практический совет',
  ai_mistakes: 'ошибки сотрудников при работе с ИИ',
  office: 'офисная ситуация',
  newsbreak: 'актуальный инфоповод',
  career: 'карьерная рекомендация',
};

/** Столпы редакционной матрицы (CF-05.1): из чего самостоятельно строится резерв тем без внешних трендов. */
export const PILLARS = ['employee_problems', 'work_situations', 'practical_ai', 'career_advice', 'automation_mistakes'] as const;
export type Pillar = (typeof PILLARS)[number];
export const PILLAR_LABEL: Record<Pillar, string> = {
  employee_problems: 'проблемы сотрудников',
  work_situations: 'рабочие ситуации',
  practical_ai: 'практическое применение ИИ',
  career_advice: 'карьерные рекомендации',
  automation_mistakes: 'ошибки при автоматизации',
};

export const HOOK_TYPES = ['question', 'number', 'contrast', 'address', 'negation', 'story', 'claim', 'other'] as const;
export type HookType = (typeof HOOK_TYPES)[number];
export const HOOK_LABEL: Record<HookType, string> = {
  question: 'вопрос',
  number: 'число',
  contrast: 'контраст',
  address: 'обращение к зрителю',
  negation: 'отрицание / запрет',
  story: 'мини-история',
  claim: 'утверждение',
  other: 'другое',
};

/** Слот эксперимента: 70 % проверенные форматы, 20 % новые варианты, 10 % эксперименты. */
export type Slot = 'proven' | 'variant' | 'experiment';
export const SLOT_LABEL: Record<Slot, string> = { proven: 'проверенный формат', variant: 'новый вариант', experiment: 'эксперимент' };
export const MIX: Record<Slot, number> = { proven: 0.7, variant: 0.2, experiment: 0.1 };

export interface Fact {
  text: string;
  /** Откуда взято: URL источника или «trendsee:<дата>». */
  source: string;
  at: string;
}
export interface Hypothesis {
  text: string;
  /** На какие факты опирается (ключи или краткие ссылки). Пусто — чистое предположение. */
  basis: string[];
  at: string;
}

export type AngleId = 'situation' | 'mistake' | 'steps' | 'myth' | 'before_after';
export interface TopicAngle {
  id: AngleId;
  /** Короткое указание сценаристу: какой именно смысл раскрывает этот сценарий. */
  brief: string;
  status: 'unused' | 'planned' | 'used' | 'rejected';
  scriptId?: string;
  usedAt?: string;
  note?: string;
}

export interface KbTopic {
  id: string;
  problemId?: string;
  title: string;
  category: Category;
  direction: 'pains' | 'agenda';
  audience: string;
  /** Предполагаемый хук — гипотеза. */
  hook: string;
  hookType: HookType;
  /** Предполагаемый формат подачи — гипотеза. */
  format: string;
  /** Аргументы выбора: только на фактах. */
  arguments: string[];
  /** Оценка потенциала, 0–100. */
  potential: number;
  facts: Fact[];
  hypotheses: Hypothesis[];
  sources: { url: string; title: string; date: string }[];
  /** Связь с обучением (без названия продукта в роликах) — гипотеза. */
  productLink: string;
  trendSignals: string[];
  status: 'candidate' | 'selected' | 'produced' | 'rejected';
  /** CF-05.1: откуда тема — внешний инфоповод (Tavily) или собственный резерв (матрица + знания AI Career). */
  origin?: 'news' | 'reserve';
  pillar?: Pillar;
  /** Конкретная рабочая ситуация (для резерва; гипотетическая подаётся как «допустим / представь»). */
  situation?: string;
  /** Практический вывод, который получит зритель. */
  takeaway?: string;
  angles?: TopicAngle[];
  /** Карточки знаний, на которые опирается тема. */
  knowledgeRefs?: string[];
  lastUsedAt?: string;
  strategyVersion: number;
  runId?: string;
  slot?: Slot;
  createdAt: string;
  updatedAt: string;
}

export interface CompetitorFacts {
  n: number;
  authors: number;
  period: { from: string; to: string } | null;
  views: { median: number; p75: number; max: number } | null;
  engagementRate: { median: number } | null;
  duration: { median: number | null; buckets: { label: string; n: number; medianViews: number | null }[] };
  hooks: { type: HookType; n: number; medianViews: number | null }[];
  formats: { format: string; n: number; medianViews: number | null }[];
  topTerms: { term: string; n: number }[];
  topVideos: { author: string; url?: string; views: number; engagementRate: number | null; durationSec: number | null; hookType: HookType | null }[];
  /** Чего в данных нет — анализ не додумывает. */
  limitations: string[];
}

export interface CompetitorSnapshot {
  id: string;
  at: string;
  source: 'api' | 'import';
  facts: CompetitorFacts;
}

export interface Strategy {
  version: number;
  createdAt: string;
  categoryWeights: Record<Category, number>;
  /** Накопленные доли слотов 70/20/10 между циклами (чтобы за несколько циклов пропорция выдерживалась точно). */
  allocDebt: Record<Slot, number>;
  provenHookTypes: HookType[];
  provenFormats: string[];
  notes: string[];
}

export interface StrategyChange {
  at: string;
  from: number;
  to: number;
  reason: string;
  evidence: string[];
  auto: boolean;
}

export interface VideoTraits {
  topic: string;
  category: Category;
  hookType: HookType;
  hook: string;
  durationSec: number;
  visualFormat: string;
  cta: string;
  strategyVersion: number;
  slot: Slot | 'manual';
  look: string;
}

export type MetricMap = Record<string, number>;
export interface VideoRecord {
  projectId: string;
  runId?: string;
  topicId?: string;
  traits: VideoTraits;
  /** Метрики по площадкам и точкам (24 ч / 72 ч / 7 дней) — только то, что вернул API. */
  stats: Partial<Record<'youtube' | 'instagram', Partial<Record<StatPoint, MetricMap>>>>;
  publishedAt?: string;
}

export interface Recommendation {
  id: string;
  at: string;
  dimension: 'category' | 'hookType' | 'duration' | 'visualFormat' | 'cta' | 'slot';
  value: string;
  action: 'increase' | 'decrease';
  /** preliminary — предварительно (мало данных), stable — устойчиво (достаточно роликов и согласие нескольких точек). */
  strength: 'preliminary' | 'stable';
  ratio: number;
  n: number;
  text: string;
  applied?: boolean;
}

export interface ReserveEvent {
  at: string;
  topicId: string;
  event: 'created' | 'planned' | 'used' | 'released' | 'rejected' | 'angle_rejected';
  runId?: string;
  angle?: AngleId;
  note?: string;
}

export interface NewsItem {
  url: string;
  title: string;
  date: string;
  content: string;
  at: string;
}

/** Кеш новостных исследований (Tavily): запрос не повторяется, пока кеш свеж; факты проверяются по кешу. */
export interface NewsCache {
  lastRunAt?: string;
  items: NewsItem[];
}

export interface KbFile {
  schema: 1;
  seq: number;
  topics: Record<string, KbTopic>;
  snapshots: Record<string, CompetitorSnapshot>;
  strategy: Strategy;
  strategyHistory: StrategyChange[];
  videos: Record<string, VideoRecord>;
  recommendations: Recommendation[];
  /** CF-05.1: история резерва тем (создана / запланирована / использована / отклонена). */
  reserveHistory?: ReserveEvent[];
  news?: NewsCache;
  /** Когда последний раз выполнялся разбор собственных публикаций. */
  lastFeedbackAt?: string;
}

export type RunStage = 'intake' | 'research' | 'analyze' | 'reserve' | 'select' | 'scripts' | 'produce' | 'finish';
export const STAGE_LABEL_RU: Record<RunStage, string> = {
  intake: 'приём сценариев из очереди',
  research: 'исследование',
  analyze: 'анализ',
  reserve: 'резерв тем',
  select: 'выбор тем',
  scripts: 'сценарии',
  produce: 'производство',
  finish: 'итог',
};

export type RunStatus = 'proposed' | 'running' | 'interrupted' | 'waiting_budget' | 'stopped' | 'done' | 'failed' | 'declined';

export interface RunBudget {
  /** Максимальная согласуемая сумма цикла (потолок): ожидаемая стоимость + резерв на исправления. */
  totalRub: number;
  /** Ожидаемая стоимость цикла: только операции, которые реально будут выполнены (верхняя граница токенов), без резерва на исправления. */
  expectedRub?: number;
  researchRub: number;
  trendseeRub: number;
  annotateRub: number;
  /** Пополнение резерва тем (если неиспользованных меньше порога). */
  refillRub: number;
  scriptsRub: number;
  voiceRub: number;
  qcRub: number;
  reworkReserveRub: number;
  /** Часть общей суммы, которой управляет BudgetMeter (поиск + ИИ-запросы); озвучка — потолки задач рендера. */
  meterRub: number;
}

export interface RunItem {
  projectId: string;
  topicId: string;
  title: string;
  category: Category;
  slot: Slot;
  reworks: number;
  /** CF-08: сколько автоповторов после технического сбоя уже сделано. */
  techRetries?: number;
  /** CF-06.3: ролик заблокирован после доработок — нужна замена другим сценарием. */
  needsReplacement?: boolean;
  state: 'queued' | 'rendering' | 'ready' | 'blocked' | 'failed';
  verdict?: string;
  note?: string;
}

export interface AutopilotRun {
  id: string;
  token: string;
  status: RunStatus;
  stage: RunStage;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  proposalId?: string;
  budget: RunBudget;
  count: number;
  strategyVersion: number;
  limitations: string[];
  trendsee?: { state: string; source: string; reason?: string; n: number; costRub: number };
  /** Темы, выбранные редактором (до появления проектов). */
  selected: { topicId: string; problemId: string; category: Category; slot: Slot; title: string; angle?: AngleId; origin?: 'news' | 'reserve' }[];
  scriptIds: string[];
  items: Record<string, RunItem>;
  /** Этап, в котором выполняется платный запрос: при перезапуске такой этап автоматически не повторяется. */
  inFlight?: RunStage;
  scriptRequest?: { ledgerId: string; problemIds: string[] };
  done: Partial<Record<RunStage, boolean>>;
  /** Не продолжать до (дневной лимит). */
  notBefore?: string;
  waitReason?: string;
  error?: string;
  messageId?: number;
  /** CF-06.4: основание автоматического запуска (не ручное одобрение владельца). */
  /** CF-06.3: цикл-замена заблокированных роликов родительского цикла (один раунд). */
  replaces?: string;
  replacedBy?: string;
  /** CF-07: цикл производит из очереди внешних сценариев (id сценариев очереди, взятых в цикл). */
  source?: 'queue' | 'editorial';
  queueIds?: string[];
  autoStart?: { basis: 'owner-policy'; policyVersion: number; approvedAt: string; mode: string; startedAt: string };
  /** Последнее изменение состояния цикла (для контроля зависания). */
  heartbeatAt?: string;
  /** Срез анализа конкурентов (kb.snapshots), полученный в этом цикле. */
  snapshotId?: string;
  /** Темы, сценарий по которым не прошёл проверку (не повторяются). */
  failedProblems?: string[];
  log: string[];
}

export interface AutopilotState {
  seq: number;
  /** Дата (МСК) последнего предложения цикла по расписанию. */
  lastScheduledDate?: string;
  /** Настройки из Mini App (не секреты и не лимиты): роликов в цикле и время ежедневного предложения (ЧЧ:ММ МСК). */
  settings?: { videos?: number; scheduleTime?: string };
  /** CF-06.4: режим автономности (по умолчанию ручной). */
  autonomy?: AutonomyState;
  runs: Record<string, AutopilotRun>;
}

export function emptyStrategy(now: string): Strategy {
  return {
    version: 1,
    createdAt: now,
    categoryWeights: { practical: 1, ai_mistakes: 0.95, office: 0.9, newsbreak: 0.9, career: 0.85 },
    allocDebt: { proven: 0, variant: 0, experiment: 0 },
    provenHookTypes: ['question', 'claim', 'address'],
    provenFormats: ['presenter+infographic+instruction'],
    notes: ['Первоначальная редакционная стратегия: статистики собственных публикаций ещё нет.'],
  };
}
