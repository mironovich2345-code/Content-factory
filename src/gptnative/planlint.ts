import { subtitleLayoutBox } from '../video/engine/safeZones.js';
import type { Plan } from './types.js';

/**
 * CF-09.6: БЕСПЛАТНАЯ локальная проверка режиссёрского плана до рендера кода:
 * разнообразие крупности и камеры, взаимодействие с предметами, пересечение ключевого объекта с зоной субтитров.
 * Нарушения превращаются в замечания для платной правки сцен (считается доработкой), GPT здесь не вызывается.
 */
export interface PlanProblem { lineId: string; problem: string; fix: string }

/** Полоса экрана (y), занимаемая субтитрами выбранной позиции: до 3 строк по фактической раскладке + запас. */
export function subtitleBand(pos: 'top' | 'middle' | 'bottom'): { y0: number; y1: number } {
  const b = subtitleLayoutBox('строка одна строка две строка три строка четыре', pos);
  return { y0: Math.floor(b.y) - 20, y1: Math.ceil(b.y + b.h) + 20 };
}

const KEY_HALF = 260; // ключевой объект/лицо занимает ≈ ±260 px от focusY

export function planProblems(plan: Plan): PlanProblem[] {
  const out: PlanProblem[] = [];
  const it = plan.items;
  const withShot = it.filter((i) => i.shot);
  if (withShot.length >= 5) {
    const kinds = new Set(withShot.map((i) => i.shot));
    if (kinds.size < 3) out.push({ lineId: withShot[0]!.lineId, problem: `в плане только ${kinds.size} вид(а) крупности из 3 (wide/medium/close)`, fix: 'добавить кадры общим и крупным планом' });
    for (let k = 2; k < it.length; k++) {
      const a = it[k - 2]!, b = it[k - 1]!, c = it[k]!;
      if (a.shot && a.shot === b.shot && b.shot === c.shot) out.push({ lineId: c.lineId, problem: `три кадра подряд одной крупности (${c.shot})`, fix: 'сменить крупность этого кадра' });
    }
  }
  const withCam = it.filter((i) => i.camera);
  if (withCam.length >= 5 && withCam.filter((i) => i.camera !== 'static').length < Math.ceil(withCam.length * 0.3)) {
    out.push({ lineId: withCam[0]!.lineId, problem: 'движение камеры (push/pull/pan) менее чем в 30 % кадров', fix: 'добавить плавный наезд/отъезд камеры (<Camera>) в нескольких сценах' });
  }
  const withInt = it.filter((i) => i.interaction !== undefined);
  if (withInt.length >= 5) {
    const bad = withInt.filter((i) => i.interaction!.trim().length < 5);
    if (bad.length > withInt.length * 0.5) out.push({ lineId: bad[0]!.lineId, problem: 'персонаж взаимодействует с предметом менее чем в половине кадров', fix: 'герой берёт, показывает, двигает или использует предмет по смыслу реплики' });
  }
  for (const i of it) {
    if (i.focusY === undefined || !i.subtitlePos) continue;
    const band = subtitleBand(i.subtitlePos);
    if (i.focusY + KEY_HALF > band.y0 && i.focusY - KEY_HALF < band.y1) {
      out.push({ lineId: i.lineId, problem: `ключевой объект (y≈${Math.round(i.focusY)}) пересекается с зоной субтитров «${i.subtitlePos}» (y ${band.y0}–${band.y1})`, fix: `сместить ключевой объект вне полосы y ${band.y0}–${band.y1} или выбрать другую позицию субтитров` });
    }
  }
  return out;
}
