import type { AutopilotState, Slot, VideoTraits } from '../autopilot/types.js';
import type { Publication, PublishPlan } from '../publish/queue.js';
import type { QcSummary } from '../qc/summary.js';
import type { LookId } from '../video/characters/specs.js';
import type { EpisodeT } from '../video/engine/schema.js';
import type { EditorialState, PendingEditorialInput } from '../editorial/types.js';
import type { Delivery } from './delivery.js';

/**
 * Модель данных бота (CF-03.1). Всё хранится одним JSON-файлом на Volume (<CF_DATA_DIR>/bot/state.json),
 * журнал переходов — в <CF_DATA_DIR>/bot/events.jsonl. Новые сервисы и базы данных не используются.
 */

/** Состояние мультфильма. Совпадает с автоматом из docs/ROADMAP.md (CF-03). */
export type ProjectStatus =
  | 'script_ready' // сценарий ждёт решения владельца
  | 'revision_requested' // владелец прислал замечания к сценарию
  | 'script_approved' // версия сценария утверждена, рендер в очереди
  | 'voicing' // озвучка (CF-03.3)
  | 'voiced'
  | 'rendering'
  | 'rendered' // видео готово и отправлено владельцу
  | 'video_approved' // владелец утвердил конкретный файл (sha256)
  | 'rejected'
  | 'needs_attention'; // прервано на платном шаге или исчерпаны попытки — нужен владелец

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  script_ready: '📝 сценарий ждёт решения',
  revision_requested: '✏️ замечания к сценарию получены',
  script_approved: '✅ сценарий утверждён, в очереди',
  voicing: '🎙 озвучка',
  voiced: '🎙 озвучено',
  rendering: '⚙️ рендер',
  rendered: '🎬 рендер завершён',
  video_approved: '🏁 видео утверждено',
  rejected: '🗑 отклонён',
  needs_attention: '⚠️ требует внимания',
};

/** Допустимые переходы. Всё, что не перечислено, — ошибка (защита от устаревших кнопок). */
export const TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  script_ready: ['script_approved', 'revision_requested', 'rejected'],
  revision_requested: ['script_ready', 'script_approved', 'rejected'],
  script_approved: ['voicing', 'rendering', 'needs_attention', 'rejected'],
  voicing: ['voiced', 'needs_attention'],
  voiced: ['rendering', 'needs_attention'],
  rendering: ['rendered', 'script_approved', 'needs_attention', 'rejected'],
  rendered: ['video_approved', 'script_approved', 'rejected'],
  video_approved: [],
  rejected: [],
  needs_attention: ['script_approved', 'rejected'],
};

export interface ScriptVersion {
  v: number;
  /** sha256 канонического JSON эпизода — согласование привязано к нему. */
  hash: string;
  episode: EpisodeT;
  source: 'template' | 'openai' | 'owner';
  templateId?: string;
  createdAt: string;
  /** CF-07.3.1: версия получена правкой визуала после QC; родитель и список правок сохраняются (исходная версия не перезаписывается). */
  revision?: { parent: number; parentHash: string; kind: 'repair' | 'rework' | 'simplify'; edits: string[]; rejected: string[]; costRub: number; at: string };
}

export interface Feedback {
  at: string;
  target: 'script' | 'video';
  version: number;
  videoSha256?: string;
  text: string;
}

export interface VideoInfo {
  file: string;
  sha256: string;
  bytes: number;
  version: number;
  scriptHash: string;
  platform: string;
  renderMs: number;
  frames: number;
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Сверка с эталонным рендером (если для сценария есть эталон). */
  compare?: { ok: boolean; summary: string };
  telegramFileId?: string;
  /** Видео доставлено владельцу. false — готово, но отправка не удалась (повтор без перерендера). */
  delivered?: boolean;
  deliveryAttempts?: number;
  /** Замеры рендера: пиковая память, сегменты, этапы. */
  stats?: RenderStats;
  /** Звук (CF-03.3): озвучка, эффекты, громкость, себестоимость. */
  audio?: {
    lines: number;
    cachedLines: number;
    costRub: number;
    sfx: number;
    integratedLufs: number;
    truePeakDb: number;
    music: boolean;
    fakeTts?: boolean;
  };
  /** Автопроверка качества (CF-03.4): краткая сводка; полный отчёт — qc.reportFile на Volume. */
  qc?: QcSummary;
  gate?: import('../qc/gate.js').VideoGate;
  /** CF-07.2: повторная проверка готового MP4 (без рендера и озвучки). running после перезапуска → interrupted, без автоплатежей. */
  qcRecheck?: { status: 'running' | 'done' | 'failed' | 'interrupted'; startedAt: string; finishedAt?: string; attempts: number; note?: string };
}

