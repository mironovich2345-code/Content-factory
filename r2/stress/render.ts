import { readJson } from '../mg/read-json.js';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition, openBrowser } from '@remotion/renderer';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { preflight } from '../mg/preflight.js';
import { check } from '../qc/report.js';

const [name, cache] = process.argv.slice(2);
const dir = 'r2/stress/results/' + name,
  scene = 'r2/stress/scenes/' + name + '.json',
  video = dir + '/clip.mp4';
const now = () => performance.now() / 1000;
const start = now();
if (name === 'build') {
  await bundle({
    entryPoint: resolve('r2/mg/index.tsx'),
    publicDir: null,
    outDir: resolve(cache!),
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });
  console.log('bundle', now() - start);
} else {
  const layer = preflight(readJson(scene));
  const browserExecutable = '/usr/bin/chromium';
  const browser = await openBrowser('chrome', { browserExecutable });
  let render: number;
  try {
    const opts = {
      serveUrl: resolve(cache!),
      browserExecutable,
      puppeteerInstance: browser,
      inputProps: { layer },
    };
    const composition = await selectComposition({ ...opts, id: 'MotionUI' });
    render = now();
    writeFileSync(dir + '/stages.json', JSON.stringify({ prep_s: render - start }));
    await renderMedia({
      ...opts,
      composition,
      codec: 'h264',
      crf: 16,
      pixelFormat: 'yuv420p',
      concurrency: 2,
      outputLocation: video,
    });
  } finally {
    await browser.close({ silent: true });
  }
  const qc = now();
  const stages = { prep_s: render - start, render_s: qc - render };
  writeFileSync(dir + '/stages.json', JSON.stringify(stages));
  check({ scene, video, out: dir });
  writeFileSync(dir + '/stages.json', JSON.stringify({ ...stages, qc_s: now() - qc }));
}
