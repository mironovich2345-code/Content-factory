import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Env } from '../config/env.js';
import { estimateSpeechkitRequestRub } from '../adapters/pricing.js';
import type { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import { probeDurationSec } from '../core/audio.js';
import { BudgetCeilingError } from '../editorial/meter.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { dspFilter, profileFor, voicedLineKey } from './voices.js';
import { stableHash } from '../core/cache.js';
import { alignBoundaries, alignPhrases, planNarrationChunks } from './narration.js';

const execFileP = promisify(execFile);
/** FFmpeg с жёстким тайм-аутом: зависание даёт ошибку с причиной, а не вечное ожидание. */
const run = (cmd: string, args: string[]) => execFileP(cmd, args, { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });

/**
 * Озвучка эпизода по репликам (CF-03.3).
 *  - Каждая реплика — отдельный запрос SpeechKit (livetts / vasily / sales) через адаптер с BudgetGuard: запись в журнал
 *    расходов с videoId мультфильма, резерв до запроса, лимиты 5 / 50 / 300 ₽.
 *  - Кеш синтеза — по тексту, голосу и параметрам (адаптер); кеш обработанной реплики — дополнительно по профилю голоса.
 *    Повторный монтаж и правки других реплик не оплачивают неизменившиеся реплики.
 *  - Перед каждым неоплаченным запросом проверяется остаток согласованной суммы мультфильма (без допусков).
 */

export interface VoicedLine {
  scene: number;
  line: number;
  actor: string;
  character: string;
  text: string;
  /** Обработанная реплика (WAV 48 кГц моно). */
  file: string;
  durationSec: number;
  /** Синтез взят из кеша (бесплатно). */
  cached: boolean;
  costRub: number;
  billingUnits: number;
  chars: number;
  /** Фразы субтитров со смещением от начала реплики (GENNADY 3.0). */
  phrases?: { text: string; at: number }[];
  /** Номер связного запроса, из которого вырезана реплика, и способ выравнивания. */
  chunk?: number;
  align?: 'single' | 'silence' | 'mixed' | 'proportional';
}

export interface VoicingBudget {
  remainingRub(): number;
  spend(rub: number): Promise<void>;
}

export interface VoicingDeps {
  cachedOnly?: boolean;
  env: Env;
  speechkit: Pick<SpeechKitAdapter, 'synthesize' | 'cacheKeyFor' | 'cache'>;
  dataDir: string;
  hasRubberband: boolean;
  projectId: string;
  budget?: VoicingBudget;
  onLine?: (done: number, total: number, l: VoicedLine) => void;
}

export function episodeLines(ep: EpisodeT): { scene: number; line: number; actor: string; character: string; text: string }[] {
  return ep.scenes.flatMap((s, si) =>
    s.lines
      .map((l, li) => ({ l, li }))
      .sort((a, b) => a.l.t - b.l.t)
      .map(({ l, li }) => ({ scene: si, line: li, actor: l.actor, character: ep.cast.find((c) => c.id === l.actor)?.character ?? 'gennady', text: l.text })),
  );
}

/** Прогноз оплаты озвучки: только запросы, которых нет в кеше синтеза. Для expert — связные запросы рассказчика. */
export function voicingForecast(env: Env, ep: EpisodeT, speechkit: Pick<SpeechKitAdapter, 'cacheKeyFor' | 'cache'>): { rub: number; lines: number; cachedLines: number; requests: number } {
  if (ep.kind === 'expert') {
    let rub = 0;
    let cachedLines = 0;
    const chunks = planNarrationChunks(ep);
    for (const c of chunks) {
      const p = profileFor(c.lines[0]!.character);
      if (speechkit.cache.get(speechkit.cacheKeyFor({ text: c.text, voice: p.tts.voice, role: p.tts.role }), 'mp3')) cachedLines += c.lines.length;
      else rub += estimateSpeechkitRequestRub(env, c.text);
    }
    return { rub, lines: episodeLines(ep).length, cachedLines, requests: chunks.length };
  }
  let rub = 0;
  let cachedLines = 0;
  const lines = episodeLines(ep);
  for (const l of lines) {
    const p = profileFor(l.character);
    const key = speechkit.cacheKeyFor({ text: l.text, voice: p.tts.voice, role: p.tts.role });
    if (speechkit.cache.get(key, 'mp3')) cachedLines++;
    else rub += estimateSpeechkitRequestRub(env, l.text);
  }
  return { rub, lines: lines.length, cachedLines, requests: lines.length };
}

export async function voiceEpisode(ep: EpisodeT, d: VoicingDeps): Promise<{ lines: VoicedLine[]; costRub: number; cachedLines: number }> {
  if (ep.kind === 'expert') return voiceNarrated(ep, d);
  const all = episodeLines(ep);
  const outDir = path.join(d.dataDir, 'cache', 'voiced');
  mkdirSync(outDir, { recursive: true });
  const lines: VoicedLine[] = [];
  let cost = 0;
  for (const [i, l] of all.entries()) {
    const p = profileFor(l.character);
    const ttsKey = d.speechkit.cacheKeyFor({ text: l.text, voice: p.tts.voice, role: p.tts.role });
    const cachedTts = !!d.speechkit.cache.get(ttsKey, 'mp3');
    if (!cachedTts && d.cachedOnly) throw new Error('Исходная озвучка отсутствует в кеше');
    if (!cachedTts && d.budget) {
      const est = estimateSpeechkitRequestRub(d.env, l.text);
      const left = d.budget.remainingRub();
      if (est > left + 1e-9) throw new BudgetCeilingError(`озвучка остановлена: остаток согласованной суммы ${left.toFixed(2)} ₽ меньше стоимости реплики ${est.toFixed(2)} ₽`);
    }
    const r = await d.speechkit.synthesize({ text: l.text, voice: p.tts.voice, role: p.tts.role, allowPaid: !d.cachedOnly, videoId: d.projectId });
    if (r.costRub > 0) {
      cost += r.costRub;
      await d.budget?.spend(r.costRub);
    }
    const key = voicedLineKey(l.text, p, r.cacheKey);
    const file = path.join(outDir, `${key}.wav`);
    if (!existsSync(file)) {
      const tmp = `${file}.tmp.wav`;
      await run('ffmpeg', ['-v', 'error', '-y', '-i', r.file, '-af', dspFilter(p, d.hasRubberband), '-ac', '1', '-ar', '48000', tmp]);
      renameSync(tmp, file);
    }
    const dur = await probeDurationSec(file);
    if (!dur) throw new Error(`не удалось измерить длительность реплики «${l.text.slice(0, 30)}»`);
    const v: VoicedLine = { ...l, file, durationSec: Math.round(dur * 1000) / 1000, cached: r.cached, costRub: r.costRub, billingUnits: r.billingUnits, chars: r.chars };
    lines.push(v);
    d.onLine?.(i + 1, all.length, v);
  }
  return { lines, costRub: cost, cachedLines: lines.filter((x) => x.cached).length };
}

/**
 * Озвучка экспертного ролика: связные запросы рассказчика (≤ 250 символов), разрезка по паузам, выравнивание фраз.
 * Защита бюджета та же: проверка остатка перед каждым неоплаченным запросом, журнал, кеш.
 */
async function voiceNarrated(ep: EpisodeT, d: VoicingDeps): Promise<{ lines: VoicedLine[]; costRub: number; cachedLines: number }> {
  const chunks = planNarrationChunks(ep);
  const total = chunks.reduce((a, c) => a + c.lines.length, 0);
  const outDir = path.join(d.dataDir, 'cache', 'voiced');
  mkdirSync(outDir, { recursive: true });
  const lines: VoicedLine[] = [];
  let cost = 0;
  for (const [ci, c] of chunks.entries()) {
    const p = profileFor(c.lines[0]!.character);
    const ttsKey = d.speechkit.cacheKeyFor({ text: c.text, voice: p.tts.voice, role: p.tts.role });
    const cachedTts = !!d.speechkit.cache.get(ttsKey, 'mp3');
    if (!cachedTts && d.cachedOnly) throw new Error('Исходная озвучка отсутствует в кеше');
    if (!cachedTts && d.budget) {
      const est = estimateSpeechkitRequestRub(d.env, c.text);
      const left = d.budget.remainingRub();
      if (est > left + 1e-9) throw new BudgetCeilingError(`озвучка остановлена: остаток согласованной суммы ${left.toFixed(2)} ₽ меньше стоимости фрагмента ${est.toFixed(2)} ₽`);
    }
    const r = await d.speechkit.synthesize({ text: c.text, voice: p.tts.voice, role: p.tts.role, allowPaid: !d.cachedOnly, videoId: d.projectId });
    if (r.costRub > 0) {
      cost += r.costRub;
      await d.budget?.spend(r.costRub);
    }
    // общий WAV фрагмента (обработка профиля — до разрезки, чтобы паузы искались в итоговом звуке)
    const base = stableHash({ v: 2, ttsKey: r.cacheKey, dsp: p.dsp });
    const full = path.join(outDir, `chunk-${base}.wav`);
    if (!existsSync(full)) {
      const tmp = `${full}.tmp.wav`;
      await run('ffmpeg', ['-v', 'error', '-y', '-i', r.file, '-af', dspFilter(p, d.hasRubberband), '-ac', '1', '-ar', '48000', tmp]);
      renameSync(tmp, full);
    }
    const dur = (await probeDurationSec(full)) ?? 0;
    const b = await alignBoundaries(full, c.lines.map((l) => l.text), dur);
    const edges = [0, ...b.cuts, dur];
    for (const [i, l] of c.lines.entries()) {
      const file = path.join(outDir, `${base}-${i}-${c.lines.length}.wav`);
      if (!existsSync(file)) {
        const tmp = `${file}.tmp.wav`;
        // вырезка реплики и обрезка тишины по краям (паузы между репликами задаёт монтаж)
        const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.04,areverse';
        await run('ffmpeg', ['-v', 'error', '-y', '-ss', edges[i]!.toFixed(3), '-to', edges[i + 1]!.toFixed(3), '-i', full, '-af', trim, '-ac', '1', '-ar', '48000', tmp]);
        renameSync(tmp, file);
      }
      const ld = await probeDurationSec(file);
      if (!ld) throw new Error(`не удалось измерить длительность реплики «${l.text.slice(0, 30)}»`);
      const v: VoicedLine = {
        ...l,
        file,
        durationSec: Math.round(ld * 1000) / 1000,
        cached: r.cached,
        costRub: i === 0 ? r.costRub : 0,
        billingUnits: i === 0 ? r.billingUnits : 0,
        chars: [...l.text].length,
        phrases: await alignPhrases(file, l.text, ld),
        chunk: ci,
        align: c.lines.length === 1 ? 'single' : b.method,
      };
      lines.push(v);
      d.onLine?.(lines.length, total, v);
    }
  }
  return { lines, costRub: cost, cachedLines: lines.filter((x) => x.cached).length };
}

/**
 * Ускорение озвучки без изменения тона (atempo), если связный текст не помещается в 60 с.
 * LiveTTS не поддерживает подсказку скорости, поэтому темп меняется после синтеза: до ×1,18 речь остаётся естественной.
 */
export async function applyTempo(lines: VoicedLine[], tempo: number, dataDir: string): Promise<VoicedLine[]> {
  if (tempo <= 1.0001) return lines;
  const outDir = path.join(dataDir, 'cache', 'voiced');
  const out: VoicedLine[] = [];
  for (const l of lines) {
    const file = l.file.replace(/\.wav$/, `-t${tempo.toFixed(3)}.wav`);
    if (!existsSync(file)) {
      mkdirSync(outDir, { recursive: true });
      const tmp = `${file}.tmp.wav`;
      await run('ffmpeg', ['-v', 'error', '-y', '-i', l.file, '-af', `atempo=${tempo.toFixed(4)}`, '-ac', '1', '-ar', '48000', tmp]);
      renameSync(tmp, file);
    }
    const dur = (await probeDurationSec(file)) ?? l.durationSec / tempo;
    out.push({ ...l, file, durationSec: Math.round(dur * 1000) / 1000, ...(l.phrases ? { phrases: l.phrases.map((p) => ({ ...p, at: Math.round((p.at / tempo) * 1000) / 1000 })) } : {}) });
  }
  return out;
}
