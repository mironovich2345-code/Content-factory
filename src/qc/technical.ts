import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { durationRange } from '../video/engine/validate.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import type { QcCheck, QcIssue } from './types.js';

const execFileP = promisify(execFile);
const ff = (args: string[], timeout = 180_000) => execFileP('ffmpeg', ['-hide_banner', '-nostats', ...args], { timeout, maxBuffer: 64 * 1024 * 1024 });

/**
 * Бесплатная техническая проверка фактического MP4 (FFprobe/FFmpeg). Выполняется первой: при критической
 * технической ошибке платный ИИ-анализ не запускается.
 */

export interface ProbeInfo {
  width?: number;
  height?: number;
  fps?: number;
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  audioCodec?: string;
}

export async function probe(file: string): Promise<ProbeInfo> {
  const r = await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration', '-of', 'json', file], { timeout: 60_000 });
  const j = JSON.parse(r.stdout) as { streams: { codec_type: string; codec_name?: string; width?: number; height?: number; r_frame_rate?: string }[]; format?: { duration?: string } };
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = (v?.r_frame_rate ?? '0/1').split('/').map(Number);
  return { width: v?.width, height: v?.height, fps: d ? n! / d : undefined, durationSec: Number(j.format?.duration ?? 0), hasVideo: !!v, hasAudio: !!a, audioCodec: a?.codec_name };
}

interface Span {
  start: number;
  end: number;
}

const parseSpans = (stderr: string, startRe: RegExp, endRe: RegExp, total: number): Span[] => {
  const out: Span[] = [];
  let s: number | null = null;
  for (const line of stderr.split('\n')) {
    const a = startRe.exec(line);
    if (a) s = Number(a[1]);
    const b = endRe.exec(line);
    if (b && s !== null) {
      out.push({ start: s, end: Number(b[1]) });
      s = null;
    }
  }
  if (s !== null) out.push({ start: s, end: total });
  return out;
};

export async function blackSpans(file: string, total: number): Promise<Span[]> {
  const r = await ff(['-i', file, '-vf', 'blackdetect=d=0.25:pix_th=0.08', '-an', '-f', 'null', '-']);
  const out: Span[] = [];
  for (const m of r.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) out.push({ start: Number(m[1]), end: Number(m[2]) });
  return out.filter((x) => x.end <= total + 0.1);
}

/** Неподвижные эпизоды: кадр не меняется дольше minSec (freezedetect). */
export async function freezeSpans(file: string, total: number, minSec = 2.5): Promise<Span[]> {
  const r = await ff(['-i', file, '-vf', `freezedetect=n=0.001:d=${minSec}`, '-an', '-f', 'null', '-']);
  return parseSpans(r.stderr, /freeze_start: ([\d.]+)/, /freeze_end: ([\d.]+)/, total);
}

