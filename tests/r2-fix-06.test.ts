import { afterAll, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preflight } from '../r2/mg/preflight.js';
import { layout } from '../r2/mg/model.js';
import { sequenceWindow } from '../r2/mg/timing.js';
import { check } from '../r2/qc/report.js';
import { run } from '../r2/qc/media.js';
import { diagnostics, detailLimit, reportBytes } from '../r2/qc/diagnostics.js';
import { issue, status } from '../r2/qc/config.js';
import { retain } from '../r2/qc/cache-lease.js';
import { textBundle, releaseBundle } from '../r2/qc/text-cache.js';

const dir = mkdtempSync(join(tmpdir(), 'fix06-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function scene(name: string, raw: unknown) {
  const path = join(dir, name + '.json');
  writeFileSync(path, JSON.stringify(raw));
  return path;
}
const a = {
  kind: 'label',
  id: 'a',
  x: 60,
  y: 400,
  w: 320,
  h: 120,
  text: 'START',
  enter: 0,
  color: '#ffffff',
};
const b = { ...a, id: 'b', x: 760, w: 260, text: 'PAY', t: 0.2, end: 0.7, exit: 0, fill: '#ff0000' };
const wipe = {
  duration: 1.5,
  items: [a, b],
  motion: {
    scenes: [
      { items: ['a'] },
      { items: ['b'], transition: { type: 'wipe', direction: 'right', t: 0.2, dur: 1, ease: 'linear' } },
    ],
    events: [{ type: 'pop', targets: ['b'], t: 0.2, dur: 0.3 }],
  },
  effects: [
    { type: 'gradient', colors: ['#001144', '#337788'], period: 2 },
    { type: 'particles', color: '#ffffff', count: 32 },
    { type: 'outline', target: 'b', color: '#ffffff' },
  ],
};
const renderArgs = ['--import', 'tsx', 'r2/mg/render.ts'];
function red(path: string, frame: number) {
  const out = path + '-frame';
  execFileSync(process.execPath, [...renderArgs, path, out, String(frame)], { timeout: 60000 });
  const rgb = run('ffmpeg', ['-i', out + '-' + frame + '.png', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  let n = 0;
  for (let i = 0; i < rgb.length; i += 3) if (rgb[i]! > 180 && rgb[i + 1]! < 80 && rgb[i + 2]! < 80) n++;
  return n;
}
it('H1 matches actual wipe frames with pop, particles and outline', () => {
  const hidden = scene('hidden', wipe);
  expect(check({ scene: hidden, out: dir }).issues).toContainEqual(
    expect.objectContaining({ id: 'b', severity: 'FAIL' }),
  );
  const visible = scene('visible', { ...wipe, items: [a, { ...b, x: 70 }] });
  expect(check({ scene: visible, out: dir }).status).toBe('PASS');
  expect(red(visible, 15)).toBeGreaterThan(10000);
  // Extend only the lifetime so preflight permits rendering the identical masked frame.
  const late = scene('late', { ...wipe, items: [a, { ...b, end: 1.4 }] });
  expect(red(late, 15)).toBe(0);
  expect(red(late, 36)).toBeGreaterThan(10000);
}, 180000);
it('H1 uses the open edge, actual frame grid, screen and outgoing mask', () => {
  for (const [direction, x, y] of [
    ['left', 20, 400],
    ['up', 60, 100],
    ['down', 60, 1500],
  ] as const) {
    const cut = { type: 'wipe', direction, t: 0.2, dur: 1, ease: 'linear' };
    const motion = { scenes: [{ items: ['a'] }, { items: ['b'], transition: cut }] };
    expect(() => preflight({ ...wipe, items: [a, { ...b, x, y }], motion })).toThrow(/visible frame: b/);
    expect(() =>
      preflight({
        ...wipe,
        items: [
          { ...a, x: 1080 - x - 320, y: 1920 - y - 120, t: 1, end: 1.2 },
          { ...b, end: 1.5 },
        ],
        motion,
      }),
    ).toThrow(/visible frame: a/);
  }
  expect(() => preflight({ duration: 1, items: [{ ...a, x: 1080 }] })).toThrow(/visible/);
  const raw = { duration: 1, items: [{ ...a, end: 0.01, exit: 0 }] };
  expect(check({ scene: scene('phase', raw), out: dir }).status).toBe('PASS');
  const grid = sequenceWindow(0.01, 1, 30);
  expect(grid.phase).toBeCloseTo(1 / 30 - 0.01);
  expect(() => preflight(raw, 30, grid.phase)).toThrow(/visible/);
}, 90000);
it('H2 rejects alternate streams in either order and keeps the main stream with attached artwork', () => {
  const config = { width: 360, height: 640, duration: 2 };
  const source = ['-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=2'];
  for (const i of [0, 1]) {
    const video = join(dir, 'dual' + i + '.mp4');
    run('ffmpeg', [
      ...source,
      '-f',
      'lavfi',
      '-i',
      'color=black:s=360x640:r=30:d=2',
      '-map',
      i + ':v',
      '-map',
      1 - i + ':v',
      '-disposition:v:0',
      i ? 'default' : '0',
      '-disposition:v:1',
      i ? '0' : 'default',
      video,
    ]);
    const r = check({ video, config, out: dir });
    expect(r.status).toBe('FAIL');
    expect(r.issues[0]?.code).toBe('VIDEO_MULTIPLE');
    expect(r.sheets).toHaveLength(0);
  }
  const video = join(dir, 'art.mp4'),
    art = join(dir, 'cover.jpg');
  run('ffmpeg', ['-f', 'lavfi', '-i', 'color=black:s=100x100', '-frames:v', '1', art]);
  run('ffmpeg', [
    ...source,
    '-i',
    art,
    '-map',
    '0:v',
    '-map',
    '1:v',
    '-c:v:0',
    'libx264',
    '-c:v:1',
    'copy',
    '-disposition:v:1',
    'attached_pic',
    video,
  ]);
  expect(run('ffprobe', ['-show_streams', video]).toString()).toContain('attached_pic=1');
  const r = check({ video, config, out: dir });
  expect(r.status).toBe('PASS');
  expect(r.metrics?.frames).toBe(60);
  expect(r.sheets[0]?.frames[0]?.frame).toBe(0);
  const pixels = run('ffmpeg', ['-i', join(dir, 'contact-1.png'), '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  expect(pixels.some((v) => v > 180)).toBe(true);
}, 30000);

function drag(reverse: boolean, distance: number, focus: number) {
  const p = { kind: 'button', id: 'a', x: 100, y: 100, w: 200, h: 100, enter: 0, fill: '#ff0000' };
  const win = {
    kind: 'browser',
    id: 'win',
    x: 50,
    y: 100,
    w: 980,
    h: 800,
    address: 'test',
    tabs: ['tab'],
    enter: 0,
    children: [p, { ...p, id: 'b', x: 550, y: 100 + distance, fill: '#00ff00' }],
    scroll: [
      ...(reverse ? [{ t: 0, dur: 0.1, to: distance }] : []),
      { t: 0.4, dur: 0.2, to: reverse ? 0 : distance },
    ],
  };
  const from = reverse ? 'b' : 'a';
  return {
    duration: 1.4,
    items: [win, { ...a, id: 'title', y: 1200 }],
    cursor: {
      x: 250,
      y: 418,
      events: [
        { t: 0, dur: 0.3, target: from },
        { t: 0.3, dur: 1, action: 'drag', from, target: reverse ? 'a' : 'b' },
      ],
    },
    motion: { events: [{ type: 'focus', targets: ['title'], t: 0.4, dur: 0.5, strength: focus }] },
  };
}
it.each([false, true])('H3 checks scrolling drag on every frame (reverse %s)', (reverse) => {
  const bad = drag(reverse, 800, 0.5);
  expect(() => preflight(bad)).toThrow(/Invisible drag/);
  expect(() => preflight({ ...bad, motion: undefined })).toThrow(/Invisible drag/);
  expect(() => preflight(drag(reverse, 100, 1))).toThrow(/Invisible drag/);
  const good = preflight(drag(reverse, 100, 0.5));
  for (let frame = 9; frame < 39; frame++) {
    const { p, rects, drag: id } = layout(good, frame / 30);
    const source = rects.get(id)!;
    expect(p.x).toBeCloseTo(source.x + source.w / 2);
    expect(p.y).toBeCloseTo(source.y + source.h / 2);
    expect(p.y).toBeGreaterThan(268);
    expect(p.y).toBeLessThan(900);
  }
});
it('H4 bounds both output formats, escapes raw Markdown and retains a late failure', () => {
  const input = scene('invalid', {
    duration: 1,
    items: [{ id: 'a'.repeat(4096), kind: 'browser', children: Array(100).fill({}) }],
  });
  expect(statSync(input).size).toBe(4460);
  const hostile = '![x](url)\n<script>|';
  const r = check({
    scene: input,
    out: dir,
    config: { decorations: [hostile], allow: [{ type: 'black', start: 0, end: 1, reason: hostile }] },
  });
  expect(r.status).toBe('FAIL');
  expect(r.issues).toHaveLength(detailLimit);
  expect(r.hiddenIssues).toBe(607 - detailLimit);
  for (const ext of ['json', 'md']) {
    const path = join(dir, 'report.' + ext);
    expect(statSync(path).size).toBeLessThan(reportBytes);
    expect(readFileSync(path, 'utf8')).not.toContain('a'.repeat(4096));
  }
  const md = readFileSync(join(dir, 'report.md'), 'utf8');
  expect(md).not.toMatch(/<script>|!\[x\]/);
  expect(md).toContain('575');
  const sink = diagnostics();
  for (let i = 0; i < 100; i++) sink.push(issue('WARN', 'x', 'y', 0, 0, 'WARNING'));
  sink.push(issue('FAILURE', 'x', 'y'));
  expect(status(sink.issues)).toBe('FAIL');
  expect(sink.hidden).toBe(101 - detailLimit);
});

it('M1 checks the caret at completion and intermediate prefixes only when reachable', () => {
  const typed = { ...a, font: 'DejaVu Sans Mono', w: 245, text: '0123456789', typing: { t: 0, dur: 0.5 } };
  const test = (name: string, item: unknown) =>
    check({ scene: scene(name, { duration: 1.5, items: [item] }), out: dir });
  const r = test('caret', typed);
  expect(r.issues).toContainEqual(
    expect.objectContaining({ code: 'TEXT_CLIPPED', description: expect.stringContaining('frame 15') }),
  );
  expect(test('early', { ...typed, progress: { t: 0, dur: 0.4 } }).status).toBe('PASS');
  expect(test('wide', { ...typed, w: 270 }).status).toBe('PASS');
  // A narrow final glyph: even the preceding prefix with a caret can be wider.
  const prefix = test('prefix', {
    ...typed,
    font: 'DejaVu Sans',
    text: 'iiiiiiiiii',
    w: 128,
    typing: { t: 0, dur: 1, ease: 'linear' },
    progress: { t: 0, dur: 1 },
  });
  expect(prefix.issues.some((i) => i.code === 'TEXT_CLIPPED' && i.description.includes('typing frame'))).toBe(
    true,
  );
}, 150000);
it('M2 runs the unmodified CLI on one and two available CPUs', () => {
  const list = readFileSync('/proc/self/status', 'utf8').match(/Cpus_allowed_list:\s*([0-9,-]+)/)![1]!;
  const cores = list.split(',').flatMap((part) => {
    const [lo, hi] = part.split('-').map(Number);
    return Array.from({ length: (hi ?? lo!) - lo! + 1 }, (_, i) => lo! + i);
  });
  const input = scene('short', { duration: 0.2, items: [a], effects: wipe.effects.slice(0, 2) });
  for (let n = 1; n <= Math.min(2, cores.length); n++) {
    const video = join(dir, 'cpu' + n + '.mp4');
    execFileSync(
      'taskset',
      ['-c', cores.slice(0, n).join(','), process.execPath, ...renderArgs, input, video],
      { timeout: 90000 },
    );
    expect(check({ video, out: dir, config: { duration: 0.2 } }).status).toBe('PASS');
  }
}, 200000);

function cacheFixture() {
  const root = mkdtempSync(join(dir, 'cache-'));
  for (const s of ['node_modules', 'r2/mg', 'r2/qc']) mkdirSync(join(root, s), { recursive: true });
  const dep = join(root, 'node_modules/in.js');
  writeFileSync(dep, 'input');
  const get = (budgetBytes = 3) =>
    textBundle(
      root,
      async (_, d) => {
        mkdirSync(d);
        writeFileSync(join(d, 'bundle'), 'abc');
        return [dep];
      },
      { budgetBytes },
    );
  return { root, get, base: join(root, 'node_modules/.cache/r2-text') };
}
it('M3 rebuilds missing dist, releases failed leases and recovers without descriptor growth', async () => {
  const { root, get, base } = cacheFixture();
  const first = await get();
  releaseBundle(first);
  renameSync(first, join(root, 'moved'));
  const fds = () => readdirSync('/proc/self/fd').length;
  const before = fds();
  for (let i = 0; i < 3; i++) {
    const d = await get();
    expect(readFileSync(join(d, 'bundle'), 'utf8')).toBe('abc');
    releaseBundle(d);
  }
  expect(existsSync(join(first, '..', 'size'))).toBe(false);
  // Malformed size metadata must not poison a valid generation.
  const broken = join(base, 'build-abcdef');
  mkdirSync(join(broken, 'size'), { recursive: true });
  mkdirSync(join(broken, 'dist'));
  releaseBundle(await get());
  expect(existsSync(broken)).toBe(false);
  // Trigger a cleanup error after obtaining the shared lock.
  for (let i = 0; i < 3; i++)
    expect(() => retain(join(root, 'moved'), join(root, 'missing'), 0)).toThrow(/ENOENT/);
  expect(fds()).toBe(before);
  releaseBundle(await get(0));
  expect(readdirSync(base)).toEqual([]);
});
it('M4 reclaims killed builders while preserving a live builder and unmarked legacy directories', async () => {
  const { root, get, base } = cacheFixture();
  const args = [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
 import {textBundle,releaseBundle} from './r2/qc/text-cache.ts';
 import {mkdirSync,writeFileSync} from 'node:fs';
 import {once} from 'node:events';
 const dir=await textBundle(process.argv[1],async(root,d)=>{
  mkdirSync(d);
  writeFileSync(d+'/bundle',Buffer.alloc(65536));
  console.log(d);
  if(process.argv[2]==='kill')process.kill(process.pid,'SIGKILL');
  process.stdin.resume();
  await once(process.stdin,'end');
  return [root+'/node_modules/in.js'];
 });
 releaseBundle(dir);
 `,
    root,
  ];
  const live = spawn(process.execPath, [...args, 'wait']);
  const exited = once(live, 'exit');
  try {
    const [chunk] = await once(live.stdout, 'data');
    const active = String(chunk).trim();
    const dead = spawnSync(process.execPath, [...args, 'kill'], { encoding: 'utf8', timeout: 10000 });
    expect(dead.signal).toBe('SIGKILL');
    const abandoned = dead.stdout.trim();
    expect(existsSync(abandoned)).toBe(true);
    const legacy = join(base, 'build-legacy');
    mkdirSync(legacy);
    releaseBundle(await get(0));
    expect(existsSync(abandoned)).toBe(false);
    expect(existsSync(legacy)).toBe(true);
    expect(existsSync(join(active, 'bundle'))).toBe(true);
    live.stdin.end();
    expect((await exited)[0]).toBe(0);
    releaseBundle(await get(0));
    expect(readdirSync(base)).toEqual(['build-legacy']);
  } finally {
    if (live.exitCode === null) live.kill();
  }
}, 30000);
it('H3 catches a single lost sample between the 10 Hz QC probes', () => {
  const raw = drag(false, 100, 0.35);
  const win = raw.items[0]!;
  if (!('scroll' in win)) throw Error('missing browser');
  win.scroll = [
    { t: 0.51, dur: 0.01, to: 900 },
    { t: 0.54, dur: 0.01, to: 0 },
  ];
  expect(() => preflight(raw, 30)).toThrow(/Invisible drag/);
  expect(() => preflight(raw, 10)).not.toThrow();
});
it('H4 caps configuration echoes and preserves diagnostic counts with hostile text', () => {
  const input = scene('huge', { duration: 1, items: [{ kind: 'bad' }] });
  const config = {
    codec: 'x'.repeat(300000),
    decorations: Array(100).fill('<'.repeat(2048)),
    allow: Array(100).fill({ type: 'black', start: 0, end: 1, reason: '['.repeat(2048) }),
  };
  const r = check({ scene: input, out: dir, config });
  expect(r.status).toBe('FAIL');
  expect(r.truncated).toBe(true);
  expect(r.hiddenIssues).toBe(0);
  expect(r.config.codec.length).toBeLessThanOrEqual(256);
  for (const ext of ['json', 'md'])
    expect(statSync(join(dir, 'report.' + ext)).size).toBeLessThanOrEqual(reportBytes);
  expect(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')).status).toBe('FAIL');
});
