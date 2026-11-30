/**
 * Эмоции → параметры лица. Все параметры числовые, поэтому смена эмоции
 * интерполируется плавно (брови, веки, зрачки, рот), а не переключается картинкой.
 */

export const EMOTIONS = [
  'neutral',
  'confident',
  'surprised',
  'annoyed',
  'tired',
  'sarcastic',
  'pleased',
  'thoughtful',
  'scared',
  'outraged',
] as const;
export type Emotion = (typeof EMOTIONS)[number];

export const EMOTION_LABEL_RU: Record<Emotion, string> = {
  neutral: 'нейтральный',
  confident: 'уверенный',
  surprised: 'удивлённый',
  annoyed: 'раздражённый',
  tired: 'уставший',
  sarcastic: 'саркастичный',
  pleased: 'довольный',
  thoughtful: 'задумчивый',
  scared: 'испуганный',
  outraged: 'возмущённый',
};

export interface FaceParams {
  /** Наклон бровей, °: + внутренние концы вниз (злость), − вверх (грусть/испуг). */
  browTiltL: number;
  browTiltR: number;
  /** Вертикальный сдвиг бровей: − выше. */
  browLiftL: number;
  browLiftR: number;
  /** Верхнее веко: 0 — открыто, 1 — закрыто. */
  lidL: number;
  lidR: number;
  /** Нижнее веко (прищур/улыбка глазами). */
  lowerLid: number;
  /** Размер зрачка (1 — обычный). */
  pupil: number;
  /** Улыбка: −1 хмурый … 1 широкая. */
  smile: number;
  /** Асимметрия рта (ухмылка): + правый угол выше. */
  smirk: number;
  /** Ширина рта (1 — обычная). */
  mouthWidth: number;
  /** Открытость рта в покое (речь добавляется сверху). */
  mouthOpen: number;
  /** Взгляд по умолчанию (−1…1). */
  lookX: number;
  lookY: number;
  /** Капля пота (испуг/стресс), 0…1. */
  sweat: number;
  /** Румянец гнева, 0…1. */
  flush: number;
  /** Мешки под глазами, 0…1. */
  bags: number;
}

const base: FaceParams = {
  browTiltL: 0,
  browTiltR: 0,
  browLiftL: 0,
  browLiftR: 0,
  lidL: 0.18,
  lidR: 0.18,
  lowerLid: 0,
  pupil: 1,
  smile: 0.05,
  smirk: 0,
  mouthWidth: 1,
  mouthOpen: 0,
  lookX: 0,
  lookY: 0,
  sweat: 0,
  flush: 0,
  bags: 0,
};

export const EMOTION_PARAMS: Record<Emotion, FaceParams> = {
  neutral: { ...base },
  confident: { ...base, browTiltL: 6, browTiltR: 2, browLiftR: -4, lidL: 0.32, lidR: 0.32, smile: 0.45, smirk: 0.5, pupil: 0.95 },
  surprised: { ...base, browLiftL: -26, browLiftR: -26, browTiltL: -6, browTiltR: -6, lidL: 0, lidR: 0, pupil: 0.62, smile: 0, mouthOpen: 0.55, mouthWidth: 0.55 },
  annoyed: { ...base, browTiltL: 18, browTiltR: 18, browLiftL: 6, browLiftR: 6, lidL: 0.38, lidR: 0.38, smile: -0.45, mouthWidth: 0.8, lookX: 0.35 },
  tired: { ...base, browTiltL: -12, browTiltR: -12, browLiftL: 6, browLiftR: 6, lidL: 0.58, lidR: 0.58, smile: -0.25, pupil: 0.9, bags: 1, lookY: 0.25 },
  sarcastic: { ...base, browTiltL: 10, browLiftL: 4, browTiltR: -8, browLiftR: -20, lidL: 0.5, lidR: 0.3, smile: 0.3, smirk: 0.9, lookX: 0.4 },
  pleased: { ...base, browTiltL: -4, browTiltR: -4, browLiftL: -6, browLiftR: -6, lidL: 0.22, lidR: 0.22, lowerLid: 0.35, smile: 0.9, mouthWidth: 1.15 },
  thoughtful: { ...base, browTiltL: -6, browLiftL: -10, browTiltR: 8, browLiftR: 2, lidL: 0.3, lidR: 0.3, smile: -0.05, smirk: -0.4, mouthWidth: 0.7, lookX: 0.55, lookY: -0.55 },
  scared: { ...base, browTiltL: -20, browTiltR: -20, browLiftL: -22, browLiftR: -22, lidL: 0, lidR: 0, pupil: 0.5, smile: -0.5, mouthOpen: 0.35, mouthWidth: 0.85, sweat: 1 },
  outraged: { ...base, browTiltL: 28, browTiltR: 28, browLiftL: 10, browLiftR: 10, lidL: 0.12, lidR: 0.12, pupil: 0.75, smile: -0.8, mouthOpen: 0.45, mouthWidth: 1.05, flush: 1 },
};

export function mixFace(a: FaceParams, b: FaceParams, k: number): FaceParams {
  const out = { ...a };
  for (const key of Object.keys(a) as (keyof FaceParams)[]) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}
