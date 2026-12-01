import { execFile } from 'node:child_process';
import { mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureMusicBed, ensureSfx } from './sfx.js';
import type { SfxCue } from './sfxPlan.js';

const execFileP = promisify(execFile);
/** FFmpeg с жёстким тайм-аутом: зависание даёт ошибку с причиной, а не вечное ожидание. */
const run = (cmd: string, args: string[]) => execFileP(cmd, args, { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });

/**
 * Звуковой монтаж (CF-03.3): речь + эффекты + музыкальная подложка, раздельная громкость, приглушение музыки под
 * речью, нормализация EBU R128 (два прохода loudnorm) и пиковый ограничитель — без перегрузки и клиппинга.
 * Видео не перекодируется: готовая дорожка накладывается на MP4 копированием видеопотока.
 */

export interface MixLevels {
  voiceDb: number;
  sfxDb: number;
  musicDb: number;
  music: boolean;
  /** Целевая громкость, LUFS, и пик, dBTP. */
  targetLufs: number;
  truePeakDb: number;
}

export interface VoicePlacement {
  file: string;
  atSec: number;
}

const R = 48000;
const ms = (s: number) => Math.max(0, Math.round(s * 1000));

/** Дорожка из размещённых во времени клипов (без нормализации), длительность — durationSec. */
async function placeTrack(clips: { file: string; atSec: number; gainDb?: number }[], durationSec: number, out: string): Promise<string> {
  if (!clips.length) {
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${R}:cl=mono`, '-t', durationSec.toFixed(3), out]);
    return out;
  }
  const args = ['-v', 'error', '-y'];
  for (const c of clips) args.push('-i', c.file);
  const parts = clips.map((c, i) => `[${i}:a]aresample=${R},aformat=channel_layouts=mono,adelay=${ms(c.atSec)}:all=1,volume=${(c.gainDb ?? 0).toFixed(2)}dB[a${i}]`);
  const mix = `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,apad=whole_dur=${durationSec.toFixed(3)},atrim=0:${durationSec.toFixed(3)}[out]`;
  // конечная длительность и на выходе: в некоторых сборках FFmpeg apad+atrim без явного предела не завершаются
  args.push('-filter_complex', [...parts, mix].join(';'), '-map', '[out]', '-t', durationSec.toFixed(3), '-ac', '1', '-ar', String(R), out);
  await run('ffmpeg', args);
  return out;
}

export async function buildVoiceTrack(voices: VoicePlacement[], durationSec: number, workDir: string): Promise<string> {
  mkdirSync(workDir, { recursive: true });
  return placeTrack(voices, durationSec, path.join(workDir, 'voice.wav'));
}

export interface MixResult {
  file: string;
  integratedLufs: number;
  truePeakDb: number;
  maxVolumeDb: number;
}

export async function mixAudio(opts: { voiceTrack: string; sfx: SfxCue[]; durationSec: number; dataDir: string; workDir: string; levels: MixLevels }): Promise<MixResult> {
  const { workDir, levels, durationSec } = opts;
  mkdirSync(workDir, { recursive: true });
  // файлы эффектов создаются по одному разу (последовательно — без гонки за один файл)
  const files = new Map<string, string>();
  for (const id of new Set(opts.sfx.map((c) => c.id))) files.set(id, await ensureSfx(opts.dataDir, id));
  const sfxClips = opts.sfx.map((c) => ({ file: files.get(c.id)!, atSec: c.atSec, gainDb: c.gainDb }));
  const sfxTrack = await placeTrack(sfxClips, durationSec, path.join(workDir, 'sfx.wav'));
  const inputs = ['-i', opts.voiceTrack, '-i', sfxTrack];
  // мягкая компрессия речи (−18 dBFS, 3:1): срезает пики живого голоса, иначе нормализация упирается в потолок true peak
  let graph = `[0:a]volume=${levels.voiceDb}dB,acompressor=threshold=0.1:ratio=3:attack=5:release=80:makeup=1.5,asplit=2[v][vsc];[1:a]volume=${levels.sfxDb}dB[s]`;
  if (levels.music) {
    inputs.push('-i', await ensureMusicBed(opts.dataDir, durationSec));
    // музыка приглушается под речью (sidechain-компрессия по голосу)
    graph += `;[2:a]atrim=0:${durationSec.toFixed(3)},volume=${levels.musicDb}dB[m0];[m0][vsc]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=350[m];[v][s][m]amix=inputs=3:normalize=0[pre]`;
  } else graph += `;[vsc]anullsink;[v][s]amix=inputs=2:normalize=0[pre]`;
  const pre = path.join(workDir, 'premix.wav');
  await run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', '[pre]', '-ac', '1', '-ar', String(R), '-t', durationSec.toFixed(3), pre]);

  // loudnorm, проход 1 — замер
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', pre, '-af', `loudnorm=I=${levels.targetLufs}:TP=${levels.truePeakDb}:LRA=11:print_format=json`, '-f', 'null', '-']);
  const m = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1)) as Record<string, string>;
  // проход 2 — нормализация по замеру + ограничитель пиков
  const limit = Math.pow(10, (levels.truePeakDb - 0.5) / 20).toFixed(4);
  // Если линейная нормализация возможна (пики после усиления ниже потолка) — loudnorm linear. Иначе (живая речь с
  // высокими пиками) — усиление и пиковый ограничитель; ограничитель «съедает» часть громкости, поэтому усиление
  // подстраивается по замеру (до 3 итераций), пока итог не окажется в пределах ±0,5 LU от цели.
  let gain = Math.min(14, levels.targetLufs - Number(m.input_i));
  const linearOk = Number(m.input_tp) + gain <= levels.truePeakDb;
  const normalized = path.join(workDir, 'norm.wav');
  if (linearOk) {
    const lnorm = `loudnorm=I=${levels.targetLufs}:TP=${levels.truePeakDb}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
    await run('ffmpeg', ['-v', 'error', '-y', '-i', pre, '-af', `${lnorm},aresample=${R}`, '-c:a', 'pcm_f32le', normalized]);
  } else {
    for (let i = 0; i < 3; i++) {
      await run('ffmpeg', ['-v', 'error', '-y', '-i', pre, '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=${limit}:attack=3:release=60:level=false`, '-c:a', 'pcm_f32le', normalized]);
      const got = (await measure(normalized)).integratedLufs;
      if (Math.abs(got - levels.targetLufs) <= 0.5) break;
      gain = Math.min(20, gain + (levels.targetLufs - got));
    }
  }
  const out = path.join(workDir, 'mix.m4a');
  const tmp = `${out}.tmp.m4a`;
  await run('ffmpeg', ['-v', 'error', '-y', '-i', normalized, '-af', `alimiter=limit=${limit}:level=false,apad=whole_dur=${durationSec.toFixed(3)}`, '-t', durationSec.toFixed(3), '-ac', '2', '-ar', String(R), '-c:a', 'aac', '-b:a', '192k', tmp]);
  renameSync(tmp, out);
  const stats = await measure(out);
  return { file: out, ...stats };
}

/** Итоговая громкость (EBU R128) и пики готового файла. */
export async function measure(file: string): Promise<{ integratedLufs: number; truePeakDb: number; maxVolumeDb: number }> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true,volumedetect', '-f', 'null', '-']);
  const I = /I:\s+(-?[\d.]+) LUFS/g;
  let im: RegExpExecArray | null;
  let lufs = Number.NaN;
  while ((im = I.exec(stderr))) lufs = Number(im[1]);
  const tp = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(stderr.slice(stderr.lastIndexOf('True peak')));
  const mv = /max_volume: (-?[\d.]+) dB/.exec(stderr);
  return { integratedLufs: lufs, truePeakDb: tp ? Number(tp[1]) : Number.NaN, maxVolumeDb: mv ? Number(mv[1]) : Number.NaN };
}

/** Наложить звук на видео: видеопоток копируется без перекодирования, длительность — по видео. */
export async function muxAudio(video: string, audio: string, out: string): Promise<void> {
  const tmp = `${out}.mux.mp4`;
  await run('ffmpeg', ['-v', 'error', '-y', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'copy', '-shortest', '-movflags', '+faststart', tmp]);
  renameSync(tmp, out);
}

export async function hasRubberband(): Promise<boolean> {
  try {
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-filters']);
    return /\brubberband\b/.test(stdout);
  } catch {
    return false;
  }
}