export interface RenderStats {
  peakGroupRssMb: number;
  peakContainerMb: number;
  peakContainerWithCacheMb: number;
  segments: number;
  reusedSegments: number;
  leftoverProcesses: number;
  oomKills?: number;
  gl: string;
  concurrency: number;
}

/** Диагностика неудачного рендера — показывается владельцу и хранится в задаче. */
export interface RenderDiagnosis {
  stage: string;
  frame: number;
  totalFrames: number;
  kind: string;
  reason: string;
  elapsedSec: number;
  peakGroupRssMb?: number;
  peakContainerMb?: number;
  /** Версия образа, на которой случилась ошибка (RAILWAY_DEPLOYMENT_ID / git sha). */
  build?: string;
}

export interface Project {
  id: string;
  title: string;
  templateId?: string;
  status: ProjectStatus;
  versions: ScriptVersion[];
  currentVersion: number;
  approvedVersion?: number;
  approvedHash?: string;
  /** CF-07.3.1: учёт ремонта визуала: общий лимит попыток, согласованная смета, защита от двойного запуска. */
  repair?: { attempts: number; approvedRub: number; spentRub: number; running?: { at: string; kind: 'repair' | 'rework' }; history: { at: string; kind: string; version?: number; applied: number; costRub: number; note?: string }[] };
  video?: VideoInfo;
  approvedVideoSha256?: string;
  feedback: Feedback[];
  history: { at: string; from: ProjectStatus | null; to: ProjectStatus; note?: string }[];
  /** Токен кнопок: меняется при каждом переходе, поэтому кнопки старых сообщений перестают работать. */
  token: string;
  /** Мультфильм из демо-сценария — не публикуется. */
  demo?: boolean;
  /** Утренний пакет, в котором утверждён сценарий (итог пакета после готовности всех мультфильмов). */
  packageId?: string;
  /** CF-05: ролик выпущен автопилотом — характеристики, подписи площадок и блокировка публикации при дефекте. */
  autopilot?: ProjectAutopilot;
  /** Сценарий изменён после утверждения: эта версия устарела, производство и публикация запрещены. */
  supersededAt?: string;
  supersededNote?: string;
  createdAt: string;
  updatedAt: string;
}

export type JobKind = 'render' | 'voice' | 'script' | 'research' | 'library';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'needs_attention' | 'cancelled';

export interface Job {
  id: string;
  kind: JobKind;
  /** Идемпотентный ключ: одна задача на (действие, проект, версию сценария). */
  key: string;
  projectId: string;
  version: number;
  scriptHash: string;
  /** Платный шаг (OpenAI / SpeechKit). Такие задачи после сбоя не перезапускаются автоматически. */
  paid: boolean;
  /** Согласованный владельцем бюджет (только для платных задач). */
  approvedBudgetRub?: number;
  status: JobStatus;
  attempts: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  diagnosis?: RenderDiagnosis;
  /** Сколько раз задача была прервана перезапуском контейнера и возвращена в очередь. */
  restarts?: number;
  /** Израсходовано задачей из согласованной суммы (озвучка), ₽ — на Volume. */
  spentRub?: number;
  /** Не запускать раньше (например, продолжение генерации библиотеки на следующий день из-за дневного лимита). */
  notBefore?: string;
  /** Параметры задачи редакции (id предложения бюджета и т. п.). */
  params?: Record<string, string | number>;
  /** Сообщение с прогрессом (редактируется, а не отправляется заново). */
  progress?: { chatId: number; messageId: number; pct: number; at: number };
}

export interface PendingInput {
  kind: 'script_feedback' | 'video_feedback';
  projectId: string;
  version: number;
  videoSha256?: string;
  token: string;
  at: string;
}

