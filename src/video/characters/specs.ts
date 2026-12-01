import { PALETTE as P } from '../style/tokens.js';

/**
 * Персонажи мультвселенной. Все — антропоморфные животные (и один ИИ) в едином
 * редакционном стиле; отличаются силуэтом, головой, одеждой и характером.
 * Геннадий — главный герой; его фирменные признаки (серый кот, чёрный костюм,
 * белая рубашка, красный галстук) больше ни у кого не повторяются полностью.
 */

export type Species = 'cat' | 'bulldog' | 'fox' | 'owl' | 'rabbit' | 'robot';
export type Extra = 'headset' | 'glasses' | 'lanyard' | 'pocketSquare' | 'cardigan' | 'rolledSleeves' | 'chestLight' | 'expertGlasses' | 'quiff' | 'pens';

export interface CharacterSpec {
  id: string;
  name: string;
  role: string;
  personality: string;
  species: Species;
  fur: string;
  furDark: string;
  muzzle: string;
  /** Пиджак (null — без пиджака, рукава цвета рубашки). */
  jacket: string | null;
  jacketLapel: string;
  shirt: string;
  tie: string | null;
  trousers: string;
  shoes: string;
  extras: readonly Extra[];
  build: {
    shoulder: number; // полуширина плеч
    hip: number; // полуширина бёдер
    torso: number; // высота корпуса
    leg: number; // длина ноги
    belly: number; // выпуклость живота
    headScale: number;
    armLen: number;
  };
  tail: boolean;
  /** GENNADY 3.1: стилизация образа (варианты внешности на согласование). Без поля — классический образ. */
  look?: LookParams;
}

/** Параметры стилизации: пропорции и сила мимики. 1 — как у классического образа. */
export interface LookParams {
  /** Масштаб тела (ноги, корпус, руки) по ширине и высоте относительно ступней. */
  bodyX: number;
  bodyY: number;
  /** Усиление мимики: отклонение лица от нейтрального умножается (брови, рот, глаза, речь). */
  faceGain: number;
  /** Базовый размер глаз и ширина рта. */
  eyeSize: number;
  mouthWidth: number;
  /** Толщина бровей, px. */
  browWidth: number;
  /** Галстук: ширина и длина. */
  tieScale: number;
  /** Постоянная ухмылка эксперта (0…1). */
  baseSmirk: number;
}

export const CHARACTERS: Record<string, CharacterSpec> = {
  gennady: {
    id: 'gennady',
    name: 'Геннадий',
    role: 'Главный герой, эксперт по работе и карьере',
    personality: 'Взрослый, ироничный, спокойный. Объясняет сложное простыми словами, не терпит глупых решений.',
    species: 'cat',
    fur: P.grey500,
    furDark: P.grey700,
    muzzle: P.grey200,
    jacket: P.suit,
    jacketLapel: P.suitLight,
    shirt: P.creamLight,
    tie: P.red,
    trousers: P.suit,
    shoes: P.ink,
    extras: [],
    build: { shoulder: 140, hip: 112, torso: 270, leg: 400, belly: 0, headScale: 1, armLen: 1 },
    tail: true,
  },
  boss: {
    id: 'boss',
    name: 'Руководитель',
    role: 'Владелец компании',
    personality: 'Самоуверенный, импульсивный, любит экономию и громкие решения.',
    species: 'bulldog',
    fur: P.grey700,
    furDark: P.grey900,
    muzzle: P.grey400,
    jacket: P.suit,
    jacketLapel: P.suitLight,
    shirt: P.cream,
    tie: P.grey900,
    trousers: P.suit,
    shoes: P.ink,
    extras: ['pocketSquare'],
    build: { shoulder: 176, hip: 168, torso: 280, leg: 330, belly: 34, headScale: 1.08, armLen: 0.95 },
    tail: false,
  },
  sales: {
    id: 'sales',
    name: 'Менеджер по продажам',
    role: 'Отдел продаж',
    personality: 'Энергичный, хитроватый, говорит быстро и всегда «закрывает сделку».',
    species: 'fox',
    fur: P.redDark,
    furDark: P.ink,
    muzzle: P.creamLight,
    jacket: P.grey500,
    jacketLapel: P.grey700,
    shirt: P.creamLight,
    tie: P.ink,
    trousers: P.grey700,
    shoes: P.ink,
    extras: ['headset'],
    build: { shoulder: 120, hip: 96, torso: 270, leg: 430, belly: 0, headScale: 0.95, armLen: 1.02 },
    tail: true,
  },
  client: {
    id: 'client',
    name: 'Клиент',
    role: 'Покупатель',
    personality: 'Вдумчивый и придирчивый. Задаёт неудобные вопросы и замечает мелочи.',
    species: 'owl',
    fur: P.grey400,
    furDark: P.grey700,
    muzzle: P.creamDark,
    jacket: P.grey300,
    jacketLapel: P.grey400,
    shirt: P.cream,
    tie: null,
    trousers: P.grey900,
    shoes: P.ink,
    extras: ['glasses', 'cardigan'],
    build: { shoulder: 150, hip: 150, torso: 250, leg: 300, belly: 26, headScale: 1.05, armLen: 0.85 },
    tail: false,
  },
  employee: {
    id: 'employee',
    name: 'Офисный сотрудник',
    role: 'Специалист',
    personality: 'Уставший, но добросовестный. Знает, где что лежит и почему всё работает.',
    species: 'rabbit',
    fur: P.creamDark,
    furDark: P.grey400,
    muzzle: P.creamLight,
    jacket: null,
    jacketLapel: P.grey300,
    shirt: P.creamLight,
    tie: P.grey700,
    trousers: P.grey700,
    shoes: P.ink,
    extras: ['lanyard', 'rolledSleeves'],
    build: { shoulder: 118, hip: 100, torso: 280, leg: 420, belly: 0, headScale: 0.95, armLen: 1 },
    tail: false,
  },
  ai: {
    id: 'ai',
    name: 'ИИ-помощник',
    role: 'Искусственный интеллект',
    personality: 'Вежливый, буквальный и очень уверенный в себе. Делает ровно то, что сказано.',
    species: 'robot',
    fur: P.grey200,
    furDark: P.grey400,
    muzzle: P.ink,
    jacket: null,
    jacketLapel: P.grey300,
    shirt: P.grey200,
    tie: null,
    trousers: P.grey400,
    shoes: P.grey900,
    extras: ['chestLight'],
    build: { shoulder: 130, hip: 104, torso: 260, leg: 380, belly: 0, headScale: 1, armLen: 1 },
    tail: false,
  },
};

