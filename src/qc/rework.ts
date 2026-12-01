import type { FixArea, QcReport } from './types.js';

/**
 * Архитектура автоматического цикла доработки (CF-03.4). ВЫКЛЮЧЕН: QC_AUTO_REWORK=false, и даже при true
 * в этой версии только строится план — ничего не исполняется. Финальную приёмку делает владелец.
 *
 * Правила будущего цикла:
 *  - бесплатные действия (монтаж: пересборка дорожки по таймингам, перерендер кадров) — без согласования,
 *    не более AUTO_REWORK_MAX_ROUNDS кругов;
 *  - платные (переозвучка реплики, правка сценария моделью) — только после подтверждения владельцем с ценой;
 *  - предыдущие версии видео и кеш озвучки сохраняются; уже оплаченные реплики берутся из кеша.
 */
export const AUTO_REWORK_MAX_ROUNDS = 2;

export interface ReworkAction {
  area: FixArea;
  paid: boolean;
  needsOwner: boolean;
  items: string[];
}

export function autoReworkPlan(r: QcReport): { actions: ReworkAction[]; executable: boolean; reason: string } {
  const actions: ReworkAction[] = [];
  const add = (area: FixArea, paid: boolean) => {
    const items = r.rework[area];
    if (items.length) actions.push({ area, paid, needsOwner: paid, items });
  };
  add('edit', false);
  add('visual', false);
  add('voice', true);
  add('script', true);
  return { actions, executable: false, reason: 'автоматическая доработка выключена (QC_AUTO_REWORK) — решение принимает владелец' };
}
