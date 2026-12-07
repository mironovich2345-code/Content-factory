import type { ExpertPlan } from '../expert/plan.js';
import type { Reason } from './normalize.js';

/** Статусы сценария в очереди производства (вычисляются из состояния проекта и цикла; хранится только базовый). */
export type QueueStatus = 'imported' | 'ready_to_produce' | 'producing' | 'checking' | 'reworking' | 'done' | 'blocked' | 'published';
export const QUEUE_STATUS_LABEL: Record<QueueStatus, string> = {
  imported: 'импортирован',
  ready_to_produce: 'готов к производству',
  producing: 'производится',
  checking: 'проверяется',
  reworking: 'дорабатывается',
  done: 'готов',
  blocked: 'заблокирован',
  published: 'опубликован',
};

/** Базовый статус, который хранится: остальные выводятся из проекта/цикла. 'removed' — снят с очереди (не удаляется). */
export type StoredStatus = 'imported' | 'ready_to_produce' | 'blocked' | 'removed' | 'in_production';

export interface QueueItem {
  id: string;
  order: number;
  status: StoredStatus;
  format: 'storyboard' | 'text';
  title: string;
  /** Нормализованный план (для текстового формата появляется после технической адаптации). */
  plan?: ExpertPlan;
  /** Исходный обычный текст (только формат text): адаптация не меняет ни слова. */
  sourceText?: string;
  descriptions?: ExpertPlan['descriptions'];
  fingerprint: string;
  externalId?: string;
  batchId: string;
  importedAt: string;
  repairs: string[];
  warnings: string[];
  words: number;
  durationSec: number;
  /** Точные причины блокировки (на импорте — отказа). */
  reasons?: Reason[];
  projectId?: string;
  runId?: string;
  adapted?: boolean;
  history: { at: string; event: string; detail?: string }[];
}

export interface QueueBatch {
  id: string;
  hash: string;
  at: string;
  source: 'telegram' | 'miniapp';
  fileName?: string;
  total: number;
  accepted: number;
  rejected: number;
  duplicates: number;
}

/** Отклонённый при импорте сценарий — сохраняется, чтобы владелец видел точную причину. */
export interface QueueRejection {
  id: string;
  batchId: string;
  index: number;
  title?: string;
  at: string;
  reasons: Reason[];
}

export interface ScriptQueueState {
  seq: number;
  orderSeq: number;
  items: Record<string, QueueItem>;
  batches: Record<string, QueueBatch>;
  rejections: QueueRejection[];
}

export const emptyQueue = (): ScriptQueueState => ({ seq: 0, orderSeq: 0, items: {}, batches: {}, rejections: [] });

export interface ImportReport {
  ok: boolean;
  /** Файл целиком не принят (повтор, не JSON, слишком большой). */
  fatal?: string;
  batchId?: string;
  total: number;
  accepted: { id: string; title: string; format: 'storyboard' | 'text'; repairs: number; warnings: number }[];
  rejected: { index: number; title?: string; reasons: Reason[] }[];
  duplicates: { index: number; title?: string; of: string; reason: string }[];
}
