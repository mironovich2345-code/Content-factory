import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { estimateWords, resolveCues, SceneSchema } from '../r1/engine/scene.js';
import { prepareOverlays } from '../r3/prepare.js';
import { FrameAudit } from '../r3/qc.js';
import { collisions } from '../r3/frame.js';
const screen = { mode: 'screen' };
const layer = {
  duration: 1,
  transparent: true,
  items: [{ id: 'word', kind: 'label', text: 'Привет', x: 20, y: 100, w: 400, h: 100, enter: 0 }],
};
const overlay = { id: 'a', provider: 'r2', t: 0.01, dur: 1, anchor: screen, layer };
const base = {
  schema: 'cf-scene/1',
  id: 'test',
  duration: 2,
  profile: 'B-presenter',
  environment: {
    id: 'room',
    world: { w: 1080, h: 1920 },
    floorY: 1700,
    layers: [{ id: 'wall', depth: 1, z: 0, kind: 'vector' }],
  },
  shots: [{ t: 0, dur: 2, camera: { frame: 'wide' } }],
  props: [{ id: 'p', kind: 'vector', asset: 'phone', x: 500, y: 0, state: 'on' }],
};
const parse = (...overlays: unknown[]) => prepareOverlays(SceneSchema.parse({ ...base, overlays }));
it('retains legacy graphics without requiring overlays', () => {
  const raw = JSON.parse(readFileSync('r1/scenes/p1-preview.scene.json', 'utf8'));
  const scene = SceneSchema.parse(
    resolveCues(raw, estimateWords(raw.narration.text, 0.3, raw.duration - 0.2), raw.duration),
  );
  expect(scene.graphics.length).toBeGreaterThan(0);
  expect(prepareOverlays(scene)).toEqual([]);
});
it('resolves global words while keeping R2 clocks local', () => {
  const scene = SceneSchema.parse(
    resolveCues({ ...base, overlays: [{ ...overlay, t: '@слово' }] }, [{ w: 'слово', t0: 0.01, t1: 0.4 }], 2),
  );
  const [o] = prepareOverlays(scene);
  expect(o?.grid.from).toBe(1);
  expect(o?.grid.phase).toBeCloseTo(1 / 30 - 0.01);
  expect(o?.layer.items[0]?.t).toBe(0);
  expect(() =>
    parse({ ...overlay, layer: { ...layer, items: [{ ...layer.items[0], end: 0.01, exit: 0 }] } }),
  ).toThrow(/No visible frame/);
});
it('rejects accidental full-screen paint, duplicates, invalid clocks and unsafe ids', () => {
  for (const change of [
    { layer: { ...layer, transparent: false } },
    { id: '../out' },
    { t: 1.01 },
    { dur: 0.4 },
    { provider: 'other' },
  ])
    expect(() => parse({ ...overlay, ...change })).toThrow();
  expect(() => parse(overlay, overlay)).toThrow(/Duplicate/);
});
it('requires device presence, state throughout the window and a fitting viewport', () => {
  const anchor = { mode: 'prop', prop: 'p', state: 'on', rect: [-76, -288, 152, 270] };
  expect(parse({ ...overlay, anchor })[0]?.anchor).toEqual(anchor);
  for (const change of [{ prop: 'absent' }, { state: 'off' }, { rect: [0, 0, 500, 20] }])
    expect(() => parse({ ...overlay, anchor: { ...anchor, ...change } })).toThrow();
  expect(() =>
    prepareOverlays(
      SceneSchema.parse({
        ...base,
        props: [{ ...base.props[0], states: [{ t: 0.55, state: 'off' }] }],
        overlays: [{ ...overlay, anchor }],
      }),
    ),
  ).toThrow(/Inactive/);
});
it('flags faces and captions separately and permits touching edges', () => {
  const b = { left: 0, top: 0, right: 10, bottom: 10 };
  expect(collisions([b], [b], [b])).toEqual(['FACE_OVERLAP', 'CAPTION_OVERLAP']);
  expect(collisions([b], [{ ...b, left: 10, right: 15 }], [])).toEqual([]);
});
it('fails closed on missing browser measurements or entirely invisible layers', () => {
  const audit = new FrameAudit();
  audit.log('R3FRAME ' + JSON.stringify({ frame: 0, active: [], problems: ['a/FACE_OVERLAP'] }));
  expect(Object.keys(audit.result(2, parse(overlay)))).toEqual([
    'a/FACE_OVERLAP',
    'QC_FRAME_MISSING',
    'a/NEVER_ON_SCREEN',
  ]);
});

it.each([24, 30, 60])('keeps speech, shots, gestures and grid aligned at %i FPS', (fps) => {
  const cue = '@текст#2+0.01';
  const raw = {
    ...base,
    format: { fps },
    cast: [
      {
        id: 'actor',
        character: 'mira',
        start: { x: 350 },
        actions: [{ do: 'gesture', t: cue, name: 'wave', dur: 0.4 }],
      },
    ],
    shots: [
      { t: 0, dur: 'auto', camera: { frame: 'wide' } },
      { t: cue, dur: 'auto', camera: { frame: 'wide' } },
    ],
    overlays: [{ ...overlay, t: cue }],
  };
  const words = [
    { w: 'Текст', t0: 0, t1: 0.1 },
    { w: 'текст.', t0: 0.323, t1: 0.6 },
  ];
  const scene = SceneSchema.parse(resolveCues(raw, words, 2));
  const { grid } = prepareOverlays(scene)[0]!;
  expect(scene.shots[1]!.t).toBe(0.333);
  expect(scene.cast[0]!.actions[0]!.t).toBe(0.333);
  expect(grid.from).toBe(Math.ceil(0.333 * fps));
  expect(grid.phase).toBeCloseTo(grid.from / fps - 0.333, 12);
});
it('does not resolve speech cues inside local R2 JSON', () => {
  const raw = { ...overlay, layer: { ...layer, items: [{ ...layer.items[0], t: '@word' }] } };
  const scene = SceneSchema.parse(
    resolveCues({ ...base, overlays: [raw] }, [{ w: 'word', t0: 0, t1: 1 }], 2),
  );
  expect(() => prepareOverlays(scene)).toThrow();
});
it('accepts a state transition contained strictly between sampled frames', () => {
  const anchor = { mode: 'prop', prop: 'p', state: 'on', rect: [-76, -288, 152, 270] };
  const scene = SceneSchema.parse({
    ...base,
    props: [
      {
        ...base.props[0],
        states: [
          { t: 0.54, state: 'off' },
          { t: 0.55, state: 'on' },
        ],
      },
    ],
    overlays: [{ ...overlay, anchor }],
  });
  expect(prepareOverlays(scene)).toHaveLength(1);
});
it('cuts between illustrated poses without a double exposure in the edited demo', () => {
  const raw = JSON.parse(readFileSync('r3/focus.scene.json', 'utf8'));
  const words = estimateWords(raw.narration.text, 0.35, 22);
  const s = SceneSchema.parse(
    resolveCues(
      { ...raw, environment: base.environment, props: raw.props.filter((p: { from?: string }) => !p.from) },
      words,
      raw.duration,
    ),
  );
  const cuts = s.shots.map((shot) => shot.t);
  const poses = s.cast[0]!.actions.filter((a) => a.do === 'pose');
  expect(poses).toHaveLength(3);
  for (const pose of poses) {
    expect([pose.fadeIn, pose.fadeOut]).toEqual([0, 0]);
    expect(cuts).toContain(pose.t);
    expect(cuts).toContain(Math.round((pose.t + pose.dur) * 1000) / 1000);
  }
});
