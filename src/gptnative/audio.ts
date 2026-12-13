import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execP = promisify(execFile);

/** CF-09.6: цель громкости итогового ролика — −14 LUFS (интегральная), истинный пик не выше −1,5 dBTP, затем жёсткий лимитер. */
export const TARGET_LUFS = -14;
export const TRUE_PEAK_DB = -1.5;
/** Лимитер после нормализации: линейный потолок ≈ −1,2 dBFS. */
const LIMIT = 0.87;

interface LoudStats { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string }

/** Двухпроходная нормализация громкости (EBU R128 loudnorm) + лимитер пиков. Возвращает аргументы -af. */
export async function loudnormFilter(track: string): Promise<string> {
  const base = `loudnorm=I=${TARGET_LUFS}:TP=${TRUE_PEAK_DB}:LRA=11`;
  let measured: LoudStats | undefined;
  try {
    const { stderr } = await execP('ffmpeg', ['-hide_banner', '-nostats', '-i', track, '-af', `${base}:print_format=json`, '-f', 'null', '-'], { timeout: 120_000, maxBuffer: 4_000_000 });
    const j = /\{[^{}]*"input_i"[^{}]*\}/.exec(stderr)?.[0];
    if (j) measured = JSON.parse(j) as LoudStats;
  } catch { /* первый проход не удался — упадём на однопроходный режим ниже */ }
  const okNum = (x: string | undefined): boolean => x !== undefined && Number.isFinite(Number(x));
  const two = measured && okNum(measured.input_i) && okNum(measured.input_tp) && okNum(measured.input_lra) && okNum(measured.input_thresh) && okNum(measured.target_offset);
  const ln = two ? `${base}:measured_I=${measured!.input_i}:measured_TP=${measured!.input_tp}:measured_LRA=${measured!.input_lra}:measured_thresh=${measured!.input_thresh}:offset=${measured!.target_offset}:linear=true` : base;
  return `${ln},alimiter=limit=${LIMIT}:level=disabled,aresample=48000`;
}

/** Склейка видео и дорожки озвучки с нормализацией громкости. */
export async function muxNormalized(raw: string, track: string, out: string, timeoutMs = 180_000): Promise<void> {
  const af = await loudnormFilter(track);
  await execP('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-i', track, '-map', '0:v:0', '-map', '1:a:0', '-af', af, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-shortest', '-movflags', '+faststart', out], { timeout: timeoutMs });
}

/** Измерение итоговой дорожки готового файла (для отчёта и тестов): интегральная громкость и истинный пик. */
export async function measureLoudness(file: string): Promise<{ lufs: number; truePeakDb: number }> {
  const { stderr } = await execP('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeout: 120_000, maxBuffer: 8_000_000 });
  const tail = stderr.slice(stderr.lastIndexOf('Summary:'));
  const i = /I:\s+(-?[\d.]+)\s+LUFS/.exec(tail)?.[1];
  const p = /Peak:\s+(-?[\d.]+)\s+dBFS/.exec(tail)?.[1];
  return { lufs: Number(i), truePeakDb: Number(p) };
}
