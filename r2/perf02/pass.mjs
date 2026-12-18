// One process per clip. Time the existing synchronous QC worker without changing its inputs.
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundle } from '@remotion/bundler';
import { openBrowser, selectComposition, renderMedia, renderStill } from '@remotion/renderer';

const [src, dir, name, seconds] = process.argv.slice(2);
const now = () => performance.now() / 1000;
let worker = 0;
child.spawnSync = new Proxy(child.spawnSync, {
  apply(target, self, args) {
    if (!args[1]?.some?.((x) => String(x).endsWith('/text-worker.ts')))
      return Reflect.apply(target, self, args);
    const start = now();
    try {
      return Reflect.apply(target, self, args);
    } finally {
      worker += now() - start;
    }
  },
});
syncBuiltinESMExports();
const { preflight } = await import(src + '/r2/mg/preflight.ts');
const { check } = await import(src + '/r2/qc/report.ts');
const { Config, status } = await import(src + '/r2/qc/config.ts');
const { inspectMedia } = await import(src + '/r2/qc/media.ts');
const scene = 'r2/examples/' + name + '.json';
const warm = seconds === '0';
const video = join(dir, 'clip.mp4');
const start = now();
const layer = preflight(JSON.parse(readFileSync(scene, 'utf8')));
const prep = now();
const serveUrl = await bundle({
  entryPoint: src + '/r2/mg/bench.tsx',
  publicDir: null,
  outDir: join(dir, 'bundle'),
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});
const built = now();
const browserExecutable = '/usr/bin/chromium';
const browser = await openBrowser('chrome', { browserExecutable });
const frames = new Map();
let render, rendered;
try {
  const opts = {
    serveUrl,
    browserExecutable,
    puppeteerInstance: browser,
    inputProps: { layer, checkText: true },
    onBrowserLog: ({ text }) => {
      if (text.startsWith('PERF02 ')) {
        const [, f, ms] = text.split(' ');
        frames.set(+f, +ms);
      }
    },
  };
  const composition = await selectComposition({ ...opts, id: 'MotionUI' });
  render = now();
  if (warm) await renderStill({ ...opts, composition, frame: 60 });
  else
    await renderMedia({
      ...opts,
      composition: { ...composition, durationInFrames: 30 * Number(seconds) },
      codec: 'h264',
      pixelFormat: 'yuv420p',
      crf: 16,
      concurrency: 2,
      outputLocation: video,
    });
  rendered = now();
} finally {
  await browser.close({ silent: true });
}
const closed = now();
const report = check({ scene, out: dir });
const checked = now();
const media = warm ? null : inspectMedia(video, Config.parse({ duration: Number(seconds) }));
const end = now();
const times = {
  prep_s: prep - start + render - built,
  build_s: built - prep,
  render_s: rendered - render,
  layout_sum_s: [...frames.values()].reduce((a, b) => a + b, 0) / 1000,
  measured_frames: frames.size,
  close_s: closed - rendered,
  text_worker_s: worker,
  scene_other_s: checked - closed - worker,
  media_qc_s: end - checked,
  qc_total_s: end - closed,
  scene: report.status,
  media: media ? status(media.issues) : 'warm',
  frames: media?.metrics.frames,
};
writeFileSync(join(dir, 'times.json'), JSON.stringify(times));
writeFileSync(join(dir, 'media.json'), JSON.stringify(media));
console.log(times);
if (
  report.status === 'FAIL' ||
  (src.endsWith('/after') && (!report.textMeasured || !worker)) ||
  (!warm && (times.frames !== 30 * Number(seconds) || times.media === 'FAIL' || frames.size !== times.frames))
)
  process.exitCode = 1;
