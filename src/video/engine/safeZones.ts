import { SAFE } from '../style/tokens.js';
import { textWidth } from './layout.js';
import { EXPERT_SUB, phraseLines } from './phrases.js';

/**
 * CF-07.3.2: ЕДИНЫЙ стандарт безопасных зон. Его используют движок (положение субтитров), валидаторы эпизода,
 * проверка компоновки, визуальный редактор и промпт GPT-QC (числа берутся отсюда, а не пишутся вручную в нескольких местах).
 * Система координат — кадр 1080×1920, начало слева сверху.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Края кадра, перекрываемые интерфейсом Reels/Shorts: сверху 220, снизу 380, по бокам 60 px. */
export const SAFE_ZONES = {
  frame: { width: 1080, height: 1920 },
  top: SAFE.top,
  bottom: SAFE.bottom,
  left: SAFE.left,
  right: SAFE.right,
  /** Запас между нижним краем субтитра и границей зоны: субтитры не «прилипают» к интерфейсу платформы. */
  subtitleMargin: 20,
} as const;

export const SAFE_BOX: Box = { x: SAFE.left, y: SAFE.top, w: SAFE.right - SAFE.left, h: SAFE.bottom - SAFE.top };

/** Параметры начертания субтитра (должны совпадать с отрисовкой в EpisodeVideo.ExpertSubtitle). */
export const SUBTITLE_STYLE = {
  fontSize: EXPERT_SUB.fontSize,
  lineHeight: 1.15,
  /** Толщина обводки (strokeWidth в SVG): наружу уходит половина. */
  stroke: 11,
  /** Верх первой строки: baseline = top + 0.95·fs. */
  firstBaseline: 0.95,
  /** Высота заглавной буквы/выносных элементов над baseline и нижние выносные — доли кегля. */
  ascent: 0.78,
  descent: 0.27,
  /** Запас на ширину жирного начертания (Montserrat 800 шире оценки textWidth). */
  widthFactor: 1.06,
  /** Максимальный масштаб анимации появления (s = 0.92…1.0): выше 1 не бывает. */
  maxScale: 1,
} as const;

/** Положение фразы: нижний край (bottom — якорь снизу), верхний край (top) или центр (middle). */
export type SubtitlePos = 'bottom' | 'top' | 'middle';
export const SUBTITLE_ANCHOR: Record<SubtitlePos, number> = { bottom: SAFE.bottom - SAFE_ZONES.subtitleMargin, top: 250, middle: 1080 };

/** Габариты блока фразы (логика размещения: пересечения с лицами и графикой). */
export function subtitleLayoutBox(text: string, pos: SubtitlePos, speaker = false): Box {
  const lines = phraseLines(text);
  const fs = SUBTITLE_STYLE.fontSize;
  const w = Math.min(1040, Math.max(...lines.map((l) => [...l].length)) * fs * 0.66 + 40);
  const h = lines.length * fs * SUBTITLE_STYLE.lineHeight + 20 + (speaker ? 40 : 0);
  const y = pos === 'bottom' ? SUBTITLE_ANCHOR.bottom - h : pos === 'top' ? SUBTITLE_ANCHOR.top : SUBTITLE_ANCHOR.middle - h / 2;
  return { x: 540 - w / 2, y, w, h };
}

/**
 * ФАКТИЧЕСКИЕ границы нарисованного текста: шрифт (кегль, начертание), обводка, число строк, подпись говорящего,
 * анимация (масштаб не выше 1). Именно эти границы сравниваются с безопасной зоной и передаются GPT-QC.
 */
export function subtitleInk(text: string, pos: SubtitlePos, speaker = false): Box {
  const s = SUBTITLE_STYLE;
  const lines = phraseLines(text);
  const box = subtitleLayoutBox(text, pos, speaker);
  const top0 = box.y + (speaker ? 40 : 0);
  const widest = Math.max(...lines.map((l) => textWidth(l, s.fontSize) * s.widthFactor));
  const half = (widest + s.stroke) / 2;
  const top = top0 + s.fontSize * s.firstBaseline - s.fontSize * s.ascent - s.stroke / 2;
  const bottom = top0 + s.fontSize * s.firstBaseline + (lines.length - 1) * s.fontSize * s.lineHeight + s.fontSize * s.descent + s.stroke / 2;
  // подпись говорящего — над первой строкой
  const t = speaker ? box.y + 28 - 28 * 0.8 - 3 : top;
  return { x: 540 - half, y: Math.min(top, t), w: half * 2, h: bottom - Math.min(top, t) };
}

export interface ZoneViolation {
  side: 'left' | 'right' | 'top' | 'bottom';
  /** На сколько пикселей выходит за границу. */
  px: number;
}

export function zoneViolations(box: Box, zone: Box = SAFE_BOX): ZoneViolation[] {
  const out: ZoneViolation[] = [];
  if (box.x < zone.x - 0.5) out.push({ side: 'left', px: Math.round(zone.x - box.x) });
  if (box.x + box.w > zone.x + zone.w + 0.5) out.push({ side: 'right', px: Math.round(box.x + box.w - (zone.x + zone.w)) });
  if (box.y < zone.y - 0.5) out.push({ side: 'top', px: Math.round(zone.y - box.y) });
  if (box.y + box.h > zone.y + zone.h + 0.5) out.push({ side: 'bottom', px: Math.round(box.y + box.h - (zone.y + zone.h)) });
  return out;
}

/** Описание стандарта для промпта GPT-QC и редактора раскадровки: точные числа вместо «примерно 300 px». */
export function safeZoneBrief(): string {
  const z = SAFE_ZONES;
  return [
    `Кадр ${z.frame.width}×${z.frame.height}, координаты в пикселях от левого верхнего угла. Безопасная зона: x ${z.left}…${z.right}, y ${z.top}…${z.bottom}.`,
    `Интерфейс платформ перекрывает: верх y<${z.top}, низ y>${z.bottom} (нижние ${z.frame.height - z.bottom} px), края x<${z.left} и x>${z.right}.`,
    `Субтитры: кегль ${SUBTITLE_STYLE.fontSize} px, обводка ${SUBTITLE_STYLE.stroke} px, нижний якорь y=${SUBTITLE_ANCHOR.bottom} (запас ${z.subtitleMargin} px до границы ${z.bottom}).`,
  ].join('\n');
}
