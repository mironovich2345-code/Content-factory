import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { EpisodeT } from '../video/engine/schema.js';
import type { QcCheck, QcIssue } from './types.js';

const execFileP = promisify(execFile);

/**
 * Инструментальная проверка речи по фактической дорожке готового MP4 (бесплатно, без ИИ).
 *
 * Дорожка извлекается из MP4, полоса речи (250–3800 Гц) разбивается на окна 50 мс; окно «с речью», если его
 * громкость выше порога относительно громких окон ролика. Это определяет, ГДЕ звучит голос, но не ЧТО сказано —
 * сверку слов делает распознавание речи (asr.ts). По таймингам реплик утверждённой раскадровки проверяются:
 * наличие озвучки, синхронизация субтитров (начало речи против начала субтитра), паузы, озвученный CTA и баланс
 * речи с музыкой/эффектами.
 */

export const WINDOW_SEC = 0.05;
/** Средний скачок громкости между соседними окнами, выше которого звук считается речью, дБ. */
export const FLUX_MIN_DB = 1.6;

export interface Activity {
  /** Громкость окон, dBFS. */
  db: number[];
  active: boolean[];
  thresholdDb: number;
}

/** Окна речи по полосе голоса фактической дорожки. */
export async function speechActivity(file: string, workWav: string): Promise<Activity> {
  await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-af', 'highpass=f=250,lowpass=f=3800', '-ac', '1', '-ar', '16000', '-f', 's16le', workWav], { timeout: 120_000 });
  const buf = readFileSync(workWav);
  const n = Math.floor(buf.length / 2);
  const per = Math.round(16000 * WINDOW_SEC);
  const db: number[] = [];
  for (let i = 0; i + per <= n; i += per) {
    let sum = 0;
    for (let k = 0; k < per; k++) {
      const v = buf.readInt16LE((i + k) * 2) / 32768;
      sum += v * v;
    }
    db.push(10 * Math.log10(sum / per + 1e-12));
  }
  // порог: на 16 дБ ниже уровня громких окон (90-й перцентиль) и не ниже −40 dBFS
  const sorted = [...db].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? -60;
  const thresholdDb = Math.max(-40, loud - 16);
  // речь отличается от музыки слоговой модуляцией: громкость голоса скачет 4–6 раз в секунду, подложка меняется
  // плавно. После нормализации ролик без голоса так же громок, поэтому одного уровня недостаточно.
  const flux = db.map((_, i) => {
    let acc = 0;
    let n = 0;
    for (let j = Math.max(1, i - 4); j <= Math.min(db.length - 1, i + 4); j++) {
      acc += Math.abs(db[j]! - db[j - 1]!);
      n++;
    }
    return n ? acc / n : 0;
  });
  const raw = db.map((d, i) => d > thresholdDb && flux[i]! > FLUX_MIN_DB);
  // сглаживание: речь — это серия окон, одиночные щелчки эффектов не считаются
  const active = raw.map((_, i) => raw.slice(Math.max(0, i - 3), i + 4).filter(Boolean).length >= 3);
  return { db, active, thresholdDb };
}

export interface LineWindow {
  scene: string;
  text: string;
  start: number;
  end: number;
  cta: boolean;
}

/** Реплики утверждённой раскадровки с абсолютным временем (после синхронизации с озвучкой). */
export function lineWindows(ep: EpisodeT): LineWindow[] {
  const out: LineWindow[] = [];
  let st = 0;
  for (const s of ep.scenes) {
    for (const l of s.lines) out.push({ scene: s.id, text: l.text, start: st + l.t, end: st + l.t + l.d, cta: s.mode === 'cta' });
    st += s.duration;
  }
  return out;
}

const idx = (t: number) => Math.max(0, Math.round(t / WINDOW_SEC));
const coverage = (a: Activity, s: number, e: number) => {
  const xs = a.active.slice(idx(s), Math.max(idx(s) + 1, idx(e)));
  return xs.length ? xs.filter(Boolean).length / xs.length : 0;
};
/** Начало речи рядом с ожидаемым моментом (окно поиска [t − back, t + search] с). */
function onsetNear(a: Activity, t: number, search: number, back = search): number | undefined {
  const from = idx(Math.max(0, t - back));
  const to = Math.min(a.active.length - 1, idx(t + search));
  let best: number | undefined;
  for (let i = from; i <= to; i++) {
    if (a.active[i] && !a.active[i - 1]) {
      const at = i * WINDOW_SEC;
      if (best === undefined || Math.abs(at - t) < Math.abs(best - t)) best = at;
    }
  }
  return best;
}

