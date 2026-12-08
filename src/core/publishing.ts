import type { Env } from '../config/env.js';
import { PublishingDisabledError } from './errors.js';

/**
 * Политика публикации.
 *
 * Уровни защиты (все должны быть пройдены):
 *  1. Этап проекта. До CF-04 публикация была запрещена в коде; с CF-04 разрешена кодом, но по-прежнему
 *     требует флагов окружения (по умолчанию выключены), одобрения конкретного файла и кнопки владельца.
 *  2. Глобальный флаг PUBLISHING_ENABLED=true.
 *  3. Флаг конкретной платформы.
 *  4. Явное одобрение владельцем КОНКРЕТНОЙ версии ролика (хеш файла).
 */

export const CURRENT_STAGE = 'CF-04' as const;
/** Этапы, на которых публикация разрешена кодом. Меняется только отдельным утверждённым PR. */
export const STAGES_ALLOWING_PUBLISHING: readonly string[] = ['CF-04'];

export type Platform = 'instagram' | 'youtube';

export interface VersionApproval {
  videoId: string;
  /** sha256 итогового файла, который владелец одобрил. */
  versionSha256: string;
  approvedByTelegramId: string;
  approvedAt: string;
}

export interface PublishRequest {
  platform: Platform;
  videoId: string;
  fileSha256: string;
  /** Является ли ролик рекламой (из compliance сценария). Обязательное поле — без умолчаний. */
  containsAdvertising: boolean;
  /** ERID и маркировка не влияют на политику Instagram — поле нужно только для журнала. */
  erid?: string;
  approval?: VersionApproval;
  /** CF-06.5: автодопуск по политике владельца — отдельное основание, не ручное одобрение. */
  autoAdmission?: { videoSha256: string; policyVersion: number; basis: string };
}

/**
 * Политика площадок по рекламному контенту. Задаётся в коде, а не в .env.
 *
 * Instagram: рекламные публикации запрещены полностью. Наличие ERID, рекламодателя и пометки
 * «Реклама» НЕ разрешает публикацию: ограничения законодательства РФ относятся к самой площадке
 * (ресурс организации, признанной в РФ экстремистской), а не к маркировке.
 * Изменение — только отдельным решением владельца после консультации юриста.
 */
export const ADVERTISING_ALLOWED: Readonly<Record<Platform, boolean>> = {
  instagram: false,
  youtube: true,
};

export function contentPolicyBlockReason(req: Pick<PublishRequest, 'platform' | 'containsAdvertising'>): string | undefined {
  if (typeof req.containsAdvertising !== 'boolean') return 'не указано, является ли ролик рекламой';
  if (req.containsAdvertising && !ADVERTISING_ALLOWED[req.platform]) {
    return `рекламные публикации на площадке ${req.platform} запрещены политикой проекта (ERID и маркировка не снимают запрет)`;
  }
  return undefined;
}

const platformFlag: Record<Platform, keyof Env> = {
  instagram: 'INSTAGRAM_PUBLISH_ENABLED',
  youtube: 'YOUTUBE_UPLOAD_ENABLED',
};

export function publishingBlockReason(
  env: Env,
  req: PublishRequest,
  stage: string = CURRENT_STAGE,
  allowedStages: readonly string[] = STAGES_ALLOWING_PUBLISHING,
): string | undefined {
  const content = contentPolicyBlockReason(req);
  if (content) return content;
  if (!allowedStages.includes(stage)) return `на этапе ${stage} публикация отключена в коде`;
  if (!env.PUBLISHING_ENABLED) return 'PUBLISHING_ENABLED не равен true';
  if (!env[platformFlag[req.platform]]) return `${platformFlag[req.platform]} не равен true`;
  if (!req.approval && req.autoAdmission) {
    if (req.autoAdmission.basis !== 'owner-auto-policy') return 'неизвестное основание автодопуска';
    if (req.autoAdmission.videoSha256 !== req.fileSha256) return 'автодопуск выдан для другой версии файла (хеш не совпадает)';
    return undefined;
  }
  if (!req.approval) return 'нет одобрения владельцем конкретной версии ролика';
  if (req.approval.videoId !== req.videoId) return 'одобрение относится к другому ролику';
  if (req.approval.versionSha256 !== req.fileSha256) return 'одобрена другая версия файла (хеш не совпадает)';
  if (!env.TELEGRAM_OWNER_ID || req.approval.approvedByTelegramId !== env.TELEGRAM_OWNER_ID) {
    return 'одобрение дано не владельцем из allowlist';
  }
  return undefined;
}

export function assertPublishingAllowed(env: Env, req: PublishRequest, stage: string = CURRENT_STAGE): void {
  const reason = publishingBlockReason(env, req, stage);
  if (reason) throw new PublishingDisabledError(reason);
}
