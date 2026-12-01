import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { speechkitChars } from '../adapters/pricing.js';
import { splitPhrases } from '../video/engine/phrases.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { episodeLines } from './voicing.js';

const execFileP = promisify(execFile);

/**
 * Связная озвучка рассказчика (GENNADY 3.0).
 *
 * Экономия: SpeechKit тарифицирует каждые начатые 250 символов ЗАПРОСА. Реплика из 40 символов стоит столько же,
 * сколько из 250. Поэтому соседние реплики рассказчика объединяются в один запрос (≤ 250 символов), а полученная запись
 * режется на реплики по фактическим паузам речи (silencedetect). Это даёт естественную интонацию связного текста
 * и в 3–5 раз меньше запросов. Реплики других персонажей по-прежнему — отдельные запросы со своим профилем голоса.
 *
 * Выравнивание: границы реплик ищутся среди пауз записи рядом с ожидаемой позицией (по доле символов).
 * Если пауза не найдена, используется ожидаемая позиция, а способ выравнивания пишется в отчёт.
 * Фразы субтитров внутри реплики привязываются к коротким паузам на запятых и тире.
 */

export interface ChunkLine {
  scene: number;
  line: number;
  actor: string;
  character: string;
  text: string;
}

export interface NarrationChunk {
  lines: ChunkLine[];
  text: string;
}

/** Деление реплик эпизода на запросы: рассказчик — связными блоками ≤ maxChars, остальные — по одной реплике. */
export function planNarrationChunks(ep: EpisodeT, maxChars = 250): NarrationChunk[] {
  const narrator = ep.narrator ?? 'gennady';
  const all = episodeLines(ep);
  const out: NarrationChunk[] = [];
  let cur: ChunkLine[] = [];
  const flush = () => {
    if (cur.length) out.push({ lines: cur, text: cur.map((l) => l.text).join(' ') });
    cur = [];
  };
  for (const l of all) {
    const isNarr = ep.kind === 'expert' && l.actor === narrator;
    if (!isNarr) {
      flush();
      out.push({ lines: [l], text: l.text });
      continue;
    }
    const joined = [...cur.map((c) => c.text), l.text].join(' ');
    if (cur.length && speechkitChars(joined) > maxChars) flush();
    cur.push(l);
  }
  flush();
  return out;
}

export interface Silence {
  start: number;
  end: number;
}

export async function detectSilences(file: string, noiseDb: number, minSec: number): Promise<Silence[]> {
  const r = await execFileP('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', `silencedetect=noise=${noiseDb}dB:d=${minSec}`, '-f', 'null', '-'], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  const out: Silence[] = [];
  let start: number | null = null;
  for (const line of r.stderr.split('\n')) {
    const s = /silence_start: (-?[\d.]+)/.exec(line);
    if (s) start = Math.max(0, Number(s[1]));
    const e = /silence_end: ([\d.]+)/.exec(line);
    if (e && start !== null) {
      out.push({ start, end: Number(e[1]) });
      start = null;
    }
  }
  return out;
}

/** Вес фрагмента для оценки его доли во времени: символы + запас на паузу после знака препинания. */
function weight(text: string): number {
  return speechkitChars(text) + (/[.!?…]$/.test(text.trim()) ? 4 : /[,:;—]$/.test(text.trim()) ? 2 : 0);
}

export interface Boundaries {
  /** Точки разреза (с) между соседними репликами: n − 1 штук. */
  cuts: number[];
  method: 'silence' | 'mixed' | 'proportional';
}

/** Границы реплик внутри записи связного фрагмента. */
export async function alignBoundaries(file: string, texts: string[], durationSec: number): Promise<Boundaries> {
  const n = texts.length;
  if (n <= 1) return { cuts: [], method: 'silence' };
  const ws = texts.map(weight);
  const total = ws.reduce((a, b) => a + b, 0);
  const expected: number[] = [];
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    acc += ws[i]!;
    expected.push((acc / total) * durationSec);
  }
  let best: number[] | null = null;
  let found = 0;
  for (const [noise, min] of [
    [-35, 0.16],
    [-32, 0.11],
    [-28, 0.07],
  ] as const) {
    const sil = (await detectSilences(file, noise, min)).filter((s) => s.start > 0.15 && s.end < durationSec - 0.1);
    const cuts: number[] = [];
    let ok = 0;
    let prev = 0.1;
    const tol = Math.max(0.9, (durationSec / n) * 0.45);
    for (const e of expected) {
      const cand = sil.map((s) => (s.start + s.end) / 2).filter((c) => c > prev + 0.25 && Math.abs(c - e) <= tol);
      cand.sort((a, b) => Math.abs(a - e) - Math.abs(b - e));
      if (cand.length) {
        cuts.push(cand[0]!);
        ok++;
      } else cuts.push(Math.max(prev + 0.25, e));
      prev = cuts.at(-1)!;
    }
    if (ok > found) {
      found = ok;
      best = cuts;
    }
    if (ok === n - 1) break;
  }
  const cuts = best ?? expected;
  return { cuts, method: found === n - 1 ? 'silence' : found > 0 ? 'mixed' : 'proportional' };
}

/** Фразы субтитров внутри реплики: начало каждой фразы привязано к концу паузы рядом с ожидаемой позицией. */
export async function alignPhrases(file: string, text: string, durationSec: number): Promise<{ text: string; at: number }[]> {
  const ps = splitPhrases(text);
  if (ps.length <= 1) return [{ text: ps[0] ?? text, at: 0 }];
  const ws = ps.map(weight);
  const total = ws.reduce((a, b) => a + b, 0);
  const sil = (await detectSilences(file, -32, 0.06)).filter((s) => s.start > 0.1 && s.end < durationSec - 0.05);
  const out = [{ text: ps[0]!, at: 0 }];
  let acc = ws[0]!;
  let prev = 0;
  for (let i = 1; i < ps.length; i++) {
    const e = (acc / total) * durationSec;
    acc += ws[i]!;
    const near = sil.filter((s) => s.end > prev + 0.3 && Math.abs(s.end - e) <= 0.45).sort((a, b) => Math.abs(a.end - e) - Math.abs(b.end - e))[0];
    const at = Math.round(Math.max(prev + 0.3, near ? near.end : e) * 1000) / 1000;
    out.push({ text: ps[i]!, at: Math.min(at, Math.max(0, durationSec - 0.25)) });
    prev = out.at(-1)!.at;
  }
  return out;
}
