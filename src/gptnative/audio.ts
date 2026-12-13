import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { promisify } from 'node:util';

const execP = promisify(execFile);

/** CF-09.6: цель громкости итогового ролика — −14 LUFS (интегральная), истинный пик не выше −1,5 dBTP, затем жёсткий лимитер. */
export const TARGET_LUFS = -14;
export const TRUE_PEAK_DB = -1.5;

/** Потолок лимитера: линейно 0,8 ≈ −1,9 dBFS (запас на пересэмплирование и кодирование AAC). */
const LIMIT = 0.8;
const MAX_GAIN_DB = 40;

/** Интегральная громкость дорожки (LUFS), без нормализации. */
async function inputLufs(track: string): Promise<number> {
  const { stderr } = await execP('ffmpeg', ['-hide_banner', '-nostats', '-i', track, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeout: 120_000, maxBuffer: 8_000_000 });
  const v = Number(/I:\s+(-?[\d.]+)\s+LUFS/.exec(stderr.slice(stderr.lastIndexOf('Summary:')))?.[1]);
  if (!Number.isFinite(v)) throw new Error('громкость дорожки не измерена');
  return v;
}

/**
 * Нормализация до −14 LUFS: измеренная громкость → усиление → жёсткий лимитер пиков. Речь пикова, поэтому только loudnorm с ограничением
 * истинного пика недобирает до цели (≈ −16 LUFS на реальной озвучке); усиление с лимитером достигает цели без клиппинга.
 * Возвращает аргументы -af.
 */
export async function loudnormFilter(track: string, trimDb = 0): Promise<string> {
  const gain = Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, TARGET_LUFS - (await inputLufs(track)) + trimDb));
  return `volume=${gain.toFixed(2)}dB,alimiter=limit=${LIMIT}:attack=3:release=40:level=disabled,aresample=48000`;
}

/** Склейка видео и дорожки озвучки: мягкая компрессия речи → усиление до −14 LUFS → лимитер; до двух корректировок, если цель не достигнута. */
export async function muxNormalized(raw: string, track: string, out: string, timeoutMs = 180_000): Promise<void> {
  // речь пикова (крест-фактор 15–20 дБ): без лёгкой компрессии лимитер «съедает» громкость и цель недостижима
  const cmp = `${out}.cmp.wav`;
  await execP('ffmpeg', ['-v', 'error', '-y', '-i', track, '-af', 'acompressor=threshold=0.05:ratio=4:attack=5:release=120:makeup=1', '-ar', '48000', '-ac', '1', cmp], { timeout: 120_000 });
  try {
    let trim = 0;
    for (let i = 0; i < 3; i++) {
      const af = await loudnormFilter(cmp, trim);
      await execP('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-i', cmp, '-map', '0:v:0', '-map', '1:a:0', '-af', af, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-shortest', '-movflags', '+faststart', out], { timeout: timeoutMs });
      const m = await measureLoudness(out);
      if (!Number.isFinite(m.lufs) || Math.abs(m.lufs - TARGET_LUFS) <= 0.6) return;
      trim += TARGET_LUFS - m.lufs;
    }
  } finally { rmSync(cmp, { force: true }); }
}

/** Измерение итоговой дорожки готового файла (для отчёта и тестов): интегральная громкость и истинный пик. */
export async function measureLoudness(file: string): Promise<{ lufs: number; truePeakDb: number }> {
  const { stderr } = await execP('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeout: 120_000, maxBuffer: 8_000_000 });
  const tail = stderr.slice(stderr.lastIndexOf('Summary:'));
  const i = /I:\s+(-?[\d.]+)\s+LUFS/.exec(tail)?.[1];
  const p = /Peak:\s+(-?[\d.]+)\s+dBFS/.exec(tail)?.[1];
  return { lufs: Number(i), truePeakDb: Number(p) };
}
