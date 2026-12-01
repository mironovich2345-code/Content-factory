/**
 * Позы → углы суставов. Рука описывается двумя числами:
 *  raise — подъём плеча наружу, ° (0 — рука вдоль тела);
 *  bend  — сгиб локтя внутрь/вверх, ° (отрицательный — предплечье наружу).
 * Позы интерполируются так же плавно, как эмоции.
 */

export const POSES = ['stand', 'sit', 'crossArms', 'explain', 'point', 'phone', 'computer', 'shrug', 'sitPhone'] as const;
export type Pose = (typeof POSES)[number];

export const POSE_LABEL_RU: Record<Pose, string> = {
  stand: 'стоит',
  sit: 'сидит за столом',
  crossArms: 'скрещивает руки',
  explain: 'объясняет',
  point: 'показывает пальцем',
  phone: 'смотрит в телефон',
  computer: 'работает за компьютером',
  shrug: 'пожимает плечами',
  sitPhone: 'сидит (в кровати, в кресле) и смотрит в телефон',
};

export type Hand = 'paw' | 'open' | 'point' | 'phone' | 'fist';

export interface PoseParams {
  /** Правая (для зрителя) рука. */
  rRaise: number;
  rBend: number;
  /** Левая (для зрителя) рука. */
  lRaise: number;
  lBend: number;
  /** Подъём плеч (пожатие), px. */
  shoulderLift: number;
  /** Наклон корпуса, °. */
  lean: number;
  /** Наклон головы, °. */
  headTilt: number;
  /** Сидит: 0/1 (ноги укорачиваются, корпус опускается). */
  sit: number;
  /** Жестикуляция: амплитуда колебания правой руки. */
  gesture: number;
  /** Набор текста: амплитуда колебания кистей. */
  typing: number;
  /** Взгляд вниз (телефон, ноутбук). */
  lookDown: number;
  /** Скрещённые руки: предплечья рисуются поверх корпуса. */
  crossed: number;
}

export const POSE_HANDS: Record<Pose, { r: Hand; l: Hand }> = {
  stand: { r: 'paw', l: 'paw' },
  sit: { r: 'paw', l: 'paw' },
  crossArms: { r: 'fist', l: 'fist' },
  explain: { r: 'open', l: 'paw' },
  point: { r: 'point', l: 'paw' },
  phone: { r: 'phone', l: 'paw' },
  sitPhone: { r: 'phone', l: 'paw' },
  computer: { r: 'paw', l: 'paw' },
  shrug: { r: 'open', l: 'open' },
};

const base: PoseParams = { rRaise: 6, rBend: 4, lRaise: 6, lBend: 4, shoulderLift: 0, lean: 0, headTilt: 0, sit: 0, gesture: 0, typing: 0, lookDown: 0, crossed: 0 };

export const POSE_PARAMS: Record<Pose, PoseParams> = {
  stand: { ...base },
  sit: { ...base, sit: 1, rRaise: 14, rBend: 58, lRaise: 14, lBend: 58 },
  crossArms: { ...base, rRaise: 8, rBend: 128, lRaise: 8, lBend: 128, crossed: 1, headTilt: -3 },
  explain: { ...base, rRaise: 52, rBend: 78, lRaise: 8, lBend: 14, gesture: 1, lean: -2 },
  point: { ...base, rRaise: 96, rBend: -4, lRaise: 6, lBend: 8, lean: -3 },
  phone: { ...base, rRaise: 12, rBend: 132, lRaise: 6, lBend: 6, lookDown: 1, headTilt: 6 },
  sitPhone: { ...base, sit: 1, rRaise: 12, rBend: 132, lRaise: 10, lBend: 40, lookDown: 1, headTilt: 6 },
  computer: { ...base, sit: 1, rRaise: 18, rBend: 92, lRaise: 18, lBend: 92, typing: 1, lookDown: 0.5 },
  shrug: { ...base, rRaise: 42, rBend: -78, lRaise: 42, lBend: -78, shoulderLift: 18, headTilt: 8 },
};

export function mixPose(a: PoseParams, b: PoseParams, k: number): PoseParams {
  const out = { ...a };
  for (const key of Object.keys(a) as (keyof PoseParams)[]) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}
