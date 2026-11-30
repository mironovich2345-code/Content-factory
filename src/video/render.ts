import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';
import { PROJECT_ROOT } from '../config/env.js';

/**
 * Рендер тестового кадра композиции Smoke (бесплатно, локально в контейнере).
 * Браузер: REMOTION_BROWSER_EXECUTABLE (в Docker-образе — системный Chromium),
 * иначе Remotion скачает Chrome Headless Shell.
 */
export async function renderSmokeFrame(outDir: string): Promise<{ file: string; bytes: number; ms: number }> {
  const started = Date.now();
  const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE || null;
  mkdirSync(outDir, { recursive: true });
  const serveUrl = await bundle({
    entryPoint: path.join(PROJECT_ROOT, 'src', 'video', 'index.ts'),
    webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
  });
  const chromiumOptions = { gl: 'swangle' as const };
  const composition = await selectComposition({ serveUrl, id: 'Smoke', browserExecutable, chromiumOptions });
  const file = path.join(outDir, 'smoke-frame.png');
  await renderStill({ composition, serveUrl, output: file, frame: 20, browserExecutable, chromiumOptions, scale: 0.25 });
  return { file, bytes: statSync(file).size, ms: Date.now() - started };
}
