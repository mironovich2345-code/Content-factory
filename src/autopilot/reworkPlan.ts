import { createHash } from 'node:crypto';
import type { EpisodeT } from '../video/engine/schema.js';
import type { FixArea, QcIssue, QcReport } from '../qc/types.js';

/**
 * CF-06.3: решение об автодоработке ролика по замечаниям QC. Критерии QC не ослабляются — решение лишь выбирает,
 * ЧТО исправить: только проблемный компонент (сцены/озвучку/монтаж), остальное переиспользуется.
 *
 * Правила:
 *  - не более MAX_REWORK_ATTEMPTS попыток на ролик;
 *  - одно и то же исправление дважды не повторяется (отпечаток типа + сцен + замечаний);
 *  - если после доработки файл побайтно тот же (sha256) — повтор бессмыслен;
 *  - дефект сценария автоматически не чинится (платная переписка) — ролик блокируется и заменяется другим сценарием.
 */
export const MAX_REWORK_ATTEMPTS = 2;
/** CF-08: автоповторы сборки после технического сбоя (озвучка из кеша). */
export const MAX_TECH_RETRIES = 2;

export type ReworkKind = 'visual' | 'remix' | 'block';

export interface ReworkDecision {
  kind: ReworkKind;
  /** Идентификаторы сцен, которые нужно переделать (для visual); остальные сцены не трогаются. */
  sceneIds: string[];
  reason: string;
  fingerprint: string;
  /** Нужна ли замена ролика другим сценарием. */
  replace: boolean;
}

/** Таймкод ролика → сцена эпизода. */
export function sceneAt(ep: EpisodeT, at: number): string | undefined {
  let t = 0;
  for (const s of ep.scenes) {
    if (at >= t - 1e-6 && at < t + s.duration + 1e-6) return s.id;
    t += s.duration;
  }
  return ep.scenes.at(-1)?.id;
}

const blocking = (i: QcIssue) => i.severity === 'critical' || i.severity === 'major';

export interface ReworkInput {
  report: QcReport;
  episode: EpisodeT;
  /** Сколько попыток уже сделано. */
  attempts: number;
  /** Отпечатки уже применённых исправлений. */
  history: readonly string[];
  /** sha256 текущего и предыдущих файлов. */
  sha: string;
  prevShas: readonly string[];
}

export function planRework(i: ReworkInput): ReworkDecision {
  const issues = i.report.issues.filter(blocking);
  const mk = (kind: ReworkKind, sceneIds: string[], reason: string, replace = false): ReworkDecision => ({
    kind, sceneIds, reason, replace,
    fingerprint: createHash('sha256').update(JSON.stringify([kind, [...sceneIds].sort(), issues.map((x) => `${x.check}:${x.area}`).sort()])).digest('hex').slice(0, 16),
  });
  if (!issues.length) return mk('block', [], 'нет конкретных замечаний для исправления', true);
  if (i.attempts >= MAX_REWORK_ATTEMPTS) return mk('block', [], `исчерпано попыток доработки (${MAX_REWORK_ATTEMPTS})`, true);
  if (i.prevShas.includes(i.sha)) return mk('block', [], 'доработка не изменила результат (файл тот же)', true);
  if (issues.some((x) => x.area === 'script')) return mk('block', [], 'дефект сценария: автоматическая правка текста не выполняется', true);
  const areas = new Set<FixArea>(issues.map((x) => x.area));
  let d: ReworkDecision;
  if (areas.has('visual')) {
    const scenes = [...new Set(issues.filter((x) => x.area === 'visual').map((x) => (x.at !== undefined ? sceneAt(i.episode, x.at) : undefined)))].filter((x): x is string => !!x);
    d = mk('visual', scenes.length ? scenes : i.episode.scenes.map((s) => s.id), 'упрощение проблемных сцен: крупный план, одна графика, чёткая композиция');
  } else {
    d = mk('remix', [], 'пересборка звука и монтажа: озвучка из кеша, платных запросов нет');
  }
  if (i.history.includes(d.fingerprint)) return mk('block', [], 'то же исправление уже применялось и не помогло', true);
  return d;
}
