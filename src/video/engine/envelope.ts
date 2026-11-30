import { spawn } from 'node:child_process';
import { CfError } from '../../core/errors.js';

/**
 * Огибающая громкости аудио по кадрам (0…1) для движения рта по АМПЛИТУДЕ.
 * Это не фонемная синхронизация: рот открывается пропорционально громкости, форма губ не зависит от звуков.
 * FFmpeg декодирует аудио в моно PCM 8 кГц; RMS считается по окну одного кадра видео.
 */
export function computeEnvelope(file: string, fps = 30): Promise<number[]> {
  const rate = 8000;
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'], { windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    ff.stdout.on('data', (d: Buffer) => chunks.push(d));
    ff.stderr.on('data', (d) => (err += d));
    ff.on('error', (e) => reject(new CfError(`ffmpeg не найден: ${e.message}`, 'FFMPEG_MISSING')));
    ff.on('close', (code) => {
      if (code !== 0) return reject(new CfError(`ffmpeg: ${err.slice(0, 200)}`, 'FFMPEG_FAILED'));
      const pcm = Buffer.concat(chunks);
      const samples = pcm.length / 2;
      const win = Math.round(rate / fps);
      const out: number[] = [];
      for (let s = 0; s < samples; s += win) {
        let sum = 0;
        const n = Math.min(win, samples - s);
        for (let i = 0; i < n; i++) {
          const v = pcm.readInt16LE((s + i) * 2) / 32768;
          sum += v * v;
        }
        out.push(Math.sqrt(sum / Math.max(1, n)));
      }
      const peak = Math.max(1e-6, ...out);
      resolve(out.map((v) => Math.min(1, v / peak)));
    });
  });
}
