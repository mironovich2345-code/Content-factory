import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { PROJECT_ROOT } from '../config/env.js';

/**
 * Рендер на Remotion: бандл (один раз), кадры, MP4.
 *
 * Кеш webpack. Remotion задаёт cache.type=filesystem ПОСЛЕ webpackOverride и без cacheDirectory, поэтому
 * webpack пишет в <проект>/node_modules/.cache. В Docker-образе node_modules/.cache — символическая ссылка
 * на WEBPACK_CACHE_DIR (/tmp/cf-webpack-cache), который entrypoint создаёт с владельцем app.
 * Права записи на node_modules не выдаются. Локально node_modules и так доступен для записи.
 */
export const WEBPACK_CACHE_DIR = '/tmp/cf-webpack-cache';

const browserExecutable = () => process.env.REMOTION_BROWSER_EXECUTABLE || null;
/** Режим GL для CLI-рендера (бот передаёт свой из RENDER_GL). 'default' — выбор Chromium. */
const glEnv = process.env.RENDER_GL;
// CF-03.1.1: прежний режим swangle (SwiftShader через ANGLE) в 3,9 раза медленнее на 1 vCPU при той же картинке.
const chromiumOptions = glEnv && glEnv !== 'default' ? { gl: glEnv as 'swangle' } : {};
const frameTimeout = () => Number(process.env.RENDER_FRAME_TIMEOUT_MS) || 120_000;

let bundled: Promise<string> | undefined;

/**
 * Каталог заранее собранного бандла (собирается при сборке Docker-образа: `node dist/video/prebundle.js`).
 * Если он есть — webpack во время рендера не запускается (экономия ≈ 1–2 мин CPU и сотен МБ памяти).
 */
export function prebuiltBundleDir(): string | undefined {
  const dir = process.env.REMOTION_BUNDLE_DIR;
  return dir && existsSync(path.join(dir, 'index.html')) ? dir : undefined;
}

export function getBundle(opts: { usePrebuilt?: boolean; outDir?: string } = {}): Promise<string> {
  const pre = opts.usePrebuilt === false ? undefined : prebuiltBundleDir();
  if (pre) return Promise.resolve(pre);
  bundled ??= (async () => {
    return bundle({
      ...(opts.outDir ? { outDir: opts.outDir } : {}),
      entryPoint: path.join(PROJECT_ROOT, 'src', 'video', 'index.ts'),
      publicDir: path.join(PROJECT_ROOT, 'public'),
      webpackOverride: (c) => ({
        ...c,
        resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
      }),
    });
  })();
  return bundled;
}

export async function renderSmokeFrame(outDir: string): Promise<{ file: string; bytes: number; ms: number }> {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: 'Smoke', browserExecutable: browserExecutable(), chromiumOptions });
  const file = path.join(outDir, 'smoke-frame.png');
  await renderStill({ composition, serveUrl, output: file, frame: 20, browserExecutable: browserExecutable(), chromiumOptions, scale: 0.25 });
  return { file, bytes: statSync(file).size, ms: Date.now() - started };
}

export async function renderStillFrame(opts: { id: string; props: Record<string, unknown>; frame: number; out: string; scale?: number }): Promise<string> {
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: opts.id, inputProps: opts.props, browserExecutable: browserExecutable(), chromiumOptions });
  mkdirSync(path.dirname(opts.out), { recursive: true });
  await renderStill({
    composition,
    serveUrl,
    output: opts.out,
    frame: Math.min(opts.frame, composition.durationInFrames - 1),
    inputProps: opts.props,
    browserExecutable: browserExecutable(),
    chromiumOptions,
    scale: opts.scale ?? 1,
  });
  return opts.out;
}

export async function renderVideo(opts: {
  id: string;
  props: Record<string, unknown>;
  out: string;
  concurrency?: number;
  onProgress?: (p: number) => void;
}): Promise<{ file: string; ms: number; frames: number }> {
  const started = Date.now();
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: opts.id, inputProps: opts.props, browserExecutable: browserExecutable(), chromiumOptions });
  mkdirSync(path.dirname(opts.out), { recursive: true });
  await renderMedia({
    composition,
    serveUrl,
    codec: 'h264',
    crf: 20,
    pixelFormat: 'yuv420p',
    outputLocation: opts.out,
    inputProps: opts.props,
    concurrency: opts.concurrency ?? (Number(process.env.RENDER_CONCURRENCY) || 2),
    timeoutInMilliseconds: frameTimeout(),
    browserExecutable: browserExecutable(),
    chromiumOptions,
    onProgress: ({ progress }) => opts.onProgress?.(progress),
  });
  return { file: opts.out, ms: Date.now() - started, frames: composition.durationInFrames };
}