export interface BotState {
  schema: 1;
  seq: number;
  projects: Record<string, Project>;
  jobs: Record<string, Job>;
  /** Следующий offset getUpdates. */
  offset: number;
  /** Последние обработанные update_id (защита от повторной обработки). */
  processedUpdates: number[];
  /** Ключи созданий проекта из меню: повторное нажатие не создаёт второй проект. */
  createKeys: Record<string, string>;
  pending?: PendingInput | PendingEditorialInput;
  /** Редакция CF-03.2 (пул проблем, библиотека, пакеты, расписания). */
  editorial?: EditorialState;
  /** Очередь доставки готовых видео (CF-03.2.2), отдельная от очереди производства. */
  deliveries?: Record<string, Delivery>;
  /** CF-03.3.4: тексты за кнопкой «Подробнее» (технические подробности не засоряют чат). */
  details?: Record<string, { text: string; at: string }>;
  /** CF-03.3.4: один живой прогресс на запуск производства (пакет или один мультфильм). */
  batches?: Record<string, ProductionBatch>;
  /** GENNADY 3.1: образ Геннадия, выбранный владельцем (без поля — классический). Применяется к новым роликам. */
  look?: { id: LookId; at: string };
  /** CF-04: публикации и планы публикации пакетов. */
  publications?: Record<string, Publication>;
  publishPlans?: Record<string, PublishPlan>;
  /** CF-05: автопилот (запуски циклов). */
  autopilot?: AutopilotState;
  /** CF-05: публикации приостановлены из-за ограничения площадки. */
  publishPaused?: { reason: string; at: string };
  /** CF-06.5: политика автопубликации, утверждённая владельцем (отдельно от ручного одобрения файлов). */
  autoPublishPolicy?: import('../publish/autoPolicy.js').AutoPublishPolicy;
  /** CF-06.7: события воронки (переходы, заявки, оплаты) от подключённых источников. */
  funnel?: import('../funnel/types.js').FunnelState;
  /** CF-07: постоянная очередь внешних сценариев — основной источник производства. */
  scriptQueue?: import('../queue/types.js').ScriptQueueState;
}

export interface ProjectAutopilot {
  runId: string;
  topicId: string;
  slot: Slot;
  traits: VideoTraits;
  /** Подписи для площадок: ровно то, что будет опубликовано (заголовок, описание, CTA, хештеги). */
  captions: Record<'youtube' | 'instagram', { title: string; caption: string; tags: string[]; cta: string }>;
  /** Критический дефект: публикация этого файла (sha256) заблокирована. */
  blocked?: { reason: string; sha: string };
  reworks: number;
  /** Автопилот оценил ролик и выдал его владельцу (до этого автоматическая доставка удерживается). */
  released?: boolean;
  /** Предыдущие версии видео (сохраняются при автодоработке). */
  prevVideos?: { file: string; sha256: string; verdict?: string }[];
  /** CF-06.3: отпечатки уже применённых исправлений — одно и то же дважды не повторяется. */
  reworkHistory?: string[];
  /** CF-06.5: основание автодопуска к публикации (не ручное одобрение владельца). */
  autoAdmission?: import('../publish/autoPolicy.js').AutoAdmission;
}

export interface ProductionBatch {
  id: string;
  messageId?: number;
  jobIds: string[];
  approvedRub: number;
  startedAt: string;
  finishedAt?: string;
}

/**
 * CF-03.1.1: ошибка рендера НЕ повторяется автоматически (повтор заведомо неработающего рендера без диагностики
 * бесполезен и занимает сервер). Владелец получает причину и кнопку «Повторить рендер».
 * Автоматически продолжается только задача, прерванная перезапуском контейнера (готовые сегменты сохраняются).
 */
export const MAX_RENDER_ATTEMPTS = 1;
export const MAX_RESTART_RESUMES = 2;

/** Последняя попытка сборки согласованной версии, в том числе с отметкой детерминированного сбоя. */
export function latestRenderJob(st: BotState, project: Project): Job | undefined {
  return Object.values(st.jobs).filter((job) => job.projectId === project.id && job.kind === 'render' && job.scriptHash === project.approvedHash)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || Number(b.id.slice(1)) - Number(a.id.slice(1)))[0];
}

export function isVisualLayoutFailure(job: Job | undefined): boolean {
  const diagnosis = job?.diagnosis;
  return diagnosis?.kind === 'visual-layout' ||
    /после синхронизации с озвучкой:.*(?:безопасную зону|строка шире блока|строки не помещаются|перекрывает лицо|пересекается с)/s.test(diagnosis?.reason ?? job?.error ?? '');
}
