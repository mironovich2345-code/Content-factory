import { execFileSync } from 'node:child_process';
import type { Viseme } from './schema.js';

/**
 * R1: виземы по звуку (не зависит от языка и от синтезатора): энергия → раскрытие рта, доля высоких частот → зубы/шипящие,
 * отношение низких частот к средним → округлость (О/У). Бесплатно, локально. Rhubarb Lip Sync (MIT) — следующий шаг качества.
 */
export function visemesFromAudio(file: string, fps = 30): { t: number; v: Viseme }[] {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { maxBuffer: 1 << 28 });
  const pcm = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
  const sr = 16000; const hop = Math.round(sr / fps); const win = 512;
  const frames: { e: number; hi: number; lo: number; mid: number }[] = [];
  for (let s = 0; s + win < pcm.length; s += hop) {
    let e = 0; for (let i = 0; i < win; i++) { const x = pcm[s + i]! / 32768; e += x * x; }
    e = Math.sqrt(e / win);
    // грубый спектр: суммы модулей ДПФ в полосах (16 частот на полосу — достаточно для классификации)
    const band = (f0: number, f1: number) => { let acc = 0; for (let f = f0; f < f1; f += (f1 - f0) / 8) { let re = 0; let im = 0; const w = 2 * Math.PI * f / sr; for (let i = 0; i < win; i += 2) { const x = pcm[s + i]!; re += x * Math.cos(w * i); im -= x * Math.sin(w * i); } acc += Math.hypot(re, im); } return acc; };
    frames.push({ e, lo: band(150, 900), mid: band(900, 2600), hi: band(3500, 7500) });
  }
  const maxE = Math.max(1e-6, ...frames.map((f) => f.e));
  const out: { t: number; v: Viseme }[] = []; let last: string = ''; let hold = 0;
  frames.forEach((f, i) => {
    const en = f.e / maxE; const tot = f.lo + f.mid + f.hi + 1e-6;
    let v: Viseme;
    if (en < 0.06) v = 'X';
    else if (en < 0.14) v = 'A';
    else if (f.hi / tot > 0.42) v = en > 0.35 ? 'B' : 'G';
    else if (f.lo / tot > 0.62 && f.mid / tot < 0.25) v = en > 0.5 ? 'E' : 'F';
    else if (en > 0.6) v = 'D';
    else if (en > 0.3) v = 'C';
    else v = 'B';
    if (v !== last && (hold >= 2 || last === '')) { out.push({ t: i / fps, v }); last = v; hold = 0; } else hold++;
  });
  if (last !== 'X') out.push({ t: frames.length / fps, v: 'X' });
  return out;
}
