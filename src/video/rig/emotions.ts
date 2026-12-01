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
  'suspicious',
  'embarrassed',
  'nervousLaugh',
  'despair',
  'asleep',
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
  suspicious: 'недоверчивый',
  embarrassed: 'смущённый',
  nervousLaugh: 'нервный смех',
  despair: 'отчаяние',
  asleep: 'спит',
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
  /** Размер глаз (1 — обычный): широко раскрытые от удивления/испуга. */
  eyeScale: number;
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
  eyeScale: 1,
};

export const EMOTION_PARAMS: Record<Emotion, FaceParams> = {
  neutral: { ...base },
  confident: { ...base, browTiltL: 6, browTiltR: 2, browLiftR: -4, lidL: 0.32, lidR: 0.32, smile: 0.45, smirk: 0.5, pupil: 0.95 },
  surprised: { ...base, browLiftL: -34, browLiftR: -34, browTiltL: -8, browTiltR: -8, lidL: 0, lidR: 0, pupil: 0.55, smile: 0, mouthOpen: 0.7, mouthWidth: 0.6, eyeScale: 1.28 },
  annoyed: { ...base, browTiltL: 22, browTiltR: 22, browLiftL: 8, browLiftR: 8, lidL: 0.42, lidR: 0.42, smile: -0.55, smirk: -0.3, mouthWidth: 0.8, lookX: 0.4 },
  tired: { ...base, browTiltL: -14, browTiltR: -14, browLiftL: 8, browLiftR: 8, lidL: 0.64, lidR: 0.64, smile: -0.3, pupil: 0.9, bags: 1, lookY: 0.3, eyeScale: 0.95 },
  sarcastic: { ...base, browTiltL: 12, browLiftL: 6, browTiltR: -10, browLiftR: -28, lidL: 0.55, lidR: 0.3, smile: 0.35, smirk: 1, lookX: 0.45 },
  pleased: { ...base, browTiltL: -6, browTiltR: -6, browLiftL: -10, browLiftR: -10, lidL: 0.22, lidR: 0.22, lowerLid: 0.42, smile: 1, mouthWidth: 1.25, mouthOpen: 0.2 },
  thoughtful: { ...base, browTiltL: -6, browLiftL: -10, browTiltR: 8, browLiftR: 2, lidL: 0.3, lidR: 0.3, smile: -0.05, smirk: -0.4, mouthWidth: 0.7, lookX: 0.55, lookY: -0.55 },
  scared: { ...base, browTiltL: -24, browTiltR: -24, browLiftL: -28, browLiftR: -28, lidL: 0, lidR: 0, pupil: 0.42, smile: -0.6, mouthOpen: 0.45, mouthWidth: 0.9, sweat: 1, eyeScale: 1.32 },
  outraged: { ...base, browTiltL: 32, browTiltR: 32, browLiftL: 12, browLiftR: 12, lidL: 0.1, lidR: 0.1, pupil: 0.7, smile: -0.9, mouthOpen: 0.6, mouthWidth: 1.15, flush: 1, eyeScale: 1.12 },
  // GENNADY VISUAL 2.0
  suspicious: { ...base, browTiltL: 18, browLiftL: 6, browTiltR: 4, browLiftR: -6, lidL: 0.6, lidR: 0.5, lowerLid: 0.35, smile: -0.25, smirk: -0.5, mouthWidth: 0.7, lookX: 0.6, pupil: 0.85 },
  embarrassed: { ...base, browTiltL: -12, browTiltR: -12, browLiftL: -6, browLiftR: -6, lidL: 0.35, lidR: 0.35, smile: 0.25, smirk: 0.3, mouthWidth: 0.75, lookX: -0.5, lookY: 0.45, flush: 0.55, sweat: 0.5 },
  nervousLaugh: { ...base, browTiltL: -18, browTiltR: -18, browLiftL: -16, browLiftR: -16, lidL: 0.1, lidR: 0.1, lowerLid: 0.2, smile: 0.85, mouthWidth: 1.2, mouthOpen: 0.35, pupil: 0.6, sweat: 1, eyeScale: 1.1 },
  asleep: { ...base, browTiltL: -4, browTiltR: -4, browLiftL: 6, browLiftR: 6, lidL: 1, lidR: 1, smile: 0.1, mouthWidth: 0.6, mouthOpen: 0.12 },
  despair: { ...base, browTiltL: -28, browTiltR: -28, browLiftL: -14, browLiftR: -14, lidL: 0.5, lidR: 0.5, smile: -0.8, mouthWidth: 0.85, mouthOpen: 0.15, lookY: 0.6, bags: 1, pupil: 0.9 },
};

export function mixFace(a: FaceParams, b: FaceParams, k: number): FaceParams {
  const out = { ...a };
  for (const key of Object.keys(a) as (keyof FaceParams)[]) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}
