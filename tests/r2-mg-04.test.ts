import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { MotionLayer } from '../r2/mg/Layer.js';
import { parseLayer } from '../r2/mg/model.js';

const item = {
  kind: 'button',
  id: 'box',
  x: 120,
  y: 350,
  w: 600,
  h: 100,
  radius: 40,
  text: 'Проверка',
  enter: 0,
};
const base = { duration: 12, items: [item] };
const color = '#ab1122';
const render = (time: number, effects?: unknown[]) =>
  renderToStaticMarkup(createElement(MotionLayer, { layer: parseLayer({ ...base, effects }), time }));
const particles = { type: 'particles', color, count: 12, seed: 42 };
const outline = { type: 'outline', target: 'box', color };
const glass = { type: 'glass', target: 'box', color, blur: 16 };
it('leaves plain layers unchanged and decorations behind content', () => {
  expect(render(3)).toBe(render(3, []));
  const frame = render(3, [particles]);
  expect(frame.indexOf('<circle')).toBeLessThan(frame.indexOf('data-id="box"'));
  expect(frame.match(/<circle/g)).toHaveLength(12);
  expect(render(3, [{ ...particles, seed: 41 }])).not.toBe(frame);
});
it('shares the object bounds and preserves text under glass and a running outline', () => {
  const frame = render(2, [glass, outline]);
  expect(frame).toContain('backdrop-filter:blur(16px)');
  expect(frame).toContain('Проверка');
  expect(frame).toContain('rx="38.5"');
  expect(frame).toContain('stroke-dashoffset="-0.25"');
});
it('offsets separate depth planes with a shared clock', () => {
  const ridge = { type: 'ridge', color, height: 100, y: 600 };
  const frame = render(
    2,
    [10, 80].map((x) => ({ ...ridge, parallax: { x, y: 0 } })),
  );
  for (const x of [10, 80]) expect(frame).toContain('translate(' + x + 'px,0px)');
});
it.each(['orbit', 'pass', 'pulse'])('replays each moving plane in %s after a seek', (name) => {
  const layer = parseLayer(JSON.parse(readFileSync('r2/mg04/' + name + '/scene.json', 'utf8')));
  for (const e of layer.effects!) {
    if (e.type === 'glass') continue;
    const effect = 'target' in e ? { ...e, target: 'box' } : e;
    const first = render(0, [effect]);
    if (effect.type === 'glow' && !effect.pulse && !effect.parallax)
      expect(render(0.53, [effect])).toBe(first);
    else expect(render(0.53, [effect])).not.toBe(first);
    expect(render(0, [effect])).toBe(first);
    expect(render(effect.period, [effect])).toBe(first);
  }
});
it('rejects malformed, unbounded or conflicting effects before rendering', () => {
  for (const effects of [
    [{ ...particles, count: 129 }],
    [{ ...particles, seed: 0 }],
    [{ ...particles, period: 0 }],
    [{ ...particles, color: 'url(foo)' }],
    [{ ...particles, src: 'file' }],
    [{ ...glass, blur: 49 }],
    [glass, glass],
    [{ ...outline, target: 'missing' }],
    Array(17).fill(particles),
  ])
    expect(() => parseLayer({ ...base, effects })).toThrow();
  expect(() => parseLayer({ ...base, items: [{ ...item, fill: color }], effects: [glass] })).toThrow(
    /clear surface/,
  );
  expect(() => parseLayer({ ...base, items: [{ ...item, h: 5 }], effects: [outline] })).toThrow(/too wide/);
});
