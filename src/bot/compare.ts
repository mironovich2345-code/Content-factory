import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PROJECT_ROOT } from '../config/env.js';

const run = promisify(execFile);

/**
 * Эталон рендера и сверка с ним.
 *
 * Эталон (reference/<episode>/) рендерится в среде разработки с теми же настройками, что и на сервере
 * (1080×1920, 30 к/с, h264, crf 20, yuv420p, тот же JSON эпизода и площадка). Сверка видео с сервера:
 *  - метаданные: разрешение, частота кадров, число кадров, длительность, кодек, формат пикселей;
 *  - кадры в контрольные моменты: SSIM (ffmpeg) против эталонных PNG. SSIM чувствителен к положению
 *    персонажей и предметов, шрифтам, субтитрам и фазе анимации, поэтому расхождение в любом из них
 *    снижает показатель.
 */

export const REFERENCE_ROOT = path.join(PROJECT_ROOT, 'reference');
/**
 * Пороги SSIM кадра. Замер: независимые рендеры одного сценария дают 0,995–1,000; сдвиг анимации на 0,1 с (3 кадра)
 * даёт ≈ 0,98, на 0,5 с — ≈ 0,91. STRICT — «совпадает»; между порогами — «мелкие отличия» (например, сглаживание
 * шрифтов другой сборкой Chromium), нужен визуальный просмотр; ниже MIN — расхождение.
 */
export const STRICT_SSIM = 0.99;
export const MIN_SSIM = 0.97;
/** Контрольные моменты (с): хук, каждая сцена, крупные планы, финал. */
export const REFERENCE_TIMES = [0.5, 3.0, 4.5, 9.5, 11.5, 13.5, 16.5, 21, 23, 27.5, 31, 34, 37];

export interface VideoMeta {
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSec: number;
  codec: string;
  pixFmt: string;
}

export interface ReferenceMeta extends VideoMeta {
  episodeId: string;
  scriptHash: string;
  platform: string;
  times: number[];
  videoSha256: string;
  renderedAt: string;
  renderSettings: { codec: 'h264'; crf: number; pixelFormat: string; concurrency: number };
  environment: string;
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve()).on('error', reject);
  });
  return h.digest('hex');
}

export async function probeVideo(file: string): Promise<VideoMeta> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames,codec_name,pix_fmt:format=duration',
    '-of', 'json', file,
  ]);
  const j = JSON.parse(stdout) as { streams: Array<Record<string, string | number>>; format: { duration: string } };
  const s = j.streams[0]!;
  const [n, d] = String(s.r_frame_rate).split('/').map(Number);
  return {
    width: Number(s.width),
    height: Number(s.height),
    fps: d ? n! / d : Number(n),
    frames: Number(s.nb_read_frames),
    durationSec: Number(j.format.duration),
    codec: String(s.codec_name),
    pixFmt: String(s.pix_fmt),
  };
}

/** Кадр с точным номером (select по n), без зависимости от поиска по ключевым кадрам. */
export async function extractFrame(video: string, frame: number, out: string): Promise<string> {
  mkdirSync(path.dirname(out), { recursive: true });
  // PNG без потерь с усиленным сжатием. Эталон и проверяемые кадры проходят один и тот же путь yuv → rgb24:
  // другой формат (например, WebP) декодируется иначе и занижает SSIM.
  await run('ffmpeg', ['-v', 'error', '-y', '-i', video, '-vf', `select=eq(n\\,${frame})`, '-vsync', '0', '-frames:v', '1', '-pred', 'mixed', '-compression_level', '9', out]);
  return out;
}

export async function ssim(a: string, b: string): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-v', 'info', '-nostats', '-i', a, '-i', b, '-lavfi', 'ssim', '-f', 'null', '-']);
  const m = /All:([0-9.]+)/.exec(stderr);
  if (!m) throw new Error('ffmpeg ssim: не удалось прочитать результат');
  return Number(m[1]);
}

const frameName = (t: number) => `t${t.toFixed(1).replace('.', '_')}.png`;

