import { afterAll, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { check } from '../r2/qc/report.js';
import { inspectMedia, run } from '../r2/qc/media.js';
import { Config } from '../r2/qc/config.js';
import { layout, parseLayer, scrollAt } from '../r2/mg/model.js';
const dir = mkdtempSync(join(tmpdir(), 'fix04-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const a = { kind: 'label', id: 'a', x: 100, y: 400, w: 800, h: 200, text: 'A', enter: 0 };
const b = { ...a, id: 'b', x: 400, w: 300, text: 'SECRET', fill: '#00ff00' };
const glass = { type: 'glass', target: 'a', color: '#ff0000', opacity: 1 };
const outline = { type: 'outline', target: 'a', color: '#ffffff', span: 1, width: 8 };
const scene = join(dir, 'scene.json');
it('H1 compares frame 30 pixels with measured overlap for panels and outlines', () => {
  const results = [];
  for (const [upper, effects] of [
    [a, []],
    [{ ...a, fill: '#ff0000' }, []],
    [a, [glass]],
    [a, [glass, outline]],
    [a, [outline]],
  ] as const) {
    writeFileSync(scene, JSON.stringify({ duration: 2, items: [b, upper], effects }));
    const out = join(dir, 'frame');
    execFileSync(process.execPath, ['--import', 'tsx', 'r2/mg/render.ts', scene, out, '30'], {
      timeout: 60000,
    });
    const pixels = run('ffmpeg', ['-i', out + '-30.png', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    const pixel = (y: number) => pixels.readUIntBE(3 * (1080 * y + 500), 3);
    const report = check({ scene, out: dir });
    expect(report.textMeasured).toBe(true);
    results.push([pixel(500), pixel(403), report.issues.map((i) => i.code)]);
  }
  expect(results[0]![1]).toBe(0x00ff00);
  expect(results[1]![0]).toBe(0xff0000);
  expect(Number(results[2]![0]) >> 16).toBe(255);
  expect(results[3]![1]).toBe(0xffffff);
  expect(results[4]![0]).toBe(results[0]![0]);
  expect(results[4]![1]).toBe(0xffffff);
  expect(results.map((r) => r[2])).toEqual([[], ['OVERLAP'], ['OVERLAP'], ['OVERLAP'], ['OVERLAP']]);
}, 180000);
it('H2 checks the display matrix and pixel aspect before scaling', () => {
  const base = join(dir, 'normal.mp4');
  run('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=2', base]);
  const config = Config.parse({ width: 360, height: 640, duration: 2 });
  for (const angle of [0, 90, 270]) {
    const path = join(dir, angle + '.mp4');
    run('ffmpeg', ['-display_rotation', String(angle), '-i', base, '-c', 'copy', path]);
    const png = run('ffmpeg', ['-i', path, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(angle ? [640, 360] : [360, 640]);
    expect
      .soft(inspectMedia(path, config).issues.map((i) => [i.code, i.severity]))
      .toEqual(angle ? [['RESOLUTION', 'FAIL']] : []);
  }
  const sar = join(dir, 'sar.mp4');
  run('ffmpeg', ['-i', base, '-vf', 'setsar=2/1', sar]);
  expect(inspectMedia(sar, config).issues).toContainEqual(
    expect.objectContaining({ code: 'RESOLUTION', severity: 'FAIL' }),
  );
}, 30000);
function win(count: number, index = 0) {
  return {
    id: 'win' + index,
    kind: 'browser',
    x: 50,
    y: 100,
    w: 980,
    h: 900,
    address: 'test',
    tabs: ['tab'],
    enter: 0,
    children: [],
    scroll: Array.from({ length: count }, (_, i) => ({
      t: i / count,
      dur: 1 / count,
      to: i % 2,
      ease: 'linear',
    })),
  };
}
it('H3 rejects excessive per-window scroll including the audit load', () => {
  for (const n of [101, 100000]) expect.soft(() => parseLayer({ duration: 2, items: [win(n)] })).toThrow();
});
it('H3 accepts 1000 events but rejects 1001 across windows', () => {
  const items = Array.from({ length: 10 }, (_, i) => win(100, i));
  expect(parseLayer({ duration: 2, items }).items).toHaveLength(10);
  expect(() => parseLayer({ duration: 2, items: [...items, win(1, 10)] })).toThrow();
});
it('H3 shares one indexed lookup across 100 children', () => {
  const layer = parseLayer({
    duration: 2,
    items: [{ ...win(100), children: Array.from({ length: 100 }, (_, i) => ({ ...a, id: 'c' + i })) }],
  });
  const n = layer.items[0]!;
  if (n.kind !== 'browser') throw Error();
  expect(scrollAt(n, 0.01)).toBe(0);
  expect(scrollAt(n, 0.015)).toBeCloseTo(0.5);
  expect(scrollAt(n, 1)).toBe(1);
  let reads = 0;
  n.scroll = new Proxy(n.scroll, {
    get(target, k) {
      if (/^\d+$/.test(String(k))) reads++;
      return Reflect.get(target, k);
    },
  });
  expect(layout(layer, 0.995).rects.get('c99')!.y).toBeCloseTo(667.5);
  expect(reads).toBeLessThanOrEqual(10);
});
it('H3 rejects an extra byte before JSON.parse', () => {
  const limit = 16 * 1024 * 1024;
  const json = JSON.stringify({ duration: 2, items: [a] });
  writeFileSync(scene, json.padEnd(limit));
  expect(check({ scene, out: dir }).status).toBe('PASS');
  writeFileSync(scene, json.padEnd(limit) + '!');
  expect(check({ scene, out: dir }).issues[0]?.description).toContain('JSON byte limit');
}, 60000);
