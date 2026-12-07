import { episodeHash } from '../bot/store.js';
import type { Project, ScriptVersion } from '../bot/types.js';
import type { EpisodeT } from '../video/engine/schema.js';

/**
 * CF-07.3.1: версии раскадровки после правок визуала. Исходная версия никогда не перезаписывается: правка — новая
 * версия с собственным хешем, ссылкой на родителя и списком принятых/отклонённых правок.
 */

/** Согласованная (текущая для сборки) версия, а не «первая в списке». */
export function activeVersion(p: Pick<Project, 'versions' | 'approvedVersion' | 'currentVersion'>): ScriptVersion {
  return p.versions.find((v) => v.v === p.approvedVersion) ?? p.versions.find((v) => v.v === p.currentVersion) ?? p.versions.at(-1)!;
}

/** Общий предел попыток правки визуала (ремонт после цикла + автодоработка) на один ролик. */
export const MAX_REPAIR_ATTEMPTS = 2;

export interface RevisionMeta {
  kind: 'repair' | 'rework' | 'simplify';
  edits: string[];
  rejected: string[];
  costRub: number;
  at: string;
}

/** Добавляет версию-правку и делает её согласованной (озвучка и текст реплик те же — согласование сценария не требуется). */
export function addRevision(p: Project, episode: EpisodeT, meta: RevisionMeta): ScriptVersion {
  const parent = activeVersion(p);
  const hash = episodeHash(episode);
  const existing = p.versions.find((v) => v.hash === hash);
  if (existing) {
    p.approvedVersion = existing.v;
    p.approvedHash = existing.hash;
    return existing;
  }
  const v: ScriptVersion = {
    v: Math.max(...p.versions.map((x) => x.v)) + 1,
    hash,
    episode,
    source: parent.source,
    ...(parent.templateId ? { templateId: parent.templateId } : {}),
    createdAt: meta.at,
    revision: { parent: parent.v, parentHash: parent.hash, kind: meta.kind, edits: meta.edits, rejected: meta.rejected, costRub: meta.costRub, at: meta.at },
  };
  p.versions.push(v);
  p.approvedVersion = v.v;
  p.approvedHash = v.hash;
  p.currentVersion = v.v;
  return v;
}

export type RepairGate = { ok: true } | { error: string };

/**
 * Атомарный захват права на ремонт (вызывается внутри транзакции хранилища): нет двойного запуска, не исчерпан общий
 * предел попыток, смета согласована. Возвращает ошибку без изменений либо помечает ролик занятым и считает попытку.
 */
export function claimRepair(p: Project, o: { kind: 'repair' | 'rework'; approvedRub: number; now: string }): RepairGate {
  const r = (p.repair ??= { attempts: 0, approvedRub: 0, spentRub: 0, history: [] });
  if (r.running) return { error: `Ремонт уже идёт (${r.running.kind}, с ${r.running.at})` };
  if (r.attempts >= MAX_REPAIR_ATTEMPTS) return { error: `Исчерпан предел попыток ремонта (${MAX_REPAIR_ATTEMPTS})` };
  r.attempts += 1;
  r.approvedRub = Math.round((r.approvedRub + o.approvedRub) * 100) / 100;
  r.running = { at: o.now, kind: o.kind };
  return { ok: true };
}

/** Освобождает ролик и записывает фактический расход и результат в историю. */
export function releaseRepair(p: Project, o: { kind: string; at: string; costRub: number; applied: number; version?: number; note?: string }): void {
  const r = (p.repair ??= { attempts: 0, approvedRub: 0, spentRub: 0, history: [] });
  delete r.running;
  r.spentRub = Math.round((r.spentRub + o.costRub) * 100) / 100;
  r.history.push({ at: o.at, kind: o.kind, applied: o.applied, costRub: o.costRub, ...(o.version !== undefined ? { version: o.version } : {}), ...(o.note ? { note: o.note } : {}) });
}