export type CharacterId = keyof typeof CHARACTERS;
export const CHARACTER_IDS = Object.keys(CHARACTERS) as CharacterId[];

// ---------------------------------------------------------------- GENNADY 3.1: варианты внешности

export const GENNADY_LOOKS = ['classic', 'chibi', 'expressive', 'caricature'] as const;
export type LookId = (typeof GENNADY_LOOKS)[number];

export interface LookVariant {
  id: LookId;
  letter: string;
  title: string;
  /** Короткая подпись для листов и кнопок. */
  short: string;
  idea: string;
  build: Partial<CharacterSpec['build']>;
  look?: LookParams;
  extras?: readonly Extra[];
}

const NEUTRAL_LOOK: LookParams = { bodyX: 1, bodyY: 1, faceGain: 1, eyeSize: 1, mouthWidth: 1, browWidth: 10, tieScale: 1, baseSmirk: 0 };

/**
 * Три варианта образа на согласование владельцу (+ текущий классический). Фирменные признаки сохраняются во всех:
 * серый кот, чёрный костюм, белая рубашка, красный галстук. До выбора владельца во всех роликах — classic.
 */
export const LOOK_VARIANTS: Record<LookId, LookVariant> = {
  classic: { id: 'classic', letter: '0', title: 'Классический (текущий)', short: 'Сейчас', idea: 'Текущая модель GENNADY 3.0 — без изменений.', build: {} },
  chibi: {
    id: 'chibi',
    letter: 'А',
    title: 'Большая голова', short: 'А. Большая голова',
    idea: 'Увеличенная голова и компактное тело: лицо и эмоции читаются даже на маленьком экране телефона, силуэт узнаётся с первого кадра.',
    build: { headScale: 1.55 },
    look: { ...NEUTRAL_LOOK, bodyX: 0.9, bodyY: 0.66, eyeSize: 1.18, mouthWidth: 1.1 },
  },
  expressive: {
    id: 'expressive',
    letter: 'Б',
    title: 'Гипертрофированная мимика', short: 'Б. Сверхмимика',
    idea: 'Пропорции почти прежние, но лицо работает как у героя скетч-мультфильма: огромные глаза, брови «летают», рот раскрывается вдвое, реакции читаются мгновенно.',
    build: { headScale: 1.18 },
    look: { ...NEUTRAL_LOOK, faceGain: 1.9, eyeSize: 1.3, mouthWidth: 1.3, browWidth: 15 },
  },
  caricature: {
    id: 'caricature',
    letter: 'В',
    title: 'Карикатурный офисный эксперт', short: 'В. Шарж-эксперт',
    idea: 'Шарж на «эксперта из совещаний»: широкие плечи, тонкие ноги, массивные квадратные очки, хохолок, ручки в кармане, гигантский галстук и вечная ухмылка.',
    build: { headScale: 1.25, shoulder: 168, hip: 104 },
    look: { ...NEUTRAL_LOOK, bodyX: 1.04, bodyY: 0.9, faceGain: 1.3, eyeSize: 1.05, mouthWidth: 1.15, browWidth: 13, tieScale: 1.7, baseSmirk: 0.45 },
    extras: ['expertGlasses', 'quiff', 'pens'],
  },
};

/** Спецификация персонажа с учётом выбранного образа (образ меняет только Геннадия). */
export function specFor(characterId: string, look?: LookId): CharacterSpec {
  const base = CHARACTERS[characterId] ?? CHARACTERS.gennady!;
  if (base.id !== 'gennady' || !look || look === 'classic') return base;
  const v = LOOK_VARIANTS[look];
  return { ...base, build: { ...base.build, ...v.build }, extras: [...base.extras, ...(v.extras ?? [])], ...(v.look ? { look: v.look } : {}) };
}

/** Центр головы над ступнями, px (для значков и обхода лица субтитрами). Классические пропорции — как прежде. */
export function headCenterOf(spec: CharacterSpec): number {
  if (spec.species === 'rabbit') return 1050;
  if (!spec.look) return 900;
  return 720 * spec.look.bodyY + 180 * spec.build.headScale;
}
/** Макушка (кончики ушей) над ступнями, px. */
export function headTopOf(spec: CharacterSpec): number {
  if (spec.species === 'rabbit') return 1260;
  if (!spec.look) return 1110;
  return headCenterOf(spec) + 210 * spec.build.headScale;
}
