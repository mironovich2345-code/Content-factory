import { readJson } from './read-json.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundle } from '@remotion/bundler';
import { selectComposition, renderMedia, renderStill } from '@remotion/renderer';
import { preflight } from './preflight.js';

const [file, out, ...frames] = process.argv.slice(2);
if (!file || !out) throw Error('Usage: tsx r2/mg/render.ts layer.json out.mp4 [frame ...]');
const layer = preflight(readJson(file));
const start = performance.now();
mkdirSync(dirname(out), { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'motion-ui-'));
try {
  const serveUrl = await bundle({
    entryPoint: resolve('r2/mg/index.tsx'),
    publicDir: null,
    outDir: dir,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });
  const options = {
    serveUrl,
    inputProps: { layer, checkText: process.env.MG_CHECK_TEXT === '1' },
    browserExecutable: process.env.R1_BROWSER ?? '/usr/bin/chromium',
  };
  const composition = await selectComposition({ ...options, id: 'MotionUI' });
  const before = performance.now();
  if (frames.length)
    for (const frame of frames)
      await renderStill({
        ...options,
        composition,
        frame: Number(frame),
        output: out + '-' + frame + '.png',
      });
  else
    await renderMedia({
      ...options,
      composition,
      codec: 'h264',
      crf: 16,
      pixelFormat: 'yuv420p',
      outputLocation: out,
    });
  console.log({
    mediaSeconds: (performance.now() - before) / 1000,
    totalSeconds: (performance.now() - start) / 1000,
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
