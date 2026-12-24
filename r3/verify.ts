// Replay the demo bundle against deliberately bad placements in the actual R1 DOM.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import { renderStill, selectComposition } from '@remotion/renderer';
import { SceneSchema } from '../r1/engine/scene.js';
import { prepareOverlays } from './prepare.js';

const [dir, universe] = process.argv.slice(2);
if (!dir || !universe) throw Error('Usage: tsx r3/verify.ts <focus output> <import directory>');
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const characters = { mira: read(join(universe, 'characters/mira.character.json')) };
const cases = [
  { name: 'clear', y: 150, expected: [] },
  { name: 'face', y: 750, expected: ['hook/FACE_OVERLAP'] },
  { name: 'caption', y: 1520, expected: ['hook/CAPTION_OVERLAP'] },
];
for (const { name, y, expected } of cases) {
  const raw = read(join(dir, 'focus.resolved.json'));
  raw.overlays[0].layer.items[0].y = y;
  const scene = SceneSchema.parse(raw);
  const opts = {
    inputProps: { scene, characters, layers: prepareOverlays(scene) },
    serveUrl: resolve(dir, 'bundle'),
    browserExecutable: process.env.R1_BROWSER ?? '/usr/bin/chromium',
  };
  const composition = await selectComposition({ ...opts, id: 'R1Scene916' });
  let problems: unknown;
  await renderStill({
    ...opts,
    composition,
    frame: 24,
    output: join(dir, name + '.png'),
    onBrowserLog: ({ text }) => {
      if (!text.startsWith('R3FRAME ')) return;
      const row = JSON.parse(text.slice(8));
      if (row.frame === 24) problems = row.problems;
    },
  });
  console.log(name, problems);
  assert.deepEqual(problems, expected);
}

// Reject a broken image rather than recording an empty rectangle as a face.
const raw = read(join(dir, 'focus.resolved.json'));
raw.environment.layers[0].href = 'data:image/png;base64,YmFk';
const scene = SceneSchema.parse(raw);
const opts = {
  inputProps: { scene, characters, layers: prepareOverlays(scene) },
  serveUrl: resolve(dir, 'bundle'),
  browserExecutable: process.env.R1_BROWSER ?? '/usr/bin/chromium',
};
const composition = await selectComposition({ ...opts, id: 'R1Scene916' });
await assert.rejects(renderStill({ ...opts, composition, frame: 24 }), /Failed to load R1 sprite/);
console.log('Invalid sprite correctly blocked');
