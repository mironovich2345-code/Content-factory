/**
 * ИИ-контроль качества GENNADY 3.0 (CF-03.4): общие типы отчёта.
 *
 * Отчёт честно разделяет, ЧТО проверено и КАК:
 *  - instrumental — измерено FFmpeg/FFprobe/OCR по фактическому MP4 (бесплатно);
 *  - ai-frames — ИИ видел ВЫБОРКУ кадров (не непрерывное видео);
 *  - ai-transcript — ИИ/распознавание работали с транскрипцией речи (это не прослушивание интонаций).
 * Отсутствие результата обязательной проверки не считается прохождением.
 */

export const QC_CRITERIA_VERSION = 'qc-2';

export type Severity = 'critical' | 'major' | 'minor';
/** Чьё исправление: сценарий, визуализация, озвучка, монтаж/техника. */
export type FixArea = 'script' | 'visual' | 'voice' | 'edit';
export type Method = 'instrumental' | 'ai-frames' | 'ai-transcript';

export interface QcIssue {
  /** Таймкод, с от начала ролика (если применимо). */
  at?: number;
  until?: number;
  check: string;
  area: FixArea;
  severity: Severity;
  problem: string;
  fix: string;
  method: Method;
  /** CF-07.3.2: сверка замечания ИИ с инструментальным измерением геометрии. */
  confirmation?: 'confirmed' | 'refuted' | 'unmeasured';
}

export type CheckStatus = 'passed' | 'failed' | 'not_run' | 'skipped';

export interface QcCheck {
  id: string;
  title: string;
  method: Method;
  /** Обязательная проверка: not_run/skipped по ней не даёт приёмки. */
  mandatory: boolean;
  status: CheckStatus;
  /** Почему не выполнена (нет цены, не подключено, критическая техническая ошибка). */
  reason?: string;
  metrics?: Record<string, number | string | boolean>;
  costRub?: number;
  /** CF-07.2: причина остановки платной проверки (неполный ответ): лимит и фактический расход токенов. */
  stop?: { reason: string; limit: number; outputTokens?: number; reasoningTokens?: number; retried?: boolean };
}

export interface QcScores {
  hook: number;
  value: number;
  visual: number;
  dynamics: number;
  audio: number;
  cta: number;
}

export const SCORE_MAX: QcScores = { hook: 20, value: 20, visual: 20, dynamics: 15, audio: 15, cta: 10 };
export const SCORE_LABEL: Record<keyof QcScores, string> = {
  hook: 'сила хука',
  value: 'практическая польза',
  visual: 'визуальная подача',
  dynamics: 'динамика',
  audio: 'звук и речь',
  cta: 'финальный CTA',
};

/**
 * accept — рекомендован к приёмке (85–100, без критических и серьёзных дефектов, все обязательные проверки выполнены);
 * rework — требуется доработка (70–84 или есть серьёзные дефекты); reject — отклонён (< 70);
 * blocked — критический дефект; incomplete — обязательные проверки не выполнены (это НЕ прохождение).
 * Финальную приёмку по-прежнему делает владелец.
 */
export type Verdict = 'accept' | 'rework' | 'reject' | 'blocked' | 'incomplete';

export interface QcReport {
  version: typeof QC_CRITERIA_VERSION;
  sha256: string;
  durationSec: number;
  verdict: Verdict;
  /** Сумма баллов ИИ-редактора; undefined — оценка не выполнена. */
  score?: number;
  scores?: QcScores;
  checks: QcCheck[];
  issues: QcIssue[];
  /** Кадры, переданные ИИ (таймкоды) — для честного описания «что видела модель». */
  framesSent: number[];
  costRub: number;
  /** Модели и способ проверки — ключ кеша. */
  models: { vision?: string; asr?: string };
  createdAt: string;
  notes: string[];
  /** Предложенный план доработки по областям (автоматический цикл выключен). */
  rework: Record<FixArea, string[]>;
}
