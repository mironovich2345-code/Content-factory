import { continueRender, delayRender, staticFile } from 'remotion';
import { FONT_FAMILY } from './tokens.js';

/** Загрузка встроенного Montserrat (OFL) с кириллицей: одинаковый вид локально и на Railway. */
let loaded = false;
export function ensureFonts(): void {
  if (loaded || typeof document === 'undefined') return;
  loaded = true;
  const handle = delayRender('fonts');
  const faces = [
    ['montserrat-cyrillic-600-normal.woff2', '600', 'U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['montserrat-latin-600-normal.woff2', '600', 'U+0000-00FF,U+2000-206F,U+20AC,U+20BD'],
    ['montserrat-cyrillic-800-normal.woff2', '800', 'U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['montserrat-latin-800-normal.woff2', '800', 'U+0000-00FF,U+2000-206F,U+20AC,U+20BD'],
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
