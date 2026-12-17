import { join } from 'node:path';
import { generate, fixtureConfig } from './fixtures.js';
import { check } from './report.js';
const root = process.argv[2] ?? 'out/qc-demo';
const dir = join(root, 'fixtures');
generate(dir);
for (const name of [
  'good',
  'resolution',
  'empty',
  'freeze',
  'black',
  'warning',
  'blank',
  'missing',
  'short',
  'silent',
  'clipped',
  'truncated',
]) {
  const result = check({
    video: join(dir, name + '.mp4'),
    config: { ...fixtureConfig, requireAudio: name === 'missing' || name === 'good' },
    out: join(root, name),
  });
  console.log(
    name,
    result.status,
    result.issues.map((i) => i.code),
  );
}

const allowed = check({
  video: join(dir, 'black.mp4'),
  config: { ...fixtureConfig, allow: [{ type: 'black', start: 0.5, end: 1.5, reason: 'Межсценное затемнение' }] },
  out: join(root, 'allowed'),
});
console.log('allowed', allowed.status);
