import type { Env } from '../config/env.js';
import { PublishingDisabledError } from './errors.js';

/**
 * Политика публикации.
 *
 * Уровни защиты (все должны быть пройдены):
 *  1. Этап проекта. На CF-01 публикация запрещена в коде, независимо от .env.
 *  2. Глобальный флаг PUBLISHING_ENABLED=true.
 *  3. Флаг конкретной платформы.
 *  4. Явное одобрение владельцем КОНКРЕТНОЙ версии ролика (хеш файла).
 */

export const CURRENT_STAGE = 'CF-01' as const;
/** Этапы, на которых публикация разрешена кодом. Меняется только отдельным утверждённым PR. */
export const STAGES_ALLOWING_PUBLISHING: readonly string[] = [];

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
  approval?: VersionApproval;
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
  if (!allowedStages.includes(stage)) return `на этапе ${stage} публикация отключена в коде`;
  if (!env.PUBLISHING_ENABLED) return 'PUBLISHING_ENABLED не равен true';
  if (!env[platformFlag[req.platform]]) return `${platformFlag[req.platform]} не равен true`;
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
