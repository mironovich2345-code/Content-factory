import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeDurationSec } from '../core/audio.js';
import { redact } from '../core/redact.js';
import { renderSmokeFrame } from '../video/render.js';
import { type CheckResult, result } from './types.js';

/** Проверки локальных инструментов контейнера (без сети и без расходов). */

export async function checkFfmpeg(): Promise<CheckResult> {
  const name = 'FFmpeg';
  const v = spawnSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 15_000 });
  if (v.error || v.status !== 0) {
    return { ...result(name, 'FAIL', 'offline', 'ffmpeg не найден'), code: 'DEPENDENCY_MISSING', recommendation: 'Пересоберите образ: ffmpeg ставится в Dockerfile.' };
  }
  const out = path.join(os.tmpdir(), `cf-ffmpeg-check-${process.pid}.mp3`);
  try {
    const enc = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '64k', out], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (enc.status !== 0) {
      return { ...result(name, 'FAIL', 'offline', `кодирование MP3 не удалось: ${redact(enc.stderr.slice(0, 200))}`), code: 'DEPENDENCY_MISSING', recommendation: 'Нужен ffmpeg с libmp3lame.' };
    }
    const dur = await probeDurationSec(out);
    if (!dur) return { ...result(name, 'FAIL', 'offline', 'ffprobe не смог прочитать файл'), code: 'DEPENDENCY_MISSING', recommendation: 'Проверьте установку ffprobe.' };
    return result(name, 'OK', 'offline', `MP3 закодирован и прочитан (${dur.toFixed(2)} с)`, [v.stdout.split('\n')[0] ?? '']);
  } finally {
    rmSync(out, { force: true });
  }
}

export async function checkRemotion(outDir: string): Promise<CheckResult> {
  const name = 'Remotion';
  try {
    const r = await renderSmokeFrame(outDir);
    return result(name, 'OK', 'offline', `тестовый кадр отрендерен за ${(r.ms / 1000).toFixed(1)} с (${r.bytes} байт)`, [
      `браузер: ${process.env.REMOTION_BROWSER_EXECUTABLE || 'Chrome Headless Shell (загружен Remotion)'}`,
    ]);
  } catch (e) {
    return {
      ...result(name, 'FAIL', 'offline', redact(String((e as Error)?.message ?? e)).slice(0, 300)),
      code: 'RENDER_FAILED',
      recommendation: 'Проверьте REMOTION_BROWSER_EXECUTABLE и объём памяти сервиса (для рендера нужно ≥ 2 ГБ).',
    };
  }
}
