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
}

export interface VoicingBudget {
  remainingRub(): number;
  spend(rub: number): Promise<void>;
}

export interface VoicingDeps {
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

/** Прогноз оплаты озвучки: только реплики, которых нет в кеше синтеза. */
export function voicingForecast(env: Env, ep: EpisodeT, speechkit: Pick<SpeechKitAdapter, 'cacheKeyFor' | 'cache'>): { rub: number; lines: number; cachedLines: number } {
  let rub = 0;
  let cachedLines = 0;
  const lines = episodeLines(ep);
  for (const l of lines) {
    const p = profileFor(l.character);
    const key = speechkit.cacheKeyFor({ text: l.text, voice: p.tts.voice, role: p.tts.role });
    if (speechkit.cache.get(key, 'mp3')) cachedLines++;
    else rub += estimateSpeechkitRequestRub(env, l.text);
  }
  return { rub, lines: lines.length, cachedLines };
}

export async function voiceEpisode(ep: EpisodeT, d: VoicingDeps): Promise<{ lines: VoicedLine[]; costRub: number; cachedLines: number }> {
  const all = episodeLines(ep);
  const outDir = path.join(d.dataDir, 'cache', 'voiced');
  mkdirSync(outDir, { recursive: true });
  const lines: VoicedLine[] = [];
  let cost = 0;
  for (const [i, l] of all.entries()) {
    const p = profileFor(l.character);
    const ttsKey = d.speechkit.cacheKeyFor({ text: l.text, voice: p.tts.voice, role: p.tts.role });
    const cachedTts = !!d.speechkit.cache.get(ttsKey, 'mp3');
    if (!cachedTts && d.budget) {
      const est = estimateSpeechkitRequestRub(d.env, l.text);
      const left = d.budget.remainingRub();
      if (est > left + 1e-9) throw new BudgetCeilingError(`озвучка остановлена: остаток согласованной суммы ${left.toFixed(2)} ₽ меньше стоимости реплики ${est.toFixed(2)} ₽`);
    }
    const r = await d.speechkit.synthesize({ text: l.text, voice: p.tts.voice, role: p.tts.role, allowPaid: true, videoId: d.projectId });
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
