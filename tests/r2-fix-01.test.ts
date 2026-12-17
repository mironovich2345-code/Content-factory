import { preflight } from '../r2/mg/preflight.js';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { parseLayer } from '../r2/mg/model.js';
import { inspectScene } from '../r2/qc/scene.js';
import { Config } from '../r2/qc/config.js';

const a = { kind: 'button', id: 'a', x: 100, y: 100, w: 200, h: 100, enter: 0 };
const b = { ...a, id: 'b', x: 600 };
const click = { target: 'a', t: 0, dur: 1, action: 'click' };
const cursor = { x: 0, y: 0, events: [click] };
const layer = { duration: 3, items: [a, b], cursor };
const codes = (scene: unknown, fps = 30) =>
  inspectScene(scene, Config.parse({ fps })).issues.map((i) => i.code);
const zoom = { enter: 2, entrance: 'zoom', easing: 'linear' };
it.each([
  { ...a, ...zoom },
  { ...b, ...zoom, kind: 'browser', x: 0, w: 600, h: 500, address: 'x', tabs: ['x'], children: [a] },
])('Z rejects contact during local or ancestor zoom %#', (item) => {
  const scene = { ...layer, items: [item], cursor: { ...cursor, events: [{ ...click, u: 0 }] } };
  expect(() => parseLayer(scene)).toThrow(/zoom/i);
  expect(codes(scene)).toContain('SCENE_INVALID');
});
it.each([
  { ...cursor, events: [{ ...click, dur: 3 }] },
  { ...cursor, end: 0.5 },
  { ...cursor, end: 1 },
  { ...cursor, events: [{ ...click, dur: 2.99 }] },
  {
    ...cursor,
    events: [
      { ...click, dur: 0.99 },
      { ...click, t: 1 },
    ],
  },
])('C/D requires a visible click frame %#', (c) => {
  const scene = { ...layer, cursor: c };
  expect(() => parseLayer(scene)).toThrow();
  expect(codes(scene)).toContain('SCENE_INVALID');
});
it('C uses the host fps', () => {
  const scene = { ...layer, cursor: { ...cursor, events: [{ ...click, dur: 2.96 }] } };
  expect(codes(scene, 24)).toContain('SCENE_INVALID');
  expect(codes(scene, 30)).toEqual([]);
});
const raster = (src: string) => ({
  duration: 3,
  items: [{ ...a, kind: 'graphic', visual: { type: 'image', alt: 'x', src } }],
});
const encode = (codec: string, size = '16x16') =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=' + size,
    '-frames:v',
    '1',
    '-c:v',
    codec,
    '-f',
    'image2pipe',
    'pipe:1',
  ]).toString('base64');
it.each(['A', encode('bmp')])('I/BMP rejects malformed or mislabeled raster %#', (data) => {
  const scene = raster('data:image/png;base64,' + data);
  expect(() => parseLayer(scene)).toThrow();
  expect(codes(scene)).toContain('ASSET');
});
it.each([
  ['png', 'png'],
  ['jpeg', 'mjpeg'],
  ['webp', 'libwebp'],
] as const)('accepts real %s', (mime, codec) => {
  expect(codes(raster('data:image/' + mime + ';base64,' + encode(codec)))).toEqual([]);
});
const drag = { t: 1, dur: 1, action: 'drag', from: 'a', target: 'b' };
it('G sees the dropped card overlapping the destination', () => {
  expect(codes({ ...layer, cursor: { ...cursor, events: [click, drag] } })).toContain('OVERLAP');
});
it('A sees the dragged edge outside safe', () => {
  expect(
    codes({
      ...layer,
      items: [a, { ...b, x: 780 }],
      motion: {},
      safe: { x: 100, top: 100, bottom: 100 },
      cursor: { ...cursor, events: [click, { ...drag, u: 1 }] },
    }),
  ).toContain('SAFE_MOTION');
});
it('G follows a drag within the same browser', () => {
  const win = {
    ...a,
    id: 'win',
    kind: 'browser',
    w: 900,
    h: 500,
    address: 'x',
    tabs: ['x'],
    children: [a, b],
  };
  expect(codes({ ...layer, items: [win], cursor: { ...cursor, events: [click, drag] } })).toContain(
    'OVERLAP',
  );
});
it('Z rejects departure zoom, but accepts a settled target', () => {
  expect(() => parseLayer({ ...layer, items: [{ ...a, end: 1.5, exit: 1, departure: 'zoom' }] })).toThrow(
    /zoom/i,
  );
  expect(codes({ ...layer, items: [{ ...a, ...zoom, enter: 0.5 }] })).toEqual([]);
});
it('D rejects a contact sampled after the target disappears', () => {
  expect(
    codes({
      ...layer,
      items: [{ ...a, end: 0.995, exit: 0 }],
      cursor: { ...cursor, events: [{ ...click, dur: 0.99 }] },
    }),
  ).toContain('SCENE_INVALID');
});
it('rejects a signature without decodable pixels before bundling', () => {
  const scene = raster('data:image/png;base64,iVBORw0KGgo=');
  expect(() => preflight(scene)).toThrow(/raster/);
  expect(codes(scene)).toContain('ASSET');
});
it('rejects a compressed image above the pixel limit', () => {
  const data = encode('png', '3000x3000');
  expect(() => preflight(raster('data:image/png;base64,' + data))).toThrow(/raster/);
});
it('accounts for pixels across images in a layer', () => {
  const item = raster('data:image/png;base64,' + encode('png', '2000x2000')).items[0]!;
  const items = Array.from({ length: 5 }, (_, i) => ({ ...item, id: 'item' + i }));
  expect(() => preflight({ duration: 3, items })).toThrow(/raster: item4/);
}, 20000);