export interface SpeechResult {
  checks: QcCheck[];
  issues: QcIssue[];
  metrics: { voicedLines: number; lines: number; medianOffset: number; speechDb: number; backgroundDb: number };
}

export function speechChecks(a: Activity, ep: EpisodeT, durationSec: number): SpeechResult {
  const lines = lineWindows(ep);
  const checks: QcCheck[] = [];
  const issues: QcIssue[] = [];
  const issue = (i: Omit<QcIssue, 'method'>) => issues.push({ ...i, method: 'instrumental' });

  // 1. озвучка присутствует в репликах
  const cov = lines.map((l) => ({ l, c: l.start < durationSec ? coverage(a, l.start, Math.min(l.end, durationSec)) : 0 }));
  const voiced = cov.filter((x) => x.c >= 0.35);
  const voiceOk = voiced.length >= Math.ceil(lines.length * 0.8);
  checks.push({ id: 'voice-present', title: 'Озвучка присутствует в репликах', method: 'instrumental', mandatory: true, status: voiceOk ? 'passed' : 'failed', metrics: { voiced: voiced.length, lines: lines.length } });
  if (!voiceOk) {
    if (voiced.length < lines.length * 0.5) issue({ at: 0, until: durationSec, check: 'voice-present', area: 'voice', severity: 'critical', problem: `речь не обнаружена в ${lines.length - voiced.length} из ${lines.length} реплик — озвучка отсутствует`, fix: 'повторить озвучку и сведение (оплаченные реплики берутся из кеша)' });
    else for (const x of cov.filter((y) => y.c < 0.35)) issue({ at: x.l.start, until: x.l.end, check: 'voice-present', area: 'voice', severity: 'major', problem: `нет речи в реплике «${x.l.text.slice(0, 40)}»`, fix: 'проверить озвучку этой реплики' });
  }

  // 2. синхронизация субтитров с речью: начало речи против начала реплики
  const offsets: { l: LineWindow; off: number }[] = [];
  if (voiceOk) {
    lines.forEach((l, k) => {
      if (l.start >= durationSec) return;
      // начало реплики измеримо, только если перед ней по раскадровке есть пауза: в связной речи без паузы
      // «начало» неотличимо от продолжения предыдущей фразы. Поиск — не раньше конца предыдущей реплики.
      const prevEnd = k > 0 ? lines[k - 1]!.end : -Infinity;
      if (l.start - prevEnd < 0.2) return;
      const on = onsetNear(a, l.start, 1.6, Math.min(1.6, l.start - prevEnd));
      if (on !== undefined) offsets.push({ l, off: on - l.start });
    });
  }
  const sortedOff = offsets.map((o) => o.off).sort((x, y) => x - y);
  const median = sortedOff.length ? sortedOff[Math.floor(sortedOff.length / 2)]! : 0;
  const shifted = offsets.filter((o) => Math.abs(o.off) > 0.4);
  const syncOk = voiceOk && Math.abs(median) <= 0.25 && shifted.length <= Math.max(1, Math.floor(offsets.length * 0.2));
  checks.push({ id: 'subtitle-sync', title: 'Синхронизация речи и субтитров', method: 'instrumental', mandatory: true, status: !voiceOk ? 'skipped' : syncOk ? 'passed' : 'failed', reason: voiceOk ? undefined : 'нет речи', metrics: { medianOffsetSec: Math.round(median * 100) / 100, shifted: shifted.length, measured: offsets.length } });
  if (voiceOk && !syncOk) {
    if (Math.abs(median) > 0.25) issue({ at: offsets[0]?.l.start ?? 0, until: durationSec, check: 'subtitle-sync', area: 'edit', severity: Math.abs(median) > 0.6 ? 'critical' : 'major', problem: `речь ${median > 0 ? 'отстаёт от субтитров' : 'опережает субтитры'} в среднем на ${Math.abs(median).toFixed(2)} с`, fix: 'пересобрать дорожку по таймингам раскадровки (без новой оплаты озвучки)' });
    else for (const o of shifted.slice(0, 5)) issue({ at: o.l.start, check: 'subtitle-sync', area: 'edit', severity: 'major', problem: `субтитр «${o.l.text.slice(0, 30)}» расходится с речью на ${o.off.toFixed(2)} с`, fix: 'проверить выравнивание этой реплики' });
  }

  // 3. неоправданные паузы внутри реплик
  const longPauses: { at: number; len: number }[] = [];
  if (voiceOk) {
    for (const l of lines) {
      let run = 0;
      for (let i = idx(l.start + 0.3); i < Math.min(a.active.length, idx(l.end - 0.3)); i++) {
        if (!a.active[i]) run++;
        else {
          if (run * WINDOW_SEC > 1.1) longPauses.push({ at: i * WINDOW_SEC - run * WINDOW_SEC, len: run * WINDOW_SEC });
          run = 0;
        }
      }
    }
  }
  checks.push({ id: 'pauses', title: 'Без неоправданных пауз в речи', method: 'instrumental', mandatory: false, status: !voiceOk ? 'skipped' : longPauses.length ? 'failed' : 'passed', metrics: { pauses: longPauses.length } });
  for (const p of longPauses.slice(0, 5)) issue({ at: p.at, until: p.at + p.len, check: 'pauses', area: 'voice', severity: 'minor', problem: `пауза ${p.len.toFixed(1)} с посреди реплики`, fix: 'проверить разрезку связной речи в этом месте' });

  // 4. озвученный призыв в финале
  const ctaLine = lines.find((l) => l.cta);
  if (ctaLine) {
    const inFile = ctaLine.end <= durationSec + 0.05;
    const c = coverage(a, ctaLine.start, Math.min(ctaLine.end, durationSec));
    const ok = inFile && c >= 0.35;
    checks.push({ id: 'cta-voiced', title: 'Призыв в финале озвучен полностью', method: 'instrumental', mandatory: true, status: ok ? 'passed' : 'failed', metrics: { coverage: Math.round(c * 100) / 100, complete: inFile } });
    if (!ok) issue({ at: ctaLine.start, until: ctaLine.end, check: 'cta-voiced', area: !inFile ? 'edit' : 'voice', severity: 'critical', problem: !inFile ? `финал с призывом обрезан: ролик заканчивается на ${durationSec.toFixed(1)} с, призыв — до ${ctaLine.end.toFixed(1)} с` : 'призыв в финале не озвучен', fix: !inFile ? 'пересобрать ролик полностью' : 'повторить озвучку финала' });
  } else {
    checks.push({ id: 'cta-voiced', title: 'Призыв в финале озвучен полностью', method: 'instrumental', mandatory: ep.kind === 'expert', status: ep.kind === 'expert' ? 'failed' : 'skipped', reason: 'в раскадровке нет финальной сцены с призывом' });
    if (ep.kind === 'expert') issue({ check: 'cta-voiced', area: 'script', severity: 'critical', problem: 'в ролике нет финала с призывом', fix: 'добавить призыв в сценарий' });
  }

  // 5. баланс: речь громче музыки и эффектов в паузах
  const speechDb = median_(a.db.filter((_, i) => a.active[i]));
  const bgDb = median_(a.db.filter((_, i) => !a.active[i] && a.db[i]! > -70));
  const diff = speechDb - bgDb;
  const balanceOk = !voiceOk || diff >= 8;
  checks.push({ id: 'balance', title: 'Речь громче музыки и эффектов (≥ 8 дБ)', method: 'instrumental', mandatory: false, status: !voiceOk ? 'skipped' : balanceOk ? 'passed' : 'failed', metrics: { speechDb: round1(speechDb), backgroundDb: round1(bgDb), diffDb: round1(diff) } });
  if (!balanceOk) issue({ check: 'balance', area: 'edit', severity: 'major', problem: `фон всего на ${diff.toFixed(1)} дБ тише речи`, fix: 'снизить AUDIO_MUSIC_GAIN_DB / AUDIO_SFX_GAIN_DB' });

  return { checks, issues, metrics: { voicedLines: voiced.length, lines: lines.length, medianOffset: median, speechDb, backgroundDb: bgDb } };
}

const round1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : -99);
function median_(xs: number[]): number {
  if (!xs.length) return -99;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}