/** Создание эталона из готового видео. */
export async function makeReference(opts: {
  video: string;
  episodeId: string;
  scriptHash: string;
  platform: string;
  concurrency: number;
  dir?: string;
  times?: number[];
  environment?: string;
}): Promise<ReferenceMeta> {
  const dir = opts.dir ?? path.join(REFERENCE_ROOT, opts.episodeId);
  const meta = await probeVideo(opts.video);
  const times = (opts.times ?? REFERENCE_TIMES).filter((t) => t < meta.durationSec);
  for (const t of times) await extractFrame(opts.video, Math.round(t * meta.fps), path.join(dir, 'frames', frameName(t)));
  const ref: ReferenceMeta = {
    ...meta,
    episodeId: opts.episodeId,
    scriptHash: opts.scriptHash,
    platform: opts.platform,
    times,
    videoSha256: await sha256File(opts.video),
    renderedAt: new Date().toISOString(),
    renderSettings: { codec: 'h264', crf: 20, pixelFormat: 'yuv420p', concurrency: opts.concurrency },
    environment:
      opts.environment ??
      (process.env.REMOTION_BUNDLE_DIR
        ? `production Docker-образ (Chromium ${process.env.REMOTION_BROWSER_EXECUTABLE ?? ''}), изолированный рендер, GL ${process.env.RENDER_GL ?? 'default'}`
        : 'среда разработки, Remotion 4.0.547'),
  };
  writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(ref, null, 2) + '\n');
  return ref;
}

export interface CompareCheck {
  name: string;
  ok: boolean;
  detail: string;
}
export interface CompareResult {
  ok: boolean;
  checks: CompareCheck[];
  frames: { t: number; ssim: number; ok: boolean }[];
  minSsim: number;
  summary: string;
}

export function referenceFor(episodeId: string | undefined, dir = REFERENCE_ROOT): ReferenceMeta | undefined {
  if (!episodeId) return undefined;
  const f = path.join(dir, episodeId, 'meta.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as ReferenceMeta) : undefined;
}

/** Сверка видео с эталоном. workDir — куда извлекать кадры проверяемого видео. */
export async function compareWithReference(video: string, refDir: string, workDir: string, scriptHash?: string): Promise<CompareResult> {
  const ref = JSON.parse(readFileSync(path.join(refDir, 'meta.json'), 'utf8')) as ReferenceMeta;
  const meta = await probeVideo(video);
  const checks: CompareCheck[] = [
    { name: 'сценарий', ok: !scriptHash || scriptHash === ref.scriptHash, detail: scriptHash ? `${scriptHash.slice(0, 12)} / эталон ${ref.scriptHash.slice(0, 12)}` : 'не проверялся' },
    { name: 'разрешение', ok: meta.width === ref.width && meta.height === ref.height, detail: `${meta.width}×${meta.height} / ${ref.width}×${ref.height}` },
    { name: 'FPS', ok: Math.abs(meta.fps - ref.fps) < 0.01, detail: `${meta.fps} / ${ref.fps}` },
    { name: 'кадров', ok: meta.frames === ref.frames, detail: `${meta.frames} / ${ref.frames}` },
    { name: 'длительность', ok: Math.abs(meta.durationSec - ref.durationSec) <= 1 / ref.fps + 0.001, detail: `${meta.durationSec.toFixed(3)} / ${ref.durationSec.toFixed(3)} с` },
    { name: 'кодек', ok: meta.codec === ref.codec && meta.pixFmt === ref.pixFmt, detail: `${meta.codec} ${meta.pixFmt} / ${ref.codec} ${ref.pixFmt}` },
  ];
  const frames: CompareResult['frames'] = [];
  for (const t of ref.times) {
    const out = await extractFrame(video, Math.round(t * meta.fps), path.join(workDir, frameName(t)));
    const v = await ssim(out, path.join(refDir, 'frames', frameName(t)));
    frames.push({ t, ssim: v, ok: v >= MIN_SSIM });
  }
  const minSsim = frames.length ? Math.min(...frames.map((f) => f.ssim)) : 0;
  checks.push({ name: 'кадры (SSIM)', ok: frames.length > 0 && frames.every((f) => f.ok), detail: `мин. ${minSsim.toFixed(4)} по ${frames.length} кадрам, порог ${MIN_SSIM}` });
  const ok = checks.every((c) => c.ok);
  const bad = checks.filter((c) => !c.ok).map((c) => c.name);
  const exact = frames.every((f) => f.ssim >= STRICT_SSIM);
  return {
    ok,
    checks,
    frames,
    minSsim,
    summary: ok ? `${exact ? 'совпадает' : 'мелкие отличия, нужен просмотр'}: SSIM ≥ ${minSsim.toFixed(3)} (${frames.length} кадров), ${meta.width}×${meta.height}, ${meta.fps} к/с, ${meta.frames} кадров` : `расхождения: ${bad.join(', ')} (SSIM мин. ${minSsim.toFixed(3)})`,
  };
}
