/**
 * Визуальный стандарт мультвселенной Геннадия — «gennady-editorial-v1».
 *
 * Минималистичная редакционная 2D-графика: плоские заливки, единая чёрная обводка,
 * ограниченная палитра (кремовый, чёрный, серый, красный), чистые композиции.
 * ВСЕ цвета персонажей, реквизита и локаций берутся только отсюда (проверяется тестом).
 */

export const STYLE_ID = 'gennady-editorial-v1' as const;

export const PALETTE = {
  // кремовые
  cream: '#F3EBDD',
  creamLight: '#FBF7EF',
  creamDark: '#E4D8C4',
  paper: '#EADFCB',
  // чёрные
  ink: '#1B1B1B',
  suit: '#222222',
  suitLight: '#3A3A3A',
  // серые
  grey900: '#4A4A4A',
  grey700: '#6E6E6E',
  grey500: '#8F8F8F',
  grey400: '#A6A6A6',
  grey300: '#BEBEBE',
  grey200: '#D6D3CD',
  // красные
  red: '#C8232C',
  redDark: '#8E161D',
  redSoft: '#E07A73',
} as const;

export type PaletteColor = (typeof PALETTE)[keyof typeof PALETTE];
export const PALETTE_VALUES: readonly string[] = Object.values(PALETTE);

/** Единая толщина обводки (в единицах персонажа ≈ 1 px при масштабе 1). */
export const STROKE = { main: 7, thin: 4, hair: 2.5 } as const;

export const FONT_FAMILY = 'Montserrat';

export const FRAME = { width: 1080, height: 1920, fps: 30 } as const;

/**
 * Безопасные зоны вертикального видео (интерфейсы Reels/Shorts перекрывают края):
 * сверху ~220 px, снизу ~380 px, по бокам 60 px.
 */
export const SAFE = { top: 220, bottom: 1920 - 380, left: 60, right: 1080 - 60 } as const;
