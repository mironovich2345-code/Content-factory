import { readJson } from '../mg/read-json.js';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { preflight } from '../mg/preflight.js';
const root = 'r2/stress/';
const serveUrl = await bundle({
  entryPoint: resolve(root + 'inspect.tsx'),
  publicDir: null,
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
const browserExecutable = '/usr/bin/chromium';
const browser = await openBrowser('chrome', { browserExecutable });
const files = readdirSync(root + 'scenes')
  .sort()
  .map((f) => 'scenes/' + f)
  .concat(['probes/wide.json', 'probes/padding.json', 'probes/focus-drag.json']);
const results = [];
try {
  for (const file of files) {
    const layer = preflight(readJson(root + file));
    const opts = { serveUrl, browserExecutable, puppeteerInstance: browser, inputProps: { layer } };
    const composition = await selectComposition({ ...opts, id: 'Inspect' });
    const n = composition.durationInFrames;
    const frames = file.startsWith('probes/')
      ? [30, 60, 88]
      : [Math.floor(n * 0.29), Math.floor(n * 0.68), n - 5];
    const pixels: string[] = [];
    const dom = new Map();
    for (const frame of [...frames, frames[0]!]) {
      const shot = await renderStill({
        ...opts,
        composition,
        frame,
        imageFormat: 'png',
        onBrowserLog: (log) => {
          if (log.text.startsWith('R2-DOM ')) {
            const record = JSON.parse(log.text.slice(7));
            dom.set(record.frame, record);
          }
        },
      });
      pixels.push(createHash('sha256').update(shot.buffer!).digest('hex'));
      if (file.startsWith('probes/') || (layer.transparent && frame === frames[1]))
        writeFileSync(
          root + file.replace('.json', '-' + frame + '.png').replace('scenes/', 'probes/'),
          shot.buffer!,
        );
    }
    const match = pixels[0] === pixels.at(-1);
    results.push({ file, frames, pixels, match, dom: [...dom.values()] });
    writeFileSync(root + 'stills.json', JSON.stringify(results, null, 2) + '\n');
    console.log(file, match, dom.size);
  }
} finally {
  await browser.close({ silent: true });
}
