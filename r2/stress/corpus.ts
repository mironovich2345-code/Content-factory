import { sequenceWindow } from '../mg/timing.js';
// Run twice in an isolated process with a bounded heap, from the repository root.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { accents, sceneStyle } from '../mg/presets.js';
import { preflight } from '../mg/preflight.js';
import { layout, pose, type Layer } from '../mg/model.js';
import { inspectScene } from '../qc/scene.js';
import { Config } from '../qc/config.js';

const root = 'r2/stress/';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const inputs: string[] = [];
const cases: Record<
  string,
  { expected: boolean; total: number; accepted: number; maxMs: number; errors: Record<string, number> }
> = {};
const failures: unknown[] = [];
let seed = 7102026;
function next() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
const start = performance.now();
function run(raw: string) {
  try {
    const layer = preflight(JSON.parse(raw));
    return { ok: true, value: sha(JSON.stringify(layer)) };
  } catch (e) {
    const error = e as Error;
    return { ok: false, value: sha(error.name + error.message), error: error.name };
  }
}
function probe(label: string, expected: boolean, x: unknown) {
  const raw = JSON.stringify(x);
  inputs.push(raw);
  const t = performance.now();
  const first = run(raw),
    second = run(raw);
  const ms = (performance.now() - t) / 2;
  const c = (cases[label] ??= { expected, total: 0, accepted: 0, maxMs: 0, errors: {} });
  c.total++;
  c.accepted += Number(first.ok);
  c.maxMs = Math.max(c.maxMs, +ms.toFixed(3));
  if (first.error) c.errors[first.error] = (c.errors[first.error] ?? 0) + 1;
  if (
    first.ok !== expected ||
    first.value !== second.value ||
    first.ok !== second.ok ||
    (first.error && !['ZodError', 'Error'].includes(first.error))
  )
    failures.push({ line: inputs.length, label, expected, first, second });
}
for (let i = 0; i < 100; i++) {
  const a = {
    id: 'a' + i,
    kind: 'button',
    x: 65 + (next() % 200),
    y: 150 + (next() % 300),
    w: 300,
    h: 150,
    enter: 0,
    text: 'Шаг ' + i,
  };
  const b = { ...a, id: 'b' + i, x: 640 };
  const t = 1 + (next() % 2000) / 1000;
  const layer = { duration: 15 + (i % 31), items: [a, b] };
  const cursor = { x: 400, y: 1500, events: [{ t, dur: 0.5, target: a.id, action: 'click' }] };
  const stagger = { type: 'stagger', t, dur: 0.86, gap: 0.31, targets: [a.id, b.id] };
  const win = {
    ...a,
    id: 'w' + i,
    kind: 'browser',
    address: 'app',
    tabs: ['a'],
    children: [a],
    w: 750,
    h: 1000,
  };
  const { text, ...browser } = win;
  probe('bounds', true, { ...layer, safe: { x: 60, top: 90, bottom: 140 } });
  probe('cursor', true, { ...layer, cursor });
  probe('multiple effects', true, {
    ...layer,
    motion: { events: [stagger, { t: t + 0.6, dur: 1.5, targets: [b.id], type: 'highlight' }] },
  });
  probe('nested scroll', true, {
    ...layer,
    items: [{ ...browser, scroll: [{ t, dur: 0.25, to: 55 }] }],
    cursor,
  });
  probe('unicode', true, { ...layer, items: [{ ...a, text: text + ' 🐾 абвгд'.repeat(i % 20) }] });
  probe('duplicate', false, { ...layer, items: [a, a] });
  probe('late end', false, { ...layer, items: [{ ...a, end: layer.duration + 0.01 }] });
  probe('unknown key', false, { ...layer, unexpected: i });
  probe('offscreen safe', false, { ...layer, safe: { x: 300, top: 40, bottom: 30 } });
  probe('unknown link', false, { ...layer, items: [b], cursor });
  probe('zero duration', false, { ...layer, duration: 0 });
  probe('double entrance', false, { ...layer, motion: { events: [stagger, stagger] } });
  probe('collision', false, {
    ...layer,
    items: [
      {
        ...browser,
        scroll: [
          { t, dur: 1, to: 5 },
          { t: t + 0.5, dur: 1, to: 6 },
        ],
      },
    ],
  });
  probe('overlong text', false, { ...layer, items: [{ ...a, text: 'я'.repeat(257 + i) }] });
  probe('bad image', false, {
    ...layer,
    items: [
      {
        id: a.id,
        kind: 'graphic',
        x: 1,
        y: 1,
        w: 500,
        h: 500,
        visual: { type: 'image', src: 'data:image/png;base64,AAAA', alt: 'Кадр' },
      },
    ],
  });
  probe('invalid drag', false, {
    ...layer,
    cursor: { ...cursor, events: [{ t, dur: 0.5, target: b.id, action: 'drag', from: a.id }] },
  });
}
const payload = inputs.join('\n') + '\n';
const stats = {
  seed: 7102026,
  inputs: inputs.length,
  distinct: new Set(inputs).size,
  sha256: sha(payload),
  cases,
  failures,
  seconds: (performance.now() - start) / 1000,
  peakKiB: process.resourceUsage().maxRSS,
};
writeFileSync(root + 'inputs.jsonl.gz', gzipSync(payload));
writeFileSync(root + 'corpus.json', JSON.stringify(stats, null, 2) + '\n');
console.log(
  'inputs',
  stats.inputs,
  stats.distinct,
  stats.seconds,
  stats.peakKiB,
  'differences',
  failures.length,
);
function frame(l: Layer, f: number) {
  const t = f / 30;
  const geo = layout(l, t);
  return sha(
    JSON.stringify([
      geo.p,
      geo.click,
      geo.drag,
      [...geo.rects],
      l.items.map((n) => [pose(n, t), accents(l, n, t), sceneStyle(l, n.id, t)]),
    ]),
  );
}
const replay = [];
for (const file of readdirSync(root + 'scenes').sort()) {
  const raw = JSON.parse(readFileSync(root + 'scenes/' + file, 'utf8'));
  const l = preflight(raw);
  const n = sequenceWindow(0, l.duration, 30).durationInFrames;
  const frames = [
    ...new Set([
      0,
      1,
      Math.floor(n * 0.22),
      Math.floor(n * 0.57),
      n - 1,
      ...(l.motion?.events ?? []).flatMap((e) => [Math.floor(e.t * 30), Math.ceil((e.t + e.dur) * 30) - 1]),
    ]),
  ];
  const hashes = frames.map((f) => frame(l, f));
  const fresh = preflight(raw);
  const same = [...frames].reverse().every((f) => frame(fresh, f) === hashes[frames.indexOf(f)]);
  const codes = inspectScene(raw, Config.parse({})).issues.map((i) => i.code);
  replay.push({ file, frames, hashes, same, codes });
}
writeFileSync(root + 'replay.json', JSON.stringify(replay, null, 2) + '\n');
console.log(
  'replay',
  replay.length,
  replay.reduce((s, r) => s + r.frames.length, 0),
  'differences',
  replay.filter((r) => !r.same).length,
);
if (failures.length || stats.distinct !== stats.inputs || replay.some((r) => !r.same)) process.exitCode = 1;
