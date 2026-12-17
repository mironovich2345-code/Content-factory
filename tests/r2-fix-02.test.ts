import { sequenceWindow } from '../r2/mg/timing.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseLayer, layout } from '../r2/mg/model.js';
import * as motion from '../r2/mg/presets.js';
import { inspectScene } from '../r2/qc/scene.js';
import { Config } from '../r2/qc/config.js';
const a = { kind: 'button', id: 'a', x: 100, y: 100, w: 200, h: 100, enter: 0 };
const b = { ...a, id: 'b', x: 600 };
const L = { duration: 3, items: [a, b] };
const E = { target: 'a', t: 0, dur: 1, action: 'click' };
const C = (...events: unknown[]) => ({ x: 0, y: 0, events });
const Q = (raw: unknown) => inspectScene(raw, Config.parse({})).issues;
const win = { ...a, kind: 'browser', w: 700, h: 400, address: 'x', tabs: ['x'], id: 'win' };
const drag = { ...E, t: 1, action: 'drag', from: 'b' };
it('05 refuses a source gone before drop', () => {
  expect(() =>
    parseLayer({ ...L, cursor: C({ ...E, target: 'b' }, drag), items: [a, { ...b, end: 1.5 }] }),
  ).toThrow(/drag/i);
});
it('05 requires a common container and a central grab', () => {
  expect(() =>
    parseLayer({ ...L, items: [{ ...win, children: [a] }, b], cursor: C({ ...E, target: 'b' }, drag) }),
  ).toThrow(/drag/i);
  expect(() => parseLayer({ ...L, cursor: C({ ...E, target: 'b', u: 0.1 }, drag) })).toThrow(/drag/i);
});
it('06 completed reveal permits a dimmed target', () => {
  const events = [
    { type: 'reveal', targets: ['a'], t: 0, dur: 1 },
    { type: 'focus', targets: ['b'], t: 0.5, dur: 1 },
  ];
  const l = parseLayer({ ...L, motion: { events }, cursor: C(E) });
  expect(motion.accents(l, l.items[0]!, 1)).toMatchObject({
    opacity: expect.closeTo(0.3),
    clipPath: undefined,
  });
  expect(() => parseLayer({ ...L, motion: { events }, cursor: C({ ...E, dur: 0.5 }) })).toThrow();
});
const S = { type: 'stagger', t: 1, dur: 1, gap: 0.3, targets: ['a', 'b'] };
it.each(['flash', 'highlight', 'enlarge'])('07 detects hidden %s independent of effect order', (type) => {
  const event = { type, t: 1, dur: 0.3, targets: ['b'] };
  for (const events of [
    [S, event],
    [event, S],
  ])
    expect(Q({ ...L, motion: { events } })).toContainEqual(
      expect.objectContaining({ code: 'HIDDEN_ACCENT', id: 'b' }),
    );
  const raw = { ...L, motion: { events: [S, { ...event, dur: 0.6 }] } };
  expect(Q(raw)).toEqual([]);
  const l = parseLayer(raw);
  for (const t of [0.9, 1.5, 1.3, 0.9]) expect(motion.accents(l, l.items[1]!, t).opacity > 0).toBe(t > 1.3);
});
it.each([
  { end: 4 },
  { typing: { t: 2, dur: 2 } },
  { progress: { t: 3, dur: 0.1 } },
  { ...win, children: [], navigation: [{ t: 3, address: 'x', active: 0 }] },
  { ...win, children: [], scroll: [{ t: 2, dur: 2, to: 1 }] },
  { kind: 'terminal', title: 'x', lines: [{ t: 2, text: 'x', typing: 2 }] },
])('08 rejects invalid track %#', (change) => {
  const raw = { ...L, items: [{ ...a, ...change }] };
  expect(() => parseLayer(raw)).toThrow();
  expect(Q(raw).map((i) => i.code)).toContain('TIMING');
});
it('09 decimal boundary keeps click on the shared frame', () => {
  const first = { ...E, t: 0.1, dur: 0.2 };
  const l = parseLayer({ ...L, cursor: C(first, { ...E, t: 0.3, target: 'b' }) });
  expect(layout(l, 0.3)).toMatchObject({ hover: 'a', click: 0 });
  expect(() => parseLayer({ ...L, cursor: C(first, { ...E, t: 0.299 }) })).toThrow();
});
it('10 warns only if the viewport never reveals a child', () => {
  const w = { ...win, children: [{ ...a, y: 500 }] };
  expect(Q({ ...L, items: [w] })).toContainEqual(expect.objectContaining({ code: 'BROWSER_CLIP', id: 'a' }));
  expect(Q({ ...L, items: [{ ...w, scroll: [{ t: 1, dur: 1, to: 400 }] }] })).toEqual([]);
});
it('11 splits disjoint excursions before applying the duration threshold', () => {
  const raw = (dur: number) => ({
    ...L,
    items: [
      { ...a, x: 0 },
      { ...b, x: 210 },
    ],
    motion: { events: [0, 2].map((t) => ({ type: 'enlarge', t, dur, targets: ['a'], factor: 2 })) },
  });
  expect(Q(raw(0.2))).toEqual([]);
  expect(Q(raw(1)).filter((i) => i.code === 'OVERLAP')).toHaveLength(2);
});
it('13 aligns both Sequence boundaries and local time', () => {
  expect(readFileSync('docs/R2-MG-02-INTEGRATION.md', 'utf8')).toContain('sequenceWindow(');
  for (const fps of [24, 25, 30, 60]) {
    const w = sequenceWindow(0.01, 1, fps);
    expect(w.from).toBe(1);
    expect(w.durationInFrames).toBe(fps);
    expect(w.phase).toBeCloseTo(1 / fps - 0.01);
  }
  expect(sequenceWindow(0.1, 0.2, 30)).toMatchObject({ from: 3, durationInFrames: 6 });
});
it('14 clips overlap to the browser lifetime before thresholding', () => {
  const scene = (end: number) => ({
    ...L,
    items: [
      {
        ...win,
        t: 1,
        children: [
          { ...a, end, exit: 0 },
          { ...a, id: 'b', end, exit: 0 },
        ],
      },
    ],
  });
  expect(Q(scene(1.1))).toEqual([]);
  expect(Q(scene(3)).find((i) => i.code === 'OVERLAP')?.start).toBe(1);
});
it('15 exported image alt rejects whitespace just like Zod', () => {
  const sample = JSON.parse(readFileSync('r2/examples/overlay.json', 'utf8'));
  sample.items[1].visual.alt = ' \t';
  expect(() => parseLayer(sample)).toThrow();
  sample.items[1].visual.alt = ' Фото ';
  expect(() => parseLayer(sample)).not.toThrow();
  const schema = JSON.parse(readFileSync('r2/layer.schema.json', 'utf8'));
  const props = schema.properties.items.items.oneOf.find(
    (x: { properties: { visual?: unknown } }) => x.properties.visual,
  ).properties.visual.oneOf;
  const alt = props.find((x: { properties: { alt?: unknown } }) => x.properties.alt).properties.alt;
  expect(new RegExp(alt.pattern).test(' \t')).toBe(false);
  expect(new RegExp(alt.pattern).test(' Фото ')).toBe(true);
});
it('05 refuses a scene that hides the dragged source before release', () => {
  const scenes = [{ items: ['b'] }, { items: ['a'], transition: { type: 'fade', t: 1.2, dur: 0.4 } }];
  expect(() => parseLayer({ ...L, motion: { scenes }, cursor: C({ ...E, target: 'b' }, drag) })).toThrow(/drag/i);
});
it('07 reports the original pre-stagger flash without showing either target early', () => {
  const raw = { ...L, motion: { events: [S, { type: 'flash', t: 0, dur: 0.5, targets: ['a'] }] } };
  expect(Q(raw)).toMatchObject([{ code: 'HIDDEN_ACCENT', severity: 'WARNING', id: 'a', start: 0, end: 0.5 }]);
  const l = parseLayer(raw);
  for (const n of l.items) expect(motion.accents(l, n, 0.25).opacity).toBe(0);
});
it('08 rejects a track extending past a browser and a window beyond the layer', () => {
  for (const item of [
    { ...win, end: 4, children: [] },
    { ...win, end: 2, children: [{ ...a, typing: { t: 1, dur: 1.5 } }] },
  ]) {
    expect(() => parseLayer({ ...L, items: [item] })).toThrow();
    expect(Q({ ...L, items: [item] }).some((x) => x.code === 'TIMING')).toBe(true);
  }
});
it('09 allows decimal scroll and cut boundaries without rounding away real overlaps', () => {
  const scroll = [
    { t: 0.1, dur: 0.2, to: 15 },
    { t: 0.3, dur: 0.1, to: 0 },
  ];
  const items = [{ ...win, children: [], scroll }];
  expect(() => parseLayer({ ...L, items })).not.toThrow();
  const scenes = [
    { items: ['a'] },
    { items: ['b'], transition: { t: 0.1, dur: 0.2, type: 'wipe' } },
    { items: ['win'], transition: { t: 0.3, dur: 0.2, type: 'fade' } },
  ];
  expect(() => parseLayer({ ...L, items: [a, b, ...items], motion: { scenes } })).not.toThrow();
});
it('13 preflight checks the actual host frame grid', () => {
  const phase = sequenceWindow(0.01, 1, 30).phase;
  const raw = { ...L, duration: 1, cursor: C({ ...E, dur: 0.98 }) };
  expect(() => parseLayer(raw, 30)).toThrow();
  expect(() => parseLayer(raw, 30, phase)).not.toThrow();
  expect(() => sequenceWindow(0.01, 0.005, 30)).toThrow();
});
