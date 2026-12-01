import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
/** FFmpeg с жёстким тайм-аутом: зависание даёт ошибку с причиной, а не вечное ожидание. */
const run = (cmd: string, args: string[]) => execFileP(cmd, args, { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });

/**
 * Библиотека звуковых эффектов и музыкальной подложки (CF-03.3).
 *
 * Все звуки СИНТЕЗИРУЮТСЯ кодом (генераторы FFmpeg: синусы, шум, огибающие) — это собственные звуки проекта,
 * без сторонних записей, поэтому коммерческое использование разрешено без ограничений и атрибуции.
 * Файлы создаются один раз и кешируются на Volume (<CF_DATA_DIR>/sfx).
 */

export const SFX_LICENSE = 'собственная процедурная генерация Content Factory (FFmpeg lavfi), коммерческое использование разрешено';

export interface SfxDef {
  id: string;
  label: string;
  durationSec: number;
  /** Выражение источника lavfi + фильтры. */
  graph: string;
}

const R = 48000;
/** Огибающая «атака-спад» для aevalsrc. */
const env = (attack: number, decay: number) => `(min(t/${attack},1)*exp(-max(t-${attack},0)/${decay}))`;

export const SFX: Readonly<Record<string, SfxDef>> = {
  notification: {
    id: 'notification',
    label: 'уведомление смартфона (двойной сигнал)',
    durationSec: 0.6,
    graph: `aevalsrc='0.5*${env(0.005, 0.08)}*sin(2*PI*1320*t)+0.5*gt(t,0.16)*${env(0.005, 0.12).replace(/t/g, '(t-0.16)')}*sin(2*PI*1760*(t-0.16))':s=${R}:d=0.6`,
  },
  phone_vibrate: {
    id: 'phone_vibrate',
    label: 'вибрация телефона',
    durationSec: 1.1,
    graph: `aevalsrc='0.6*lt(mod(t,0.5),0.32)*sin(2*PI*150*t)*(0.6+0.4*sin(2*PI*30*t))':s=${R}:d=1.1,lowpass=f=900`,
  },
  alarm: {
    id: 'alarm',
    label: 'будильник',
    durationSec: 1.6,
    graph: `aevalsrc='0.45*lt(mod(t,0.4),0.18)*sin(2*PI*2000*t)':s=${R}:d=1.6`,
  },
  keyboard: {
    id: 'keyboard',
    label: 'клавиатура (серия нажатий)',
    durationSec: 1.4,
    graph: `anoisesrc=d=1.4:c=white:r=${R}:a=0.9,volume='if(lt(mod(t*11+0.37*sin(t*7),1),0.12),1,0)':eval=frame,highpass=f=1800,lowpass=f=7000`,
  },
  steps: {
    id: 'steps',
    label: 'шаги',
    durationSec: 1.6,
    graph: `aevalsrc='0.8*lt(mod(t,0.4),0.06)*exp(-mod(t,0.4)/0.02)*sin(2*PI*90*t)':s=${R}:d=1.6,lowpass=f=600`,
  },
  door: {
    id: 'door',
    label: 'дверь (закрывается)',
    durationSec: 0.8,
    graph: `aevalsrc='0.9*${env(0.004, 0.09)}*sin(2*PI*70*t)+0.25*lt(t,0.25)*sin(2*PI*(420+260*t)*t)*${env(0.01, 0.1)}':s=${R}:d=0.8,lowpass=f=1500`,
  },
  sigh: {
    id: 'sigh',
    label: 'вздох',
    durationSec: 1.2,
    graph: `anoisesrc=d=1.2:c=pink:r=${R}:a=0.5,volume='sin(PI*t/1.2)^2':eval=frame,bandpass=f=700:width_type=o:w=2,lowpass=f=2500`,
  },
  whoosh: {
    id: 'whoosh',
    label: 'смена кадра (свист)',
    durationSec: 0.5,
    graph: `anoisesrc=d=0.5:c=white:r=${R}:a=0.5,volume='sin(PI*t/0.5)^3':eval=frame,bandpass=f=1600:width_type=o:w=2`,
  },
  impact: {
    id: 'impact',
    label: 'удар (комедийный акцент)',
    durationSec: 0.6,
    graph: `aevalsrc='0.95*${env(0.002, 0.12)}*sin(2*PI*(110-60*t)*t)':s=${R}:d=0.6,lowpass=f=400`,
  },
  pop: {
    id: 'pop',
    label: 'появление предмета (щелчок)',
    durationSec: 0.25,
    graph: `aevalsrc='0.6*${env(0.002, 0.03)}*sin(2*PI*(900-1500*t)*t)':s=${R}:d=0.25`,
  },
};

export type SfxId = keyof typeof SFX;

export function sfxDir(dataDir: string): string {
  return path.join(dataDir, 'sfx');
}

/** Файл эффекта (создаётся при первом обращении). */
export async function ensureSfx(dataDir: string, id: string): Promise<string> {
  const def = SFX[id];
  if (!def) throw new Error(`неизвестный звуковой эффект ${id}`);
  const dir = sfxDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${id}.v1.wav`);
  if (existsSync(out)) return out;
  const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.wav`;
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', def.graph, '-ac', '1', '-ar', String(R), '-t', String(def.durationSec), tmp]);
  renameSync(tmp, out);
  return out;
}

/**
 * Музыкальная подложка: спокойные аккорды (синусы с медленной огибающей), собственная генерация.
 * Длительность — под ролик; громкость регулируется отдельно (AUDIO_MUSIC_GAIN_DB) и приглушается под речью.
 */
export async function ensureMusicBed(dataDir: string, durationSec: number): Promise<string> {
  const dir = sfxDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const d = Math.ceil(durationSec);
  const out = path.join(dir, `music-bed.v1.${d}s.wav`);
  if (existsSync(out)) return out;
  // последовательность аккордов по 4 с: C – Am – F – G (частоты трезвучий), мягкая атака
  const chords = [
    [261.63, 329.63, 392.0],
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 293.66],
  ];
  const term = (c: number[], i: number) => {
    const sel = `eq(floor(mod(t,16)/4),${i})`;
    const sw = `(0.5-0.5*cos(2*PI*mod(t,4)/4))`;
    return `${sel}*${sw}*(${c.map((f) => `sin(2*PI*${f}*t)`).join('+')})`;
  };
  const expr = `0.12*(${chords.map(term).join('+')})`;
  const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.wav`;
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=${R}:d=${d}`, '-af', 'lowpass=f=2200', '-ac', '1', '-ar', String(R), tmp]);
  renameSync(tmp, out);
  return out;
}
