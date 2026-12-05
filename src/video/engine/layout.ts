import { wrapText } from '../props/Props.js';
import { SAFE } from '../style/tokens.js';

/**
 * Раскладка крупных надписей (заголовки, плашки, штампы, счётчики) с защитой от обрезания по краям кадра.
 * Используется и рендером, и валидатором — расчёты совпадают.
 * Ширина текста оценивается консервативно для Montserrat 800: заглавные и цифры шире строчных.
 */

/** Жёсткие поля кадра: крупный текст не должен заходить ближе к краю. */
export const EDGE = { left: 40, right: 1040 } as const;

export function textWidth(text: string, fontSize: number, letterSpacing = 0): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 0.3;
    else if (/[A-ZА-ЯЁ0-9₽%]/.test(ch)) w += 0.76;
    else if (/[a-zа-яё]/.test(ch)) w += 0.62;
    else w += 0.5;
    w += letterSpacing / fontSize;
  }
  return w * fontSize;
}

export type CaptionStyle = 'title' | 'label' | 'stamp';

const SPEC: Record<CaptionStyle, { fs: number; minFs: number; maxChars: number; pad: number; rotate: number; letterSpacing: number }> = {
  title: { fs: 78, minFs: 50, maxChars: 16, pad: 80, rotate: 0, letterSpacing: 0 },
  label: { fs: 50, minFs: 36, maxChars: 24, pad: 80, rotate: 0, letterSpacing: 0 },
  stamp: { fs: 68, minFs: 44, maxChars: 40, pad: 80, rotate: -8, letterSpacing: 4 },
};

export interface CaptionLayout {
  lines: string[];
  fs: number;
  /** Ширина и высота плашки до поворота. */
  w: number;
  h: number;
  /** Габариты по горизонтали с учётом поворота. */
  left: number;
  right: number;
  /** Помещается ли надпись в поля кадра. */
  fits: boolean;
  rotate: number;
  letterSpacing: number;
}

export function layoutCaption(text: string, style: CaptionStyle, x: number): CaptionLayout {
  const s = SPEC[style];
  const lines = style === 'stamp' ? [text] : wrapText(text, s.maxChars);
  let fs = s.fs;
  for (;;) {
    const ls = style === 'stamp' ? s.letterSpacing : 0;
    const w = Math.max(...lines.map((l) => textWidth(l, fs, ls))) + s.pad;
    const h = style === 'stamp' ? fs * 1.62 : lines.length * fs * 1.18 + 50;
    const rad = (Math.abs(s.rotate) * Math.PI) / 180;
    const bw = w * Math.cos(rad) + h * Math.sin(rad);
    const left = x - bw / 2;
    const right = x + bw / 2;
    const fits = left >= EDGE.left && right <= EDGE.right;
    if (fits || fs <= s.minFs) return { lines, fs, w, h, left, right, fits, rotate: s.rotate, letterSpacing: ls };
    fs -= 2;
  }
}

/** Счётчик (крупное число). */
export function layoutCounter(text: string, x: number, maxFs = 118, minFs = 70): { fs: number; fits: boolean; left: number; right: number } {
  let fs = maxFs;
  for (;;) {
    const w = textWidth(text, fs) + 20;
    const left = x - w / 2;
    const right = x + w / 2;
    const fits = left >= SAFE.left && right <= SAFE.right;
    if (fits || fs <= minFs) return { fs, fits, left, right };
    fs -= 2;
  }
}
