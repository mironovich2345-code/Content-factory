import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';
import { PROJECT_ROOT } from '../src/config/env.js';

/**
 * Smoke-проверка Remotion: сборка проекта и рендер одного кадра в PNG.
 * Бесплатно и локально. Браузер: REMOTION_BROWSER_EXECUTABLE (если задан),
 * иначе Remotion сам скачает Chrome Headless Shell при первом запуске.
 */
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE || null;
const outDir = path.join(PROJECT_ROOT, 'out', 'smoke');
mkdirSync(outDir, { recursive: true });

const serveUrl = await bundle({
  entryPoint: path.join(PROJECT_ROOT, 'src', 'video', 'index.ts'),
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
const composition = await selectComposition({ serveUrl, id: 'Smoke', browserExecutable });
const output = path.join(outDir, 'smoke-frame.png');
await renderStill({ composition, serveUrl, output, frame: 20, browserExecutable, scale: 0.25 });
console.log(`Remotion OK: ${path.relative(PROJECT_ROOT, output)} (${statSync(output).size} байт)`);
