// Use a freshly built MotionUI bundle (see README). Never reuse a tab across JSON inputs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openBrowser, selectComposition, renderStill } from '@remotion/renderer';
import { preflight } from '../mg/preflight.js';

const bundle = process.argv[2];
if (!bundle) throw Error('Expected path to the MotionUI bundle');
const browserExecutable = process.env.R1_BROWSER ?? '/usr/bin/chromium';
const browser = await openBrowser('chrome', { browserExecutable });
try {
  for (const name of ['orbit', 'pass', 'pulse']) {
    const scene = JSON.parse(readFileSync('r2/mg04/' + name + '/scene.json', 'utf8'));
    const samples = { plain: [] as number[], full: [] as number[] };
    let digest = '';
    for (const mode of ['plain', 'full', 'full', 'plain'] as const) {
      const layer = preflight(mode === 'plain' ? { ...scene, effects: undefined } : scene);
      const opts = {
        serveUrl: resolve(bundle),
        browserExecutable,
        puppeteerInstance: browser,
        inputProps: { layer, checkText: true },
      };
      const composition = await selectComposition({ ...opts, id: 'MotionUI' });
      for (const frame of [110, 210, 110]) {
        const start = performance.now();
        const { buffer } = await renderStill({ ...opts, composition, frame, imageFormat: 'png' });
        samples[mode].push(Math.round(performance.now() - start));
        if (!buffer) throw Error('No PNG for ' + name);
        const hash = createHash('sha256').update(buffer).digest('hex');
        if (mode === 'full') {
          if (!digest) digest = hash;
          if ((frame === 110) !== (digest === hash))
            throw Error('Unexpected frame hash ' + name + ': ' + frame);
        }
      }
    }
    console.log(JSON.stringify({ name, frame110: digest, png_ms: samples }));
  }
} finally {
  await browser.close({ silent: true });
}
