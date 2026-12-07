import { videoReviewBlock } from '../qc/gate.js';
import { contentPolicyBlockReason, type Platform } from '../core/publishing.js';
import type { Project } from '../bot/types.js';

/**
 * CF-06.5: политика автопубликации. Это ОТДЕЛЬНОЕ явное решение владельца — оно не заменяет и не имитирует ручное
 * одобрение конкретного файла. При автодопуске отдельно фиксируется основание: версия файла, итог QC, соответствие
 * контентной политике, разрешение режима. Реальные публикации по-прежнему требуют флагов окружения
 * (PUBLISHING_ENABLED и флаг площадки) и отдельной приёмки — по умолчанию всё выключено.
 */
export const AUTO_POLICY_VERSION = 1;

/**
 * Суточные пределы публикаций через API (консервативные значения по документации площадок на момент написания;
 * перед включением сверить с актуальными: YouTube videos.insert ≈1600 единиц квоты из 10 000 в сутки → 6 загрузок;
 * Instagram Content Publishing — ограничение публикаций за скользящие 24 ч).
 */
export const PLATFORM_DAILY_CAP: Record<Platform, number> = { youtube: 6, instagram: 25 };

export interface AutoPublishPolicy {
  approved: boolean;
  version: number;
  approvedAt: string;
  approvedBy: number;
  /** Площадки автопубликации. В тестовом режиме — ровно одна. */
  platforms: Platform[];
  /** Тестовый режим: одна площадка, пока владелец отдельно не примет результаты. */
  testMode: boolean;
  maxPerDay: number;
  /** Минимальный итог QC для автодопуска (вердикт обязан быть accept). */
  minScore: number;
}

/** Основание допуска ролика к публикации без ручной кнопки. */
export interface AutoAdmission {
  basis: 'owner-auto-policy';
  policyVersion: number;
  at: string;
  videoSha256: string;
  qcSha256: string;
  qcVerdict: string;
  qcScore?: number;
  contentPolicy: 'passed';
  mode: string;
  platforms: Platform[];
}

export function validatePolicyInput(i: { platforms: unknown; testMode: unknown; maxPerDay: unknown; minScore: unknown; ack: unknown }): { ok: true; platforms: Platform[]; testMode: boolean; maxPerDay: number; minScore: number } | { error: string } {
  if (i.ack !== true) return { error: 'Нужно явное согласие владельца с политикой автопубликации' };
  const pl = Array.isArray(i.platforms) ? [...new Set(i.platforms)] : [];
  if (!pl.length || !pl.every((p) => p === 'youtube' || p === 'instagram')) return { error: 'Площадки: youtube и/или instagram' };
  const testMode = i.testMode !== false;
  if (testMode && pl.length !== 1) return { error: 'Тестовый режим — ровно одна площадка' };
  if (!Number.isInteger(i.maxPerDay) || (i.maxPerDay as number) < 1 || (i.maxPerDay as number) > 10) return { error: 'Публикаций в сутки: от 1 до 10' };
  if (!Number.isFinite(i.minScore) || (i.minScore as number) < 85 || (i.minScore as number) > 100) return { error: 'Минимальный балл QC: 85–100 (критерии QC не ослабляются)' };
  const platforms = pl as Platform[];
  if (platforms.some((p) => (i.maxPerDay as number) > PLATFORM_DAILY_CAP[p])) return { error: 'Число публикаций в сутки превышает безопасный предел площадки' };
  return { ok: true, platforms, testMode, maxPerDay: i.maxPerDay as number, minScore: i.minScore as number };
}

export interface AdmissionContext {
  policy?: AutoPublishPolicy;
  /** Режим автономности разрешает автопубликацию и включён. */
  autonomyAllowsPublish: boolean;
  now: Date;
  /** sha256 файла, для которого пройдены ворота QC (визуальная и ИИ-проверка). */
  qcSha256?: string;
  /** Сколько публикаций уже запланировано/сделано за сутки на площадке. */
  usedToday: (p: Platform) => number;
  /** Есть ли уже активная публикация этого файла на площадке. */
  duplicate: (p: Platform, sha: string) => boolean;
}

export interface AdmissionResult {
  admission?: AutoAdmission;
  /** Площадки, на которые ролик допущен. */
  platforms: Platform[];
  reasons: string[];
}

/** Решение об автодопуске. Любое сомнение — отказ (ролик остаётся владельцу для ручного решения). */
export function evaluateAdmission(p: Project, c: AdmissionContext): AdmissionResult {
  const reasons: string[] = [];
  const policy = c.policy;
  if (!policy?.approved || policy.version !== AUTO_POLICY_VERSION) reasons.push('политика автопубликации не утверждена владельцем');
  if (!c.autonomyAllowsPublish) reasons.push('режим автономности не разрешает автопубликацию');
  const v = p.video;
  if (!v) reasons.push('нет готового видео');
  const qc = v?.qc;
  if (v && !qc) reasons.push('нет результата обязательного QC');
  if (v && qc) {
    if (qc.verdict !== 'accept') reasons.push(`QC: вердикт «${qc.verdict}», нужен «accept»`);
    if (!c.qcSha256) reasons.push('ворота QC не пройдены для этой версии файла');
    else if (c.qcSha256 !== v.sha256) reasons.push('QC относится к другой версии файла');
    if (policy && (qc.score ?? 0) < policy.minScore) reasons.push(`балл QC ${qc.score ?? '—'} ниже порога ${policy.minScore}`);
    const block = videoReviewBlock(v);
    if (block) reasons.push(block);
  }
  if (p.demo) reasons.push('демонстрационный ролик не публикуется');
  if (p.supersededAt) reasons.push('версия устарела');
  if (p.autopilot?.blocked && v && p.autopilot.blocked.sha === v.sha256) reasons.push('ролик заблокирован автопилотом');
  if (!p.autopilot?.captions) reasons.push('нет утверждённых описаний площадок');
  const platforms: Platform[] = [];
  for (const pl of policy?.platforms ?? []) {
    const content = contentPolicyBlockReason({ platform: pl, containsAdvertising: false });
    if (content) {
      reasons.push(content);
      continue;
    }
    if (v && c.duplicate(pl, v.sha256)) continue;
    if (c.usedToday(pl) >= Math.min(policy!.maxPerDay, PLATFORM_DAILY_CAP[pl])) {
      reasons.push(`${pl}: суточный предел публикаций достигнут`);
      continue;
    }
    platforms.push(pl);
  }
  if (!platforms.length && !reasons.length) reasons.push('нет площадок для публикации (дубликат или предел)');
  if (reasons.length || !v || !qc || !policy) return { platforms: [], reasons };
  return {
    platforms,
    reasons,
    admission: { basis: 'owner-auto-policy', policyVersion: policy.version, at: c.now.toISOString(), videoSha256: v.sha256, qcSha256: c.qcSha256!, qcVerdict: qc.verdict, qcScore: qc.score, contentPolicy: 'passed', mode: 'auto_publish', platforms },
  };
}
