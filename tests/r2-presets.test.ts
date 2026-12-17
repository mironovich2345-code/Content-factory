import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MotionLayer } from '../r2/mg/Layer.js';
import { parseLayer, pose, type Layer } from '../r2/mg/model.js';
import { accents, sceneStyle, transitionStyle } from '../r2/mg/presets.js';

const load = (name: string) => parseLayer(JSON.parse(readFileSync('r2/examples/' + name + '.json', 'utf8')));
const frame = (layer: Layer, time: number) => renderToStaticMarkup(createElement(MotionLayer, { layer, time }));
const base = {
  duration: 6,
  transparent: true,
  theme: 'technology',
  items: ['a', 'b', 'c'].map((id, i) => ({
    id,
    x: 100,
    y: 100 + 300 * i,
    w: 800,
    h: 200,
    kind: 'button',
    text: id,
    z: 3 - i,
  })),
};
const ev = { type: 'scale', targets: ['a'], t: 1, dur: 1 };
const cut = { type: 'wipe', t: 2, dur: 1 };
const build = (events: unknown[], scenes: unknown[] = []) => parseLayer({ ...base, motion: { events, scenes } });
it.each(['fade', 'zoom', 'wipe', 'mask', 'slide'] as const)(
  '%s has exact boundaries and leaves persistent items alone',
  (type) => {
    const layer = build([], [{ items: ['a'] }, { items: ['b'], transition: { ...cut, type } }]);
    expect(sceneStyle(layer, 'a', 2)).toEqual({});
    expect(sceneStyle(layer, 'b', 2)).toEqual({ opacity: 0 });
    expect(sceneStyle(layer, 'b', 3)).toEqual({});
    expect(sceneStyle(layer, 'a', 3)).toEqual({ opacity: 0 });
    expect(sceneStyle(layer, 'c', 2.5)).toEqual({});
    expect(sceneStyle(layer, 'b', 2.42)).not.toEqual(sceneStyle(layer, 'b', 2.75));
    expect(layer.background).toBeUndefined();
    const html = frame(layer, 2.25);
    expect(html).toContain('data-id="a"');
    expect(html).toContain('data-id="c"');
    expect(html.indexOf('data-id="c"')).toBeLessThan(html.indexOf('data-id="a"'));
  },
);
it.each(['left', 'up', 'right', 'down'] as const)('reverses wipe insets for %s', (direction) => {
  const data = { ...cut, type: 'wipe' as const, direction, ease: 'linear' as const };
  const a = String(transitionStyle(data, 2.25, true).clipPath)
    .slice(6, -1)
    .split(' ');
  const b = String(transitionStyle(data, 2.25, false).clipPath)
    .slice(6, -1)
    .split(' ');
  expect(a).toContain('75%');
  expect(b[(a.indexOf('75%') + 2) % 4]).toBe('25%');
});
it('staggers by target order and eases motion independently of frame order', () => {
  const l = build([{ ...ev, type: 'stagger', targets: ['b', 'a'], gap: 0.4, direction: 'up', ease: 'linear' }]);
  expect(accents(l, l.items[1]!, 1.2).opacity).toBeCloseTo(0.2);
  expect(accents(l, l.items[0]!, 1.2).opacity).toBe(0);
  expect(accents(l, l.items[1]!, 1.5).dy).toBeCloseTo(22);
});
it.each(['pop', 'scale', 'reveal'])('%s starts hidden and finishes at native scale', (type) => {
  const l = build([{ ...ev, type }]);
  const item = l.items[0]!;
  expect(accents(l, item, 0.9).opacity).toBe(0);
  expect(accents(l, item, 2)).toMatchObject({ opacity: 1, scale: 1 });
  const mid = accents(l, item, 1.5);
  if (type === 'pop') expect(mid.scale).toBeGreaterThan(1);
  if (type === 'scale') expect(mid.scale).toBeLessThan(1);
  if (type === 'reveal') expect(mid.clipPath).toContain('50%');
});
it.each(['enlarge', 'flash', 'highlight', 'focus'])('%s is reversible and synchronized', (type) => {
  const l = build([{ ...ev, type, targets: ['a', 'b'] }]);
  const effects = (t: number) => l.items.map((item) => accents(l, item, t));
  expect(effects(2)).toEqual(effects(1));
  expect(effects(1.5)).not.toEqual(effects(1));
  expect(effects(1.5)[0]).toEqual(effects(1.5)[1]);
  if (type === 'focus') expect(effects(1.5)[2]!.opacity).toBeLessThan(1);
});
it.each(['podcast', 'energy', 'workshop'])(
  '%s: stable arbitrary frames and safe, non-overlapping scene layouts',
  (name) => {
    const l = load(name);
    const times = [0.5, 3.78, 6.55, 8.1, 11.5];
    expect(times.map((t) => frame(l, t))).toEqual(
      [...times]
        .reverse()
        .map((t) => frame(l, t))
        .reverse(),
    );
    const safe = l.safe!;
    for (let f = 0; f < 360; f++) {
      const t = f / 30;
      for (const scene of l.motion!.scenes) {
        const boxes = [];
        for (const n of l.items) {
          if (!scene.items.includes(n.id) && l.motion!.scenes.some((s) => s.items.includes(n.id))) continue;
          const a = accents(l, n, t),
            p = pose(n, t);
          if (!a.opacity || !p.opacity || sceneStyle(l, n.id, t).opacity === 0) continue;
          const w = n.w * a.scale * p.scale,
            h = n.h * a.scale * p.scale;
          const x = n.x + a.dx + (n.w - w) / 2,
            y = n.y + p.dy + a.dy + (n.h - h) / 2;
          if (
            x < safe.x - 0.01 ||
            y < safe.top - 0.01 ||
            x + w > 1080 - safe.x + 0.01 ||
            y + h > 1920 - safe.bottom + 0.01
          )
            throw Error(n.id + ' outside ' + f);
          for (const r of boxes)
            if (x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + h > r.y)
              throw Error(n.id + ' intersects ' + r.id + ' at ' + f);
          boxes.push({ x, y, w, h, id: n.id });
        }
      }
    }
  },
);
it.each([
  { events: [{ ...ev, type: 'run' }] },
  { events: [{ ...ev, dur: 0 }] },
  { events: [{ ...ev, targets: ['a', 'a'] }] },
  { events: [{ ...ev, targets: ['nope'] }] },
  { events: [ev, ev] },
  { events: [{ ...ev, type: 'stagger', targets: ['a', 'b'], gap: 5 }] },
  { events: [{ ...ev, type: 'highlight', color: 'url(x)' }] },
  { scenes: [{ items: ['a'], transition: cut }] },
  { scenes: [{ items: ['a'] }, { items: ['a'], transition: cut }] },
  { scenes: [{ items: ['a'] }, { items: ['b'], transition: cut }, { items: ['c'], transition: cut }] },
  { scenes: [{ items: ['a'] }, { items: ['b'] }] },
  { events: [{ ...ev, ease: 'script' }] },
])('rejects invalid preset %#', (motion) => expect(() => parseLayer({ ...base, motion })).toThrow());
it('rejects cursor contact with a hidden scene', () =>
  expect(() =>
    parseLayer({
      ...base,
      motion: { scenes: [{ items: ['a'] }, { items: ['b'], transition: cut }] },
      cursor: { x: 0, y: 0, events: [{ target: 'b', t: 0, dur: 1 }] },
    }),
  ).toThrow(/Cursor contact/));
it('keeps outgoing and incoming zoom titles separate at every frame', () => {
  const layer = load('energy');
  for (let f = 225; f < 260; f++) {
    const a = sceneStyle(layer, 'hours', f / 30).opacity ?? 1;
    const b = sceneStyle(layer, 'diff', f / 30).opacity ?? 1;
    expect(Number(a) * Number(b)).toBe(0);
  }
});
