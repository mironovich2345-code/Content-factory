import { readJson } from '../mg/read-json.js';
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
  const report = check({ video, scene, out, config: config ? readJson(config) : {} });
  console.log(report.status, out + '/report.md', report.issues.map((i) => i.code).join(' '));
  if (report.status === 'FAIL') process.exitCode = 1;
} catch (e) {
  console.error(String(e));
  process.exitCode = 2;
}
