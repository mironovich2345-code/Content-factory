import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { EpisodeT } from '../video/engine/schema.js';
import type { QcCheck, QcIssue } from './types.js';

const execFileP = promisify(execFile);

/**
 * Выборка реальных кадров из готового MP4 для визуальной проверки (CF-03.4).
 * Кадры: первые 3 секунды, начало/середина/конец каждой сцены (это и переходы), финал с призывом и дополнительные
 * кадры подозрительных эпизодов (неподвижность). ИИ получает ТОЛЬКО эту выборку — это не просмотр непрерывного видео.
 */

export interface FrameSample {
  t: number;
  reason: string;
  /** Полноразмерный PNG (для OCR) и уменьшенный JPEG (для ИИ). */
  png: string;
  jpg: string;
}

export function sampleTimes(ep: EpisodeT, durationSec: number, suspicious: { start: number; end: number }[], max: number): { t: number; reason: string }[] {
  const pri: { t: number; reason: string; p: number }[] = [];
  for (const t of [0.3, 1.5, 2.7]) pri.push({ t, reason: 'первые 3 секунды', p: 0 });
  let st = 0;
  ep.scenes.forEach((s, i) => {
    const end = st + s.duration;
    if (s.mode === 'cta') {
      pri.push({ t: st + s.duration * 0.5, reason: 'финал с призывом', p: 0 }, { t: end - 0.3, reason: 'последний кадр', p: 0 });
    }
    pri.push({ t: st + s.duration / 2, reason: `середина сцены ${i + 1}`, p: 2 });
    pri.push({ t: st + Math.min(0.35, s.duration / 4), reason: `начало сцены ${i + 1} (переход)`, p: 3 });
    pri.push({ t: end - Math.min(0.35, s.duration / 4), reason: `конец сцены ${i + 1}`, p: 4 });
    st = end;
  });
  for (const f of suspicious) pri.push({ t: (f.start + f.end) / 2, reason: 'неподвижный эпизод', p: 1 });
  const ok = pri.filter((x) => x.t >= 0 && x.t < durationSec - 0.05).sort((a, b) => a.p - b.p || a.t - b.t);
  const out: { t: number; reason: string }[] = [];
  for (const x of ok) {
    if (out.length >= max) break;
    if (out.some((o) => Math.abs(o.t - x.t) < 0.4)) continue;
    out.push({ t: Math.round(x.t * 100) / 100, reason: x.reason });
  }
  return out.sort((a, b) => a.t - b.t);
}

export async function extractFrames(file: string, times: { t: number; reason: string }[], dir: string): Promise<FrameSample[]> {
  mkdirSync(dir, { recursive: true });
  const out: FrameSample[] = [];
  for (const x of times) {
    const base = path.join(dir, `f${String(Math.round(x.t * 100)).padStart(5, '0')}`);
    const png = `${base}.png`;
    const jpg = `${base}.jpg`;
    if (!existsSync(png)) await execFileP('ffmpeg', ['-v', 'error', '-y', '-ss', x.t.toFixed(3), '-i', file, '-frames:v', '1', png], { timeout: 60_000 });
    if (!existsSync(jpg)) await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', png, '-vf', 'scale=540:-2', '-q:v', '5', jpg], { timeout: 60_000 });
    out.push({ t: x.t, reason: x.reason, png, jpg });
  }
  return out;
}

export function jpegDataUrl(f: FrameSample): string {
  return `data:image/jpeg;base64,${readFileSync(f.jpg).toString('base64')}`;
}

// ---------------------------------------------------------------- OCR (бесплатно, tesseract)

export async function hasTesseract(): Promise<boolean> {
  try {
    const r = await execFileP('tesseract', ['--list-langs'], { timeout: 10_000 });
    return /\brus\b/.test(r.stdout + r.stderr);
  } catch {
    return false;
  }
}

export interface OcrWord {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  conf: number;
}

export async function ocrWords(png: string): Promise<OcrWord[]> {
  const r = await execFileP('tesseract', [png, 'stdout', '-l', 'rus+eng', '--psm', '11', 'tsv'], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  const out: OcrWord[] = [];
  for (const line of r.stdout.split('\n').slice(1)) {
    const c = line.split('\t');
    if (c.length < 12) continue;
    const text = c[11]!.trim();
    const conf = Number(c[10]);
    if (!text || conf < 0) continue;
    out.push({ text, left: Number(c[6]), top: Number(c[7]), width: Number(c[8]), height: Number(c[9]), conf });
  }
  return out;
}

/** Безопасные зоны вертикального видео: интерфейс Reels/Shorts перекрывает верх ~220 px и низ ~380 px. */
export const SAFE_ZONE = { top: 160, bottom: 1920 - 300, edge: 8 } as const;

/**
 * Бесплатная проверка надписей по реальным кадрам: слово, касающееся края кадра, — обрезанный текст;
 * слово в нижней или верхней зоне интерфейса площадки — перекрытие кнопками Instagram/YouTube.
 * Учитываются только уверенно распознанные слова из букв (шум OCR отбрасывается).
 */
export async function ocrChecks(frames: FrameSample[], width = 1080): Promise<{ check: QcCheck; issues: QcIssue[] }> {
  if (!(await hasTesseract())) {
    return { check: { id: 'ocr-text', title: 'Обрезанный текст и безопасные зоны (OCR)', method: 'instrumental', mandatory: false, status: 'not_run', reason: 'OCR (tesseract) не установлен' }, issues: [] };
  }
  const issues: QcIssue[] = [];
  let words = 0;
  for (const f of frames) {
    const ws = (await ocrWords(f.png)).filter((w) => w.conf >= 70 && (w.text.match(/[a-zа-яё]/gi)?.length ?? 0) >= 3 && w.height >= 18);
    words += ws.length;
    const cut = ws.filter((w) => w.left <= SAFE_ZONE.edge || w.left + w.width >= width - SAFE_ZONE.edge);
    if (cut.length) issues.push({ at: f.t, check: 'ocr-text', area: 'visual', severity: 'major', method: 'instrumental', problem: `текст обрезан краем кадра: «${cut.map((w) => w.text).slice(0, 3).join(' ')}»`, fix: 'сдвинуть или уменьшить надпись — она должна помещаться с полями 60 px' });
    const ui = ws.filter((w) => w.top + w.height > SAFE_ZONE.bottom || w.top < SAFE_ZONE.top);
    if (ui.length) issues.push({ at: f.t, check: 'ocr-text', area: 'visual', severity: 'major', method: 'instrumental', problem: `текст в зоне интерфейса площадки: «${ui.map((w) => w.text).slice(0, 3).join(' ')}»`, fix: 'держать надпись внутри безопасной зоны кадра (см. SAFE_ZONES)' });
  }
  return { check: { id: 'ocr-text', title: 'Обрезанный текст и безопасные зоны (OCR)', method: 'instrumental', mandatory: false, status: issues.length ? 'failed' : 'passed', metrics: { frames: frames.length, words } }, issues };
}
