import type { EpisodeT } from '../video/engine/schema.js';
import { repairSemanticSync, semanticSyncProblems } from '../expert/semantic.js';
import { repairVisualLayout, simplifyScenes, visualLayoutProblems } from '../qc/visualLayout.js';
import { checkEpisode } from '../video/engine/validate.js';

/**
 * CF-08: проверка, что исправление действительно устраняет дефект, ДО платного рендера и повторного QC.
 * Исправление считается принятым, только если у результата нет остаточных проблем компоновки, привязки графики к речи
 * и геометрии (субтитры/безопасные зоны). Иначе — бесплатные детерминированные починки, затем упрощение проблемных сцен.
 */
export interface FixCheck {
  episode: EpisodeT;
  /** Остаточные проблемы после всех попыток; пусто — исправление подтверждено. */
  residual: string[];
  /** Что было починено бесплатно. */
  steps: string[];
}

export function residualProblems(ep: EpisodeT): string[] {
  const geometry = checkEpisode(ep, { deferDuration: true }).errors.filter((e) => /безопасн|закрывает|перекрыва|за пределы|выходит/.test(e));
  return [...visualLayoutProblems(ep), ...semanticSyncProblems(ep), ...geometry];
}

export function verifyAndRepair(ep: EpisodeT, sceneIds: readonly string[]): FixCheck {
  const steps: string[] = [];
  let cur = ep;
  let residual = residualProblems(cur);
  if (!residual.length) return { episode: cur, residual, steps };
  const sync = repairSemanticSync(cur);
  if (sync.changes.length) {
    cur = sync.episode;
    steps.push(`привязка графики к речи: ${sync.changes.length} исправл.`);
  }
  cur = repairVisualLayout(cur);
  residual = residualProblems(cur);
  if (residual.length && sceneIds.length) {
    cur = repairVisualLayout(repairSemanticSync(simplifyScenes(cur, sceneIds)).episode);
    steps.push('упрощение проблемных сцен');
    residual = residualProblems(cur);
  }
  return { episode: cur, residual, steps };
}
