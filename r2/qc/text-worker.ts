// Keep the synchronous QC API. Only validated data crosses stdin.
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const layer = JSON.parse(readFileSync(0, 'utf8'));
const serveUrl = await bundle({
  entryPoint: fileURLToPath(new URL('./text-frame.tsx', import.meta.url)),
  publicDir: null,
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
try {
  const browserExecutable = process.env.R1_BROWSER ?? '/usr/bin/chromium';
  const browser = await openBrowser('chrome', { browserExecutable });
  try {
    const opts = { serveUrl, browserExecutable, puppeteerInstance: browser, inputProps: { layer } };
    const composition = await selectComposition({ ...opts, id: 'Text' });
    let result: string | undefined;
    await renderStill({
      ...opts,
      composition,
      frame: 0,
      onBrowserLog: (log) => {
        if (log.text.startsWith('R2-TEXT ')) result = log.text.slice(8);
      },
    });
    if (!result) throw Error('Missing Chromium text measurements');
    process.stdout.write(result);
  } finally {
    await browser.close({ silent: true });
  }
} finally {
  rmSync(serveUrl, { recursive: true, force: true });
}
