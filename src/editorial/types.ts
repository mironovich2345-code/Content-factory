import type { ExpertPlan } from '../expert/plan.js';
import type { ExpertScriptT } from '../expert/script.js';
import type { EpisodeT } from '../video/engine/schema.js';
import type { DescriptionSet } from './descriptions.js';
import type { Storyboard } from './storyboard.js';

/**
 * Данные редакции (CF-03.2). Хранятся в state.json бота на Volume (поле `editorial`), поэтому переживают
 * перезапуск и меняются в тех же атомарных транзакциях, что и мультфильмы.
 */

export interface Source {
  url: string;
  title: string;
  date: string;
  /**
   * Чем подтверждена дата (CF-04.1): published — дата публикации из ответа поиска; search-filter — ответ без даты,
   * но получен с фильтром «за неделю» (Tavily отдаёт published_date только для topic=news).
   */
  dateBasis?: 'published' | 'search-filter';
}

/** Проблема сотрудников из недельного исследования. */
export interface ProblemInput {
  title: string;
  description: string;
  audience: string;
  sources: Source[];
  /** Доказательства актуальности (цитаты, цифры, частота упоминаний). */
  evidence: string;
  /** Эмоциональный триггер. */
  trigger: string;
  /** Потенциал для юмора, 1–5. */
  humorPotential: number;
  /** Связь с AI Career (без названия продукта в роликах). */
  productLink: string;
  /** Оценка перспективности, 0–100. */
  score: number;
  /** Направление редакции (GENNADY 3.1): pains — боли сотрудников (по умолчанию), agenda — «Повестка». */
  direction?: 'pains' | 'agenda';
  /** Подтверждённые данные темы «Повестки». */
  agenda?: AgendaInfo;
}

export interface AgendaInfo {
  kind: 'founder_quote' | 'ai_news' | 'work_case';
  speaker?: string;
  /** Цитата дословно (проверено: встречается в тексте источника). */
  quote?: string;
  quoteUrl?: string;
  /** Что это значит для сотрудника. */
  employeeAngle: string;
  /** Источник из списка проверяемых изданий (иначе — подтверждён двумя сайтами). */
  trustedSource: boolean;
}

export type ProblemStatus = 'new' | 'scripted' | 'used' | 'archived';

export interface Problem extends ProblemInput {
  id: string;
  week: string;
  /** Нормализованный отпечаток для дедупликации. */
  fingerprint: string;
  status: ProblemStatus;
  origin: 'research' | 'demo' | 'reserve';
  createdAt: string;
}

/** Демо-данные отделены от реальных: не попадают в расписание, платную генерацию и публикацию. */
export const isDemoOrigin = (o: { origin?: string; source?: string }) => o.origin === 'demo' || o.source === 'demo';

export type ScriptStatus = 'ready' | 'invalid' | 'in_package' | 'approved' | 'rejected' | 'postponed';

export interface ScriptVersionE {
  v: number;
  /** sha256 канонического JSON (раскадровка + описания) — утверждение привязано к нему. */
  hash: string;
  storyboard: Storyboard;
  episode?: EpisodeT;
  /** GENNADY 3.0 (EDITORIAL_FORMAT=expert): редакторский план OpenAI и сценарий с визуальными инструкциями. */
  expertPlan?: ExpertPlan;
  expert?: ExpertScriptT;
  descriptions: DescriptionSet;
  validation: { ok: boolean; errors: string[]; warnings: string[] };
  source: 'openai' | 'owner' | 'demo';
  feedback?: string;
  createdAt: string;
}

export interface LibraryScript {
  id: string;
  problemId: string;
  week: string;
  /** Вариант одной темы (режим «четыре варианта») или дополнительный сценарий к сильной проблеме. */
  angle: 'main' | 'extra' | 'variant';
  status: ScriptStatus;
  versions: ScriptVersionE[];
  current: number;
  /** Прогноз расходов на производство (озвучка и пр.), ₽; NaN — не рассчитан (тариф неизвестен). */
  forecastRub: number;
  /** Демонстрационный сценарий (кнопка «демо-данные»): только для пробы интерфейса. */
  demo?: boolean;
  /** Мультфильм, созданный после утверждения. */
  projectId?: string;
  approvedHash?: string;
  /** CF-05: сценарий создан и авто-утверждён автопилотом (id цикла). */
  autopilotRun?: string;
  createdAt: string;
}

export interface ResearchRun {
  id: string;
  week: string;
  status: 'proposed' | 'running' | 'done' | 'failed';
  estimateRub: number;
  costRub: number;
  queries: number;
  found: number;
  kept: number;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

export type PackageStatus = 'sent' | 'approved' | 'partial' | 'postponed' | 'closed';

export interface DigestPackage {
  id: string;
  date: string;
  mode: 'mixed' | 'variants' | 'demo';
  scriptIds: string[];
  status: PackageStatus;
  token: string;
  /** Утверждения: scriptId → hash утверждённой версии. */
  approvals: Record<string, string>;
  resendAt?: string;
  messageId?: number;
  /** Итог производства пакета отправлен. */
  summarySentAt?: string;
  createdAt: string;
}

/** Предложение платной операции, ожидающее согласования бюджета кнопкой. */
export interface PaidProposal {
  id: string;
  kind: 'research' | 'library' | 'rewrite' | 'variants' | 'production' | 'rerender_ap4' | 'cycle' | 'autopilot';
  estimateRub: number;
  /** Параметры операции (scriptId, problemId, количество и т. п.). */
  params: Record<string, string | number>;
  token: string;
  status: 'proposed' | 'approved' | 'declined' | 'expired';
  createdAt: string;
  /** Учёт расходов задания под согласованным потолком (Volume). */
  budget?: JobBudget;
}

export interface JobBudget {
  approvedRub: number;
  spentRub: number;
  reservedRub: number;
  /** Запросы с неопределённым исходом (тайм-аут, обрыв) — считаются потраченными до сверки. */
  uncertainRub: number;
  requests: number;
  /** Кредиты Tavily по ответам поиска (потребление, не списание). */
  tavilyCredits: number;
  openaiInputTokens: number;
  openaiOutputTokens: number;
  lastError?: string;
}

export interface EditorialState {
  problems: Record<string, Problem>;
  scripts: Record<string, LibraryScript>;
  research: Record<string, ResearchRun>;
  packages: Record<string, DigestPackage>;
  proposals: Record<string, PaidProposal>;
  schedule: { lastDigestDate?: string; lastResearchProposalWeek?: string; lastCleanupDate?: string };
  seq: number;
}

export function emptyEditorial(): EditorialState {
  return { problems: {}, scripts: {}, research: {}, packages: {}, proposals: {}, schedule: {}, seq: 0 };
}

/** Ожидание текста от владельца в редакции (замечания к сценарию, правка описания). */
export interface PendingEditorialInput {
  kind: 'script_rework' | 'description_edit';
  scriptId: string;
  version: number;
  platform?: 'youtube' | 'instagram';
  token: string;
  at: string;
  projectId?: undefined;
}
