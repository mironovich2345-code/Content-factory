import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check } from './report.js';
try {
  const {
    values: { video, scene, out, config },
  } = parseArgs({
    options: {
      video: { type: 'string' },
      scene: { type: 'string' },
      out: { type: 'string', default: 'out/qc' },
      config: { type: 'string' },
    },
  });
  const report = check({ video, scene, out, config: config ? JSON.parse(readFileSync(config, 'utf8')) : {} });
  console.log(report.status, out + '/report.md', report.issues.map((i) => i.code).join(' '));
  if (report.status === 'FAIL') process.exitCode = 1;
} catch (e) {
  console.error(String(e));
  process.exitCode = 2;
}
