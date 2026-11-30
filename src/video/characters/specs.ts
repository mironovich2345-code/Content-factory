import { PALETTE as P } from '../style/tokens.js';

/**
 * Персонажи мультвселенной. Все — антропоморфные животные (и один ИИ) в едином
 * редакционном стиле; отличаются силуэтом, головой, одеждой и характером.
 * Геннадий — главный герой; его фирменные признаки (серый кот, чёрный костюм,
 * белая рубашка, красный галстук) больше ни у кого не повторяются полностью.
 */

export type Species = 'cat' | 'bulldog' | 'fox' | 'owl' | 'rabbit' | 'robot';
export type Extra = 'headset' | 'glasses' | 'lanyard' | 'pocketSquare' | 'cardigan' | 'rolledSleeves' | 'chestLight';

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
