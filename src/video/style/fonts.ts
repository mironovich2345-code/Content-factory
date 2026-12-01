import { continueRender, delayRender, staticFile } from 'remotion';
import { FONT_FAMILY } from './tokens.js';

/**
 * Диапазоны символов встроенных шрифтов (как в Google Fonts). Символ вне диапазонов Chromium берёт из системного
 * запасного шрифта — он разный в разных сборках Chromium (CF-03.1.1: знак «−» U+2212 отличался на сервере и локально).
 * Валидатор эпизода отклоняет тексты с такими символами.
 */
export const FONT_RANGES = {
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+20BD,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
} as const;

const parsedRanges: [number, number][] = Object.values(FONT_RANGES)
  .flatMap((r) => r.split(','))
  .map((part) => {
    const [a, b] = part.replace('U+', '').split('-');
    return [parseInt(a!, 16), parseInt(b ?? a!, 16)] as [number, number];
  });

/** Есть ли символ во встроенных шрифтах (пробельные и управляющие символы не проверяются). */
export function inEmbeddedFont(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (cp <= 0x20) return true;
  return parsedRanges.some(([a, b]) => cp >= a && cp <= b);
}

/** Загрузка встроенного Montserrat (OFL) с кириллицей: одинаковый вид локально и на Railway. */
let loaded = false;
export function ensureFonts(): void {
  if (loaded || typeof document === 'undefined') return;
  loaded = true;
  const handle = delayRender('fonts');
  const faces = [
    ['montserrat-cyrillic-600-normal.woff2', '600', FONT_RANGES.cyrillic],
    ['montserrat-latin-600-normal.woff2', '600', FONT_RANGES.latin],
    ['montserrat-cyrillic-800-normal.woff2', '800', FONT_RANGES.cyrillic],
    ['montserrat-latin-800-normal.woff2', '800', FONT_RANGES.latin],
  ] as const;
  Promise.all(
    faces.map(([file, weight, range]) => {
      const f = new FontFace(FONT_FAMILY, `url(${staticFile(`fonts/${file}`)}) format('woff2')`, { weight, unicodeRange: range });
      return f.load().then((ff) => document.fonts.add(ff));
    }),
  )
    .then(() => continueRender(handle))
    .catch((e) => {
      console.error('font load failed', e);
      continueRender(handle);
    });
}
