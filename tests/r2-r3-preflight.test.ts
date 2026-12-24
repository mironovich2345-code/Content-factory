import { afterAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { bundle } from '@remotion/bundler';
import { openBrowser, selectComposition, renderStill } from '@remotion/renderer';
import { localTime, placementGrid, sampleIndex } from '../r2/mg/grid.js';
import { prepareSequence } from '../r2/mg/preflight.js';
import { check, checkSequence } from '../r2/qc/report.js';
import { inspectOnGrid } from '../r2/qc/scene.js';
import { Config } from '../r2/qc/config.js';
import { run } from '../r2/qc/media.js';

const dir = mkdtempSync(join(tmpdir(), 'preflight01-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function job(raw: unknown) {
  const out = mkdtempSync(join(dir, 'out-'));
  const scene = join(out, 'scene.json');
  writeFileSync(scene, JSON.stringify(raw));
  return { scene, out };
}
const label = { kind: 'label', id: 'x', text: 'OK', x: 100, y: 300, w: 300, h: 120, t: 0, enter: 0, exit: 0 };
const placement = { t: 0.01, dur: 1, fps: 30 };
const flash = { duration: 1, items: [{ ...label, end: 0.01 }] };
const matrix = [24, 30, 60].flatMap((fps) => [0, 0.01, 0.1, 0.333].map((t) => ({ fps, t, dur: 0.21 })));
it.each(matrix)('samples the global half-open interval at $fps FPS from $t', (p) => {
  const { fps, t, dur } = p;
  const frames = Array.from({ length: fps }, (_, i) => i).filter((i) => i / fps >= t && i / fps < t + dur);
  const grid = placementGrid(p);
  expect(grid.from).toBe(frames[0]);
  expect(grid.durationInFrames).toBe(frames.length);
  frames.forEach((n, i) => {
    expect(localTime(grid, i)).toBeCloseTo(n / fps - t, 12);
    expect(sampleIndex(grid, n / fps - t)).toBe(i);
  });
  expect(sampleIndex(grid, dur)).toBe(frames.length);
  expect(() => localTime(grid, frames.length)).toThrow();
  const prepare = () => prepareSequence({ ...flash, duration: dur }, p);
  if (frames.some((n) => n / fps - t < 0.01)) expect(prepare().grid).toEqual(grid);
  else expect(prepare).toThrow(/No visible frame/);
});
it('rejects empty, conflicting, truncated or mismatched windows', () => {
  const j = job({ duration: 1, items: [label] });
  for (const c of [{ fps: 24 }, { duration: 1 }])
    expect(checkSequence({ ...j, config: c }, placement).status).toBe('FAIL');
  for (const change of [{ fps: 0 }, { t: -1 }, { dur: 0.001 }, { dur: 1.001 }])
    expect(checkSequence(j, { ...placement, ...change }).status).toBe('FAIL');
});
it('rejects an invisible flash and accepts a phase-only flash', () => {
  const j = job(flash);
  expect(check(j).status).toBe('PASS');
  const r = checkSequence(j, placement);
  expect(r.status).toBe('FAIL');
  expect(r.issues[0]?.description).toContain('No visible frame: x');
  const shifted = job({ duration: 1, items: [{ ...label, t: 0.02, end: 0.03 }] });
  expect(check(shifted).status).toBe('FAIL');
  expect(checkSequence(shifted, placement).status).toBe('PASS');
}, 120000);
it('measures a caret on global frame 1 only after placement', () => {
  const j = job({
    duration: 1,
    items: [
      {
        ...label,
        font: 'DejaVu Sans Mono',
        w: 245,
        text: '0123456789',
        typing: { t: 0, dur: 0.02 },
        progress: { t: 0, dur: 0.03 },
      },
    ],
  });
  expect(check(j).status).toBe('PASS');
  const r = checkSequence(j, placement);
  expect(r.issues.find((f) => f.code === 'TEXT_CLIPPED')?.start).toBeCloseTo(1 / 30, 12);
  expect(r.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: 'TEXT_CLIPPED',
        description: expect.stringContaining('typing frame 1 '),
      }),
    ]),
  );
}, 120000);
it('reports geometry on the global frame clock', () => {
  const item = { ...label, t: 0.02, end: 0.24, fill: '#ff0000' };
  const r = checkSequence(job({ duration: 1, items: [item, { ...item, id: 'y' }] }), placement);
  const overlap = r.issues.find((f) => f.code === 'OVERLAP');
  expect(overlap?.start).toBeCloseTo(1 / 30);
  expect(overlap?.end).toBeCloseTo(7 / 30);
}, 90000);
it('compares Sequence PNGs, animated bar and host contact sheet with global frame numbers', async () => {
  const p = { ...placement, dur: 0.21 };
  const raw = {
    duration: p.dur,
    transparent: true,
    motion: { events: [{ type: 'highlight', targets: ['bar'], t: 0.03, dur: 0.09, color: '#ffffff' }] },
    items: [
      {
        ...label,
        text: 'PAY',
        t: 0.02,
        end: 0.03,
        x: 140,
        y: 760,
        size: 76,
        color: '#ffffff',
        fill: '#ff0000',
      },
      {
        ...label,
        id: 'bar',
        kind: 'progress',
        text: '',
        x: 140,
        y: 920,
        w: 800,
        color: '#00ff00',
        progress: { t: 0, dur: 0.2, ease: 'linear' },
      },
    ],
  };
  const inputProps = prepareSequence(raw, p);
  const serveUrl = await bundle({
    entryPoint: resolve('r2/mg/preflight01/host.tsx'),
    publicDir: null,
    outDir: join(dir, 'bundle'),
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });
  const browserExecutable = process.env.R1_BROWSER ?? '/usr/bin/chromium';
  const browser = await openBrowser('chrome', { browserExecutable });
  try {
    const opts = { serveUrl, browserExecutable, inputProps, puppeteerInstance: browser };
    const composition = await selectComposition({ ...opts, id: 'TimingHost' });
    expect(composition.durationInFrames).toBe(8);
    for (let frame = 0; frame < 8; frame++) {
      const { buffer } = await renderStill({ ...opts, composition, frame, imageFormat: 'png' });
      if (!buffer) throw Error('No PNG');
      writeFileSync(join(dir, frame + '.png'), buffer);
      if (process.env.R3_CONTROLS) {
        mkdirSync(process.env.R3_CONTROLS, { recursive: true });
        writeFileSync(join(process.env.R3_CONTROLS, frame + '.png'), buffer);
      }
      const rgb = run(
        'ffmpeg',
        ['-i', 'pipe:0', '-vf', 'crop=800:400:140:700', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
        buffer,
      );
      let red = 0,
        rightEdge = 0;
      for (let i = 0; i < rgb.length; i += 3) {
        if (rgb[i] === 255 && rgb[i + 1] === 0) red++;
        if (Math.floor(i / 2400) === 280 && rgb[i + 1] === 255 && rgb[i] === 0)
          rightEdge = ((i / 3) % 800) + 1;
      }
      expect(red > 10000).toBe(frame === 1);
      const width = frame > 0 && frame < 7 ? (800 * (frame / 30 - 0.01)) / 0.2 : 0;
      expect(Math.abs(rightEdge - width)).toBeLessThan(2);
    }
  } finally {
    await browser.close({ silent: true });
  }
  const video = join(dir, 'host.mp4');
  run('ffmpeg', [
    '-framerate',
    '30',
    '-i',
    join(dir, '%d.png'),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    video,
  ]);
  const report = checkSequence({ ...job(raw), video }, p);
  expect(report.status).toBe('PASS');
  const frames = report.sheets.flatMap((s) => s.frames);
  expect(frames.find((f) => f.frame === 1)?.labels).toContain('Sequence начало');
  expect(frames.find((f) => f.frame === 2)?.labels).toContain('highlight начало');
  expect(frames.find((f) => f.frame === 4)?.labels).toContain('highlight конец');
  expect(frames.find((f) => f.frame === 6)?.labels).toContain('Sequence последний кадр');
}, 150000);

it('only counts active frames inside a pulse', () => {
  const raw = {
    duration: 1,
    items: [label],
    motion: { events: [{ type: 'flash', t: 0, dur: 0.03, targets: ['x'] }] },
  };
  const codes = (t: number) =>
    inspectOnGrid(raw, Config.parse({}), undefined, placementGrid({ ...placement, t }), 1).issues.map(
      (f) => f.code,
    );
  expect(codes(0)).toContain('UNSAMPLED_ACCENT');
  expect(codes(0.01)).not.toContain('UNSAMPLED_ACCENT');
});
