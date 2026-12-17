import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { check } from './report.js';

const root = process.argv[2] ?? 'out/qc-regression';
for (const name of ['signal', 'cafe', 'latency', 'luna', 'podcast', 'energy', 'workshop']) {
  const result = check({
    scene: 'r2/examples/' + name + '.json',
    video: 'r2/artifacts/' + name + '.mp4',
    config: name === 'signal' ? JSON.parse(readFileSync('r2/qc/signal.json', 'utf8')) : {},
    out: join(root, name),
  });
  console.log(
    name,
    result.status,
    result.metrics?.frames,
    result.issues.map((i) => i.code),
  );
  if (result.status !== 'PASS') process.exitCode = 1;
}
