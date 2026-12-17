import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MotionLayer } from '../r2/mg/Layer.js';
import { LayerSchema, parseLayer, layout, typed, fraction } from '../r2/mg/model.js';

const read = (path: string) => JSON.parse(readFileSync('r2/' + path, 'utf8'));
const demo = parseLayer(read('examples/signal.json'));
const drag = parseLayer(read('examples/drag.json'));
const frame = (time: number, layer = demo) => renderToStaticMarkup(createElement(MotionLayer, { time, layer }));
it('exports the current JSON schema', () =>
  expect(read('layer.schema.json')).toEqual(z.toJSONSchema(LayerSchema, { io: 'input' })));
it('hits each click including the scrolled play button', () => {
  for (const [t, x, y] of [
    [1.55, 104 + 598 * 0.84, 867],
    [4.09, 729 + 247 * 0.7, 806 + 122 * 0.67],
    [6.82, 104 + 872 * 0.938, 934],
  ] as const) {
    const a = layout(demo, t);
    expect(a.p.x).toBeCloseTo(x);
    expect(a.p.y).toBeCloseTo(y);
    expect(a.click).toBeCloseTo(0);
  }
});
it('holds the dragged card on the cursor and drops it', () => {
  for (const t of [1.7, 2.35, 3.4]) {
    const a = layout(drag, t),
      r = a.rects.get('track')!;
    expect(a.p.y).toBeCloseTo(r.y + r.h / 2);
    expect(a.p.x).toBeCloseTo(r.x + r.w / 2);
  }
  expect(layout(drag, 3.4).p).toEqual({ x: 540, y: 1240 });
  expect(frame(4, drag)).toContain('Нет доступа');
});
it('renders deterministically out of order', () => {
  const mid = frame(5.87);
  frame(12);
  frame(0);
  expect(frame(5.87)).toBe(mid);
  expect(frame(3.6)).toContain('Северное сияние');
  expect(frame(8)).not.toContain('Сборка аудио');
  expect(frame(12)).toContain('Файл сохранён');
});
it('types Unicode and clamps time', () => {
  const e = { t: 1, dur: 2, ease: 'linear' } as const;
  expect(typed('Я🎧ЖУ', 2, e)).toBe('Я🎧');
  expect(fraction(0, e)).toBe(0);
  expect(fraction(4, e)).toBe(1);
});
it('rejects hidden clicks, duplicate ids, invalid timings and unknown code fields', () => {
  const web = demo.items.find((n) => n.kind === 'browser')!;
  for (const layer of [
    { ...demo, items: [web, web] },
    { ...demo, items: [{ ...web, onClick: 'alert(1)' }] },
    { ...demo, items: [{ ...web, kind: 'script' }] },
    {
      ...demo,
      items: demo.items.map((n) => (n.kind === 'browser' ? { ...n, scroll: [{ t: 1, dur: 0.1, to: 1600 }] } : n)),
    },
    { ...demo, cursor: { ...demo.cursor, events: [{ t: 1, dur: 1, target: 'missing' }] } },
    { ...demo, cursor: { ...demo.cursor, events: [{ t: 1, dur: -1, target: 'web' }] } },
    { ...demo, background: 'url(https://example.org)' },
  ])
    expect(() => parseLayer(layer)).toThrow();
});
it('prints untrusted text literally', () => {
  const layer = parseLayer({
    duration: 3,
    items: [{ kind: 'label', id: 'test', x: 0, y: 0, w: 300, h: 70, text: '<script>bad()</script>' }],
  });
  expect(frame(1, layer)).toContain('&lt;script&gt;');
});

it('switches tabs and addresses at a declared time without opening a URL', () => {
  const web = demo.items.find((n) => n.kind === 'browser')!;
  const layer = parseLayer({
    duration: demo.duration,
    items: [{ ...web, navigation: [{ t: 2, active: 1, address: 'signal.local/saved' }] }],
  });
  expect(frame(1, layer)).toContain('signal.local / звуки');
  expect(frame(2, layer)).toContain('signal.local/saved');
  expect(frame(2, layer)).not.toContain('href=');
});

it('tracks moving targets during scroll and rejects an invalid drag', () => {
  const before = layout(demo, 5.5);
  const middle = layout(demo, 5.85);
  expect(before.hover).toBe('night');
  expect(before.p.y - middle.p.y).toBeCloseTo(70);
  expect(() => parseLayer({ ...drag, cursor: { ...drag.cursor, events: drag.cursor!.events.slice(1) } })).toThrow('Invalid drag');
});
