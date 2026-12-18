import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CfError } from './errors.js';

/** Утилиты FFmpeg для склейки фрагментов озвучки. Работают локально и бесплатно. */

function run(bin: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new CfError(`${bin}: превышен таймаут`, 'FFMPEG_TIMEOUT'));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new CfError(`${bin} не найден: ${e.message}`, 'FFMPEG_MISSING'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** Склейка MP3-фрагментов одного формата без перекодирования (concat demuxer). */
export async function concatMp3(files: string[], outFile: string): Promise<void> {
  if (files.length === 0) throw new CfError('нет фрагментов для склейки', 'AUDIO_EMPTY');
  mkdirSync(path.dirname(outFile), { recursive: true });
  const list = `${outFile}.list.txt`;
  // Прямые слеши и экранирование апострофов — корректно и в Windows.
  writeFileSync(list, files.map((f) => `file '${path.resolve(f).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const tmp = `${outFile}.tmp.mp3`;
  try {
    const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmp]);
    if (r.code !== 0) throw new CfError(`ffmpeg concat: ${r.stderr.slice(0, 300)}`, 'FFMPEG_FAILED');
    renameSync(tmp, outFile);
  } finally {
    rmSync(list, { force: true });
    rmSync(tmp, { force: true });
  }
}

/** Продолжительность аудио в секундах (ffprobe) или undefined, если ffprobe недоступен. */
export async function probeDurationSec(file: string): Promise<number | undefined> {
  try {
    const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], 30_000);
    const n = Number(r.stdout.trim());
    return r.code === 0 && Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}
