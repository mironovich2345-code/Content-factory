import type { Finding } from './config.js';

export const detailLimit = 32;
export const reportBytes = 256 * 1024;
export const short = (s: string, n = 256) => (s.length <= n ? s : s.slice(0, n - 1) + '…');

// Keep a late failure even if warnings have filled the display budget.
export function diagnostics() {
  const issues: Finding[] = [];
  let hidden = 0;
  function push(f: Finding) {
    if (issues.length < detailLimit) issues.push(f);
    else {
      hidden++;
      if (f.severity === 'FAIL') {
        const i = issues.findLastIndex((x) => x.severity === 'WARNING');
        if (i >= 0) issues[i] = f;
      }
    }
  }
  return {
    issues,
    push,
    get hidden() {
      return hidden;
    },
  };
}

// Encode raw HTML, link syntax, table delimiters and block-level punctuation.
// Keep each value on one line even when it came from malformed JSON.
export function markdown(s: string) {
  return short(s)
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[!-/:-@[-`{-~]/g, (c) => '&#' + c.charCodeAt(0) + ';');
}
