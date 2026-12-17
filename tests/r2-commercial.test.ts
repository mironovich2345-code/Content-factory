import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { MotionLayer } from '../r2/mg/Layer.js';
import { parseLayer, pose, type Layer } from '../r2/mg/model.js';

const render = (layer: Layer, time: number) => renderToStaticMarkup(createElement(MotionLayer, { layer, time }));
const demo = (name: string) => parseLayer(JSON.parse(readFileSync('r2/examples/' + name + '.json', 'utf8')));
const box = { id: 'item', kind: 'graphic', x: 80, y: 120, w: 920, h: 490 };
const build = (visual: unknown) => parseLayer({ duration: 5, theme: 'education', items: [{ ...box, visual }] });
const steps = [
  { title: 'Идея', detail: 'Март' },
  { title: 'Запуск', detail: 'Апрель' },
];

it.each(['cafe', 'latency', 'luna'])(
  '%s stays within safe zones without overlapping boxes on all 420 frames',
  (name) => {
    const l = demo(name);
    const snapshots = [1, 4, 8, 13].map((t) => render(l, t));
    expect([13, 8, 4, 1].map((t) => render(l, t))).toEqual([...snapshots].reverse());
    for (let i = 0; i < 420; i++) {
      const t = i / 30;
      const visible = l.items.map((n) => ({ ...n, ...pose(n, t) })).filter((n) => n.opacity > 0);
      for (const [j, n] of visible.entries()) {
        const y = n.y + n.dy;
        if (y < l.safe!.top || y + n.h > 1920 - l.safe!.bottom) throw Error(n.id + ' frame ' + i);
        for (const a of visible.slice(j + 1))
          if (n.x < a.x + a.w && a.x < n.x + n.w && y < a.y + a.dy + a.h && a.y + a.dy < y + n.h)
            throw Error(n.id + ' intersects ' + a.id + ' frame ' + i);
      }
    }
  },
);
it('shows individual words, highlights and wraps long Russian copy', () => {
  const text = 'Как построить понятную диаграмму и избежать ошибок при сравнении показателей небольшой компании';
  const layer = build({ type: 'heading', text, highlight: [2] });
  const html = render(layer, 2);
  expect(html.match(/<text /g)!.length).toBeGreaterThan(1);
  expect(html).toContain('fill="#643acc"> понятную');
  expect(html).toContain('компании');
  expect(render(layer, 0.4)).not.toBe(html);
});
it.each(['process', 'checklist', 'timeline'])('animates %s', (mode) => {
  const l = build({ type: 'sequence', mode, steps });
  expect(render(l, 2)).toContain('Запуск');
  expect(render(l, 0.5)).not.toEqual(render(l, 2));
});
it.each(['comparison', 'bar', 'line'])('renders %s including zero values without invalid geometry', (mode) => {
  const l = build({
    type: 'chart',
    mode,
    points: [
      { value: 0, label: 'А' },
      { value: 0, label: 'Б' },
    ],
  });
  expect(render(l, 2)).not.toMatch(/NaN|Infinity/);
  expect(render(l, 2)).toContain('>Б<');
});
it('formats decimal counters and before/after captions', () => {
  expect(render(build({ type: 'counter', from: 1, to: 4, decimals: 1, unit: ' кг' }), 0.5)).toContain('2,5 кг');
  const html = render(build({ type: 'compare', before: steps[0], after: steps[1] }), 2);
  expect(html).toContain('До');
  expect(html).toContain('После');
});
it('draws a connection, moon phases and information cards', () => {
  expect(render(build({ type: 'connection', direction: 'down' }), 1)).toContain('rotate(90)');
  const moon = build({ type: 'icon', name: 'moon', fromPhase: 0, phase: 1 });
  expect(render(moon, 0.45)).not.toEqual(render(moon, 1));
  expect(render(build({ type: 'info', title: 'План', icon: 'ticket' }), 1)).toContain('План');
});
it('validates embedded raster image settings', () => {
  const l = build({
    type: 'image',
    alt: 'Точка',
    src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    fit: 'contain',
    zoom: 1.3,
  });
  expect(l.items[0]).toMatchObject({ visual: { fit: 'contain', zoom: 1.3 } });
});
it('sorts by z, supports transparent backgrounds and custom timing', () => {
  const visual = { type: 'heading', text: 'Слой' };
  const l = parseLayer({
    theme: 'editorial',
    transparent: true,
    duration: 4,
    items: [
      { ...box, visual, z: 2, entrance: 'zoom', enter: 2, departure: 'fade', end: 3 },
      { ...box, visual, id: 'under', z: -1 },
    ],
  });
  const html = render(l, 1);
  expect(html.indexOf('data-id="under"')).toBeLessThan(html.indexOf('data-id="item"'));
  expect(l.background).toBeUndefined();
  expect(pose(l.items[0]!, 1).scale).toBeLessThan(1);
  expect(render(l, 3)).not.toContain('data-id="item"');
});
it.each([
  { type: 'chart', mode: 'line', points: [] },
  { type: 'image', src: 'https://example.org/x', alt: 'Фото' },
  { type: 'image', src: 'data:image/svg+xml;base64,AA==', alt: 'Фото' },
  { type: 'heading', text: 'Слово', highlight: [1] },
  { type: 'heading', text: 'а'.repeat(181) },
  { type: 'icon', name: 'script' },
  { type: 'counter', to: 1, onClick: 'alert(1)' },
])('rejects invalid visual %#', (visual) => expect(() => build(visual)).toThrow());
it('rejects boxes outside requested safe area', () =>
  expect(() =>
    parseLayer({
      safe: { x: 100, top: 10, bottom: 20 },
      duration: 2,
      items: [{ ...box, visual: { type: 'counter', to: 1 } }],
    }),
  ).toThrow(/safe area/));