export async function silenceSpans(file: string, total: number, minSec: number, noiseDb = -50): Promise<Span[]> {
  const r = await ff(['-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minSec}`, '-f', 'null', '-']);
  return parseSpans(r.stderr, /silence_start: (-?[\d.]+)/, /silence_end: ([\d.]+)/, total).map((s) => ({ start: Math.max(0, s.start), end: s.end }));
}

export async function loudness(file: string): Promise<{ lufs: number; truePeak: number; maxVolume: number }> {
  const r = await ff(['-i', file, '-vn', '-af', 'ebur128=peak=true,volumedetect', '-f', 'null', '-']);
  const I = [...r.stderr.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1);
  const P = [...r.stderr.matchAll(/Peak:\s+(-?[\d.]+|-inf) dBFS/g)].at(-1);
  const M = /max_volume: (-?[\d.]+) dB/.exec(r.stderr);
  return { lufs: I ? Number(I[1]) : Number.NaN, truePeak: P && P[1] !== '-inf' ? Number(P[1]) : -Infinity, maxVolume: M ? Number(M[1]) : Number.NaN };
}

/** Ошибки декодирования (повреждённые кадры/пакеты). */
export async function decodeErrors(file: string): Promise<string[]> {
  const r = await execFileP('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? String(e) }));
  return r.stderr.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 20);
}

export interface TechnicalResult {
  info: ProbeInfo;
  checks: QcCheck[];
  issues: QcIssue[];
  freezes: Span[];
  critical: boolean;
}

/**
 * expected — утверждённая версия (эпизод после синхронизации с озвучкой): с ней сверяются длительность и формат.
 * expectedSha256 — sha256 файла, записанный при производстве; рассогласование = подмена файла.
 */
export async function technicalCheck(file: string, sha256: string, expected: EpisodeT, opts: { expectedSha256?: string } = {}): Promise<TechnicalResult> {
  const info = await probe(file);
  const checks: QcCheck[] = [];
  const issues: QcIssue[] = [];
  const add = (c: QcCheck) => checks.push(c);
  const issue = (i: Omit<QcIssue, 'method'>) => issues.push({ ...i, method: 'instrumental' });

  // формат и потоки
  const fmtOk = info.hasVideo && info.width === 1080 && info.height === 1920 && Math.abs((info.fps ?? 0) - 30) < 0.01;
  add({ id: 'format', title: 'Формат 1080×1920, 30 к/с, видеопоток', method: 'instrumental', mandatory: true, status: fmtOk ? 'passed' : 'failed', metrics: { width: info.width ?? 0, height: info.height ?? 0, fps: Math.round((info.fps ?? 0) * 100) / 100 } });
  if (!fmtOk) issue({ check: 'format', area: 'edit', severity: 'critical', problem: `формат ${info.width ?? '?'}×${info.height ?? '?'}, ${info.fps?.toFixed(2) ?? '?'} к/с${info.hasVideo ? '' : ', нет видеопотока'}`, fix: 'перерендерить с параметрами 1080×1920, 30 к/с' });
  add({ id: 'audio-stream', title: 'Аудиодорожка', method: 'instrumental', mandatory: true, status: info.hasAudio ? 'passed' : 'failed', metrics: { codec: info.audioCodec ?? 'нет' } });
  if (!info.hasAudio) issue({ check: 'audio-stream', area: 'edit', severity: 'critical', problem: 'в файле нет аудиодорожки', fix: 'повторить сведение и мультиплексирование звука' });

  // длительность и соответствие утверждённой версии
  const range = durationRange(expected);
  const expectedSec = episodeDurationSec(expected);
  const durOk = info.durationSec >= range.min - 0.05 && info.durationSec <= range.max + 0.05;
  add({ id: 'duration', title: `Длительность ${range.min}–${range.max} с`, method: 'instrumental', mandatory: true, status: durOk ? 'passed' : 'failed', metrics: { seconds: Math.round(info.durationSec * 100) / 100 } });
  if (!durOk) issue({ check: 'duration', area: 'script', severity: 'critical', problem: `длительность ${info.durationSec.toFixed(1)} с вне ${range.min}–${range.max} с`, fix: info.durationSec > range.max ? 'сократить текст или паузы' : 'дополнить текст' });
  const match = Math.abs(info.durationSec - expectedSec) <= 0.2 && (!opts.expectedSha256 || opts.expectedSha256 === sha256);
  add({ id: 'version', title: 'Файл соответствует утверждённой версии сценария', method: 'instrumental', mandatory: true, status: match ? 'passed' : 'failed', metrics: { expectedSec: Math.round(expectedSec * 100) / 100, actualSec: Math.round(info.durationSec * 100) / 100 } });
  if (!match) issue({ at: Math.min(info.durationSec, expectedSec), check: 'version', area: 'edit', severity: 'critical', problem: opts.expectedSha256 && opts.expectedSha256 !== sha256 ? 'файл отличается от записанного при производстве (sha256)' : `длительность файла ${info.durationSec.toFixed(2)} с не совпадает с утверждённой раскадровкой ${expectedSec.toFixed(2)} с — ролик обрезан или собран из другой версии`, fix: 'пересобрать ролик из утверждённой версии' });

  // повреждения
  const errs = info.hasVideo ? await decodeErrors(file) : ['нет видеопотока'];
  add({ id: 'decode', title: 'Повреждённые кадры и пакеты', method: 'instrumental', mandatory: true, status: errs.length ? 'failed' : 'passed', metrics: { errors: errs.length } });
  if (errs.length) issue({ check: 'decode', area: 'edit', severity: 'critical', problem: `ошибки декодирования: ${errs[0]!.slice(0, 120)}`, fix: 'перекодировать или перерендерить' });

  // чёрные и неподвижные кадры
  const black = info.hasVideo ? await blackSpans(file, info.durationSec) : [];
  add({ id: 'black', title: 'Чёрные и пустые кадры', method: 'instrumental', mandatory: true, status: black.length ? 'failed' : 'passed', metrics: { spans: black.length } });
  for (const b of black) issue({ at: b.start, until: b.end, check: 'black', area: 'edit', severity: b.end - b.start > 1 ? 'critical' : 'major', problem: `чёрный кадр ${(b.end - b.start).toFixed(1)} с`, fix: 'проверить сцену и переход в этом месте' });
  const freezes = info.hasVideo ? await freezeSpans(file, info.durationSec) : [];
  // финал с призывом может стоять дольше (дочитывают надпись), остальное — не дольше 2,5–3 с
  const longFreezes = freezes.filter((f) => f.end - f.start > (expected.kind === 'expert' ? 3.2 : 4));
  add({ id: 'static', title: 'Неоправданно статичные эпизоды', method: 'instrumental', mandatory: true, status: longFreezes.length ? 'failed' : 'passed', metrics: { spans: longFreezes.length } });
  for (const f of longFreezes) issue({ at: f.start, until: f.end, check: 'static', area: 'visual', severity: 'major', problem: `кадр не меняется ${(f.end - f.start).toFixed(1)} с`, fix: 'добавить визуальный акцент (элемент графики, смену плана) каждые 1,5–3 с' });

  // звук: громкость, клиппинг, тишина
  if (info.hasAudio) {
    const ld = await loudness(file);
    const loudOk = Number.isFinite(ld.lufs) && ld.lufs >= -16.5 && ld.lufs <= -12;
    add({ id: 'loudness', title: 'Громкость −14 LUFS ±2', method: 'instrumental', mandatory: true, status: loudOk ? 'passed' : 'failed', metrics: { lufs: ld.lufs, truePeak: ld.truePeak } });
    if (!loudOk) issue({ check: 'loudness', area: 'edit', severity: Number.isFinite(ld.lufs) && ld.lufs > -30 ? 'major' : 'critical', problem: `громкость ${Number.isFinite(ld.lufs) ? ld.lufs.toFixed(1) : '—'} LUFS`, fix: 'повторить нормализацию звука (−14 LUFS)' });
    const clipping = ld.maxVolume > -0.1 || ld.truePeak > -0.3;
    add({ id: 'clipping', title: 'Без клиппинга', method: 'instrumental', mandatory: true, status: clipping ? 'failed' : 'passed', metrics: { maxVolume: ld.maxVolume, truePeak: ld.truePeak } });
    if (clipping) issue({ check: 'clipping', area: 'edit', severity: 'major', problem: `перегруз: пик ${ld.truePeak.toFixed(1)} dBTP`, fix: 'включить лимитер, снизить уровень эффектов' });
    const silent = await silenceSpans(file, info.durationSec, 2.5);
    add({ id: 'silence', title: 'Без продолжительной тишины', method: 'instrumental', mandatory: true, status: silent.length ? 'failed' : 'passed', metrics: { spans: silent.length } });
    for (const s of silent) issue({ at: s.start, until: s.end, check: 'silence', area: 'edit', severity: s.end - s.start > 5 ? 'critical' : 'major', problem: `тишина ${(s.end - s.start).toFixed(1)} с`, fix: 'проверить озвучку и сведение в этом месте' });
  } else {
    for (const id of ['loudness', 'clipping', 'silence']) add({ id, title: id, method: 'instrumental', mandatory: true, status: 'failed', reason: 'нет аудиодорожки' });
  }
  return { info, checks, issues, freezes, critical: issues.some((i) => i.severity === 'critical') };
}
