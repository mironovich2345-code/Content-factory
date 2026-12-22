import { it, expect, vi, afterAll } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MotionLayer } from '../r2/mg/Layer.js';
import { parseLayer } from '../r2/mg/model.js';
import { inspectScene } from '../r2/qc/scene.js';
import { Config } from '../r2/qc/config.js';
import { inspectMedia, run } from '../r2/qc/media.js';
import * as cache from '../r2/qc/text-cache.js';
const tmp = mkdtempSync(join(tmpdir(), 'fix05-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const a = { kind: 'label', id: 'a', x: 100, y: 400, w: 800, h: 200, text: 'A', enter: 0 };
const b = { ...a, id: 'b', x: 400, w: 300, text: 'SECRET', fill: '#00ff00' };
const win = {
  kind: 'browser',
  id: 'win',
  x: 50,
  y: 100,
  w: 980,
  h: 900,
  address: 'test',
  tabs: ['tab'],
  enter: 0,
};
const render = (raw: unknown, time = 1) =>
  renderToStaticMarkup(createElement(MotionLayer, { layer: parseLayer(raw), time }));
it('M1 empty motion preserves the drag at each stage and active motion lifts its wrapper', () => {
  const p = { kind: 'button', id: 'a', x: 100, y: 500, w: 200, h: 200, enter: 0, fill: '#ff0000' };
  const raw = {
    duration: 3,
    items: [p, { ...p, id: 'b', x: 700, fill: '#00ff00' }],
    cursor: {
      x: 200,
      y: 600,
      events: [
        { t: 0, dur: 0.5, target: 'a' },
        { t: 0.5, dur: 2, target: 'b', action: 'drag', from: 'a' },
      ],
    },
  };
  for (const t of [0.4, 2, 2.7]) expect(render({ ...raw, motion: {} }, t)).toBe(render(raw, t));
  const html = render(
    { ...raw, motion: { events: [{ type: 'highlight', targets: ['b'], t: 1, dur: 1 }] } },
    2,
  );
  expect(html.split('data-id="a"')[0]).toContain('z-index:5');
});
it('M2 sorts children stably in either input order', () => {
  const first = (children: unknown[]) =>
    render({ duration: 2, items: [{ ...win, children }] }).match(/data-id="[ab]"/)?.[0];
  for (const children of [
    [
      { ...a, z: 9 },
      { ...b, z: -2 },
    ],
    [
      { ...b, z: -2 },
      { ...a, z: 9 },
    ],
    [b, a],
  ])
    expect(first(children)).toBe('data-id="b"');
  expect(first([a, b])).toBe('data-id="a"');
});
it('M3 evaluates the effective interval on the actual grid', () => {
  const raw = { duration: 2, items: [{ ...a, t: 0.301, end: 0.32 }] };
  expect(inspectScene(raw, Config.parse({})).issues).toContainEqual(
    expect.objectContaining({ severity: 'FAIL', id: 'a' }),
  );
  expect(() => parseLayer(raw, 30, 0.01)).not.toThrow();
  expect(() => parseLayer(raw, 60)).not.toThrow();
  expect(() => parseLayer({ duration: 2, items: [{ ...a, t: 0.3, end: 0.32 }] })).not.toThrow();
  expect(() => parseLayer({ duration: 2, items: [{ ...a, t: 0.3, end: 0.32, enter: 0.01 }] })).toThrow(
    /frame/i,
  );
  expect(() =>
    parseLayer({ duration: 2, items: [{ ...win, t: 0.301, children: [{ ...a, end: 0.32 }] }] }),
  ).toThrow(/frame/i);
});
it('M4 both real compositions use the same half-open window', async () => {
  let count = 0;
  const layer = { duration: 8.3, items: [a] };
  vi.doMock('remotion', () => ({
    getInputProps: () => ({ layer }),
    Composition: 'div',
    registerRoot: (root: () => ReactElement<{ durationInFrames: number }>) => {
      count = root().props.durationInFrames;
    },
  }));
  try {
    for (const [duration, frames] of [
      [8.3, 249],
      [8.30000001, 250],
    ] as const) {
      layer.duration = duration;
      vi.resetModules();
      await import('../r2/mg/index.js');
      expect.soft(count).toBe(frames);
      await import('../r2/stress/inspect.js');
      expect.soft(count).toBe(frames);
    }
  } finally {
    vi.doUnmock('remotion');
    vi.resetModules();
  }
});
function fixture() {
  const root = mkdtempSync(join(tmp, 'cache-'));
  for (const dir of ['r2/mg', 'r2/qc', 'node_modules']) mkdirSync(join(root, dir), { recursive: true });
  const dep = join(root, 'node_modules/input.js');
  writeFileSync(dep, 'original');
  const build = async (_root: string, dir: string) => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'bundle.js'), readFileSync(dep));
    return [dep];
  };
  return { root, dep, build, base: join(root, 'node_modules/.cache/r2-text') };
}
it('M5 never publishes bytes under the fingerprint of a changed input', async () => {
  const { root, dep, build, base } = fixture();
  await expect(
    cache.textBundle(root, async (r, d) => {
      const files = await build(r, d);
      writeFileSync(dep, 'modified');
      return files;
    }),
  ).rejects.toThrow(/changed/i);
  expect(readdirSync(base).filter((f) => f.endsWith('.json'))).toEqual([]);
  const dir = await cache.textBundle(root, build);
  expect(readFileSync(join(dir, 'bundle.js'), 'utf8')).toBe('modified');
});
it('L1 distinguishes moving chroma from a uniform field and a real freeze', () => {
  const cfg = Config.parse({ width: 360, height: 640 });
  const codes = (name: string, filter: string) => {
    const path = join(tmp, name + '.mp4');
    run('ffmpeg', ['-f', 'lavfi', '-i', filter, '-crf', '0', path]);
    return inspectMedia(path, cfg).issues.map((i) => i.code);
  };
  const source = 'nullsrc=s=360x640:r=30:d=3,geq=lum=120:cb=';
  expect(codes('blank', source + '60:cr=128')).toContain('BLANK');
  expect(codes('moving', source + "'if(lt(X,30+N*1.5),60,190)':cr=128")).toEqual([]);
  expect(codes('static', source + "'if(lt(X,80),60,190)':cr=128")).toContain('FREEZE');
}, 30000);
it('L2 bounds idle generations and keeps leased generations readable', async () => {
  const { root, build, dep, base } = fixture();
  const get = () => cache.textBundle(root, build, { budgetBytes: 16 });
  const [one, two] = await Promise.all([get(), get()]);
  writeFileSync(dep, 'modified');
  const latest = await get();
  for (const dir of [one, two, latest]) expect(existsSync(join(dir, 'bundle.js'))).toBe(true);
  cache.releaseBundle?.(one);
  cache.releaseBundle?.(two);
  const again = await get();
  expect(readdirSync(base).filter((f) => f.startsWith('build-'))).toHaveLength(2);
  expect(again).toBe(latest);
  expect(readFileSync(join(latest, 'bundle.js'), 'utf8')).toBe('modified');
});
it('L2 respects a reader in another process and reclaims its generation after exit', async () => {
  const { root, build, dep } = fixture();
  const old = await cache.textBundle(root, build);
  cache.releaseBundle(old);
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const child = spawn(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
 import {textBundle} from './r2/qc/text-cache.ts';
 const path=await textBundle(process.argv[1],async()=>{throw Error('unexpected miss')});
 console.log(path);
 process.stdin.resume();
 `,
    root,
  ]);
  const exit = once(child, 'exit');
  try {
    const [path] = await once(child.stdout, 'data');
    expect(String(path).trim()).toBe(old);
    writeFileSync(dep, 'modified');
    const current = await cache.textBundle(root, build, { budgetBytes: 8 });
    expect(readFileSync(join(old, 'bundle.js'), 'utf8')).toBe('original');
    child.stdin.end();
    await exit;
    cache.releaseBundle(current);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(current)).toBe(true);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
