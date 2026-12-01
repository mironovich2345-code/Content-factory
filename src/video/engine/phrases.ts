import { wrapText } from '../props/Props.js';
import type { LineT } from './schema.js';

/**
 * Смысловые фразы субтитров GENNADY 3.0: реплика рассказчика делится по знакам препинания и длине
 * (крупный шрифт — до 2 строк по ~22 символа). Время фразы — из выравнивания по озвучке (line.phrases),
 * иначе пропорционально числу символов внутри реплики.
 */

export const EXPERT_SUB = { fontSize: 62, maxChars: 23, maxLines: 2, phraseMax: 36, phraseMin: 10 } as const;

export function splitPhrases(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur: string[] = [];
  const len = (ws: string[]) => [...ws.join(' ')].length;
  for (const w of words) {
    if (cur.length && len([...cur, w]) > EXPERT_SUB.phraseMax) {
      // короткий служебный хвост («до», «и», «на») переносится в следующую фразу — фраза не обрывается на предлоге
      const carry: string[] = [];
      while (cur.length > 1 && [...cur.at(-1)!].length <= 3 && !/[.,!?…:;—]$/.test(cur.at(-1)!)) carry.unshift(cur.pop()!);
      out.push(cur.join(' '));
      cur = carry;
    }
    cur.push(w);
    const boundary = /[.!?…:;—,]$/.test(w) || w === '—';
    if (boundary && len(cur) >= EXPERT_SUB.phraseMin) {
      out.push(cur.join(' '));
      cur = [];
    }
  }
  if (cur.length) {
    // короткий хвост присоединяется к предыдущей фразе, если влезает
    if (out.length && len(cur) < EXPERT_SUB.phraseMin && [...`${out.at(-1)} ${cur.join(' ')}`].length <= EXPERT_SUB.phraseMax + 6) out[out.length - 1] = `${out.at(-1)} ${cur.join(' ')}`;
    else out.push(cur.join(' '));
  }
  // фраза, не помещающаяся в 2 строки крупного шрифта, делится пополам по словам
  return out.flatMap((p) => {
    if (wrapText(p, EXPERT_SUB.maxChars).length <= EXPERT_SUB.maxLines) return [p];
    const ws = p.split(' ');
    const half = Math.ceil(ws.length / 2);
    return [ws.slice(0, half).join(' '), ws.slice(half).join(' ')];
  });
}

/** Фразы реплики со смещениями от её начала (с). speechSec — длительность звучания (без удержания). */
export function linePhrases(l: Pick<LineT, 'text' | 'd' | 'phrases'>, holdSec = 0.15): { text: string; at: number }[] {
  if (l.phrases?.length) return l.phrases;
  const ps = splitPhrases(l.text);
  const total = ps.reduce((a, p) => a + [...p].length, 0) || 1;
  const speech = Math.max(0.2, l.d - holdSec);
  let acc = 0;
  return ps.map((p) => {
    const at = (acc / total) * speech;
    acc += [...p].length;
    return { text: p, at: Math.round(at * 1000) / 1000 };
  });
}

export function phraseLines(text: string): string[] {
  return wrapText(text, EXPERT_SUB.maxChars);
}
