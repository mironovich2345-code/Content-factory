import type { Category, Pillar, Strategy } from '../autopilot/types.js';
import { type AngleId, PILLARS } from '../autopilot/types.js';

/**
 * Редакционная матрица (CF-05.1): СТОЛПЫ × УГЛЫ × РОЛИ. Из неё самостоятельно, без внешних трендов, строится бесконечный
 * поток разных по смыслу сценариев. Столп отвечает на вопрос «о чём», угол — «какой именно смысл раскрываем»,
 * роль — «о ком история».
 */

/** Столп → категория стратегии (веса категорий из собственной статистики публикаций влияют и на резерв). */
export const PILLAR_CATEGORY: Record<Pillar, Category> = {
  employee_problems: 'office',
  work_situations: 'office',
  practical_ai: 'practical',
  career_advice: 'career',
  automation_mistakes: 'ai_mistakes',
};

/** Исходная доля столпов в резерве (до появления собственной статистики). */
export const PILLAR_SHARE: Record<Pillar, number> = {
  employee_problems: 0.2,
  work_situations: 0.2,
  practical_ai: 0.3,
  career_advice: 0.15,
  automation_mistakes: 0.15,
};

/** Углы: один и тот же вопрос раскрывается принципиально разными сценариями. */
export const ANGLES: Record<AngleId, { label: string; brief: string }> = {
  situation: { label: 'сценка из офиса', brief: 'Покажи проблему через короткую сценку с конкретным персонажем и поворотом; практический вывод — в конце.' },
  mistake: { label: 'разбор ошибки', brief: 'Построй ролик на типичной ошибке сотрудника: что сделал, чем это обернулось, как делать правильно.' },
  steps: { label: 'пошаговая инструкция', brief: 'Построй ролик как инструкцию в 2–3 конкретных шага, которые зритель повторит сегодня; без сюжетной сценки.' },
  myth: { label: 'миф и реальность', brief: 'Построй ролик на распространённом заблуждении: назови миф, объясни, почему он не работает, дай рабочую практику.' },
  before_after: { label: 'было и стало', brief: 'Построй ролик на сравнении «как обычно» и «как лучше»: одна и та же задача, два способа, понятная разница в действиях.' },
};

/** Какие углы подходят столпу (три из пяти — их и получает тема). */
export const PILLAR_ANGLES: Record<Pillar, AngleId[]> = {
  employee_problems: ['situation', 'steps', 'myth'],
  work_situations: ['situation', 'mistake', 'before_after'],
  practical_ai: ['steps', 'before_after', 'mistake'],
  career_advice: ['myth', 'steps', 'situation'],
  automation_mistakes: ['mistake', 'myth', 'before_after'],
};

/** Роли героев: чтобы ролики не повторяли одного и того же «менеджера». */
export const ROLES = ['менеджер по продажам', 'бухгалтер', 'сотрудник поддержки', 'руководитель отдела', 'HR-специалист', 'аналитик', 'секретарь-референт', 'маркетолог', 'юрист компании', 'новичок в команде'] as const;

/**
 * Квоты столпов для пополнения: исходные доли × веса категорий стратегии (собственная статистика публикаций делает
 * удачные направления чаще), с гарантированным минимумом по каждому столпу — разнообразие не теряется.
 */
export function pillarQuotas(n: number, strategy?: Strategy): Record<Pillar, number> {
  const raw = PILLARS.map((p) => PILLAR_SHARE[p] * (strategy?.categoryWeights[PILLAR_CATEGORY[p]] ?? 1));
  const sum = raw.reduce((a, b) => a + b, 0);
  const out = Object.fromEntries(PILLARS.map((p, i) => [p, Math.max(1, Math.floor((raw[i]! / sum) * n))])) as Record<Pillar, number>;
  let total = Object.values(out).reduce((a, b) => a + b, 0);
  const order = [...PILLARS].sort((a, b) => raw[PILLARS.indexOf(b)]! - raw[PILLARS.indexOf(a)]!);
  for (let i = 0; total < n; i++, total++) out[order[i % order.length]!]++;
  for (let i = order.length - 1; total > n && i >= 0; i = (i - 1 + order.length) % order.length) {
    if (out[order[i]!]! > 1) {
      out[order[i]!]!--;
      total--;
    }
    if (order.every((p) => out[p]! <= 1)) break;
  }
  return out;
}
