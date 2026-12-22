/**
 * Рендер роликов кампании: npx tsx campaign/scripts/render.ts <R1|…|R6|all> [--stills t1,t2] [--cover]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT = path.join(ROOT, 'campaign', 'out');
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE || '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const args = process.argv.slice(2);
const which = args[0] === 'all' || !args[0] ? ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'] : args[0].split(',');
const stillsArg = args.includes('--stills') ? args[args.indexOf('--stills') + 1]! : '';
const cover = args.includes('--cover');
const scale = args.includes('--half') ? 0.5 : 1;

const serveUrl = await bundle({
  entryPoint: path.join(ROOT, 'campaign', 'src', 'index.ts'),
  publicDir: path.join(ROOT, 'public'),
  webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
for (const id of which) {
  const dir = path.join(OUT, id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  if (cover) {
    const c = await selectComposition({ serveUrl, id: `${id}cover`, browserExecutable });
    await renderStill({ composition: c, serveUrl, output: path.join(dir, 'cover.png'), frame: 0, browserExecutable });
    console.log(id, 'cover');
    continue;
  }
  const comp = await selectComposition({ serveUrl, id, browserExecutable });
  if (stillsArg) {
    const ts = stillsArg === 'auto' ? Array.from({ length: Math.ceil(comp.durationInFrames / 15) }, (_, i) => i * 0.5) : stillsArg.split(',').map(Number);
    mkdirSync(path.join(dir, 'stills'), { recursive: true });
    for (const t of ts) {
      const f = Math.min(comp.durationInFrames - 1, Math.round(t * 30));
      await renderStill({ composition: comp, serveUrl, output: path.join(dir, 'stills', `${String(f).padStart(4, '0')}.png`), frame: f, browserExecutable, scale: 0.5 });
    }
    console.log(id, 'stills', ts.length);
    continue;
  }
  const t0 = Date.now();
  await renderMedia({
    composition: comp,
    serveUrl,
    codec: 'h264',
    crf: 17,
    frameRange: args.includes('--range') ? (args[args.indexOf('--range') + 1]!.split('-').map(Number) as [number, number]) : null,
    muted: true,
    outputLocation: path.join(dir, args.includes('--range') ? `range_${args[args.indexOf('--range') + 1]!.split('-')[0]!.padStart(4, '0')}.mp4` : 'video.mp4'),
    browserExecutable,
    // несколько вкладок одного браузера портят кадры с фильтрами и слоями (плитки) — рендерим в одну; быстрее: render_safe.sh
    concurrency: Number(process.env.CONC ?? 1),
    chromiumOptions: { gl: (process.env.GL || null) as null },
    scale,
    onProgress: ({ progress }) => {
      if (Math.round(progress * 100) % 20 === 0) process.stdout.write(`\r${id} ${Math.round(progress * 100)}%`);
    },
  });
  console.log(`\n${id} готов за ${((Date.now() - t0) / 1000).toFixed(0)} с`);
}
