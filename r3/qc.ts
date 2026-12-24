import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSequence } from '../r2/qc/report.js';
import type { Scene } from '../r1/engine/scene.js';
import type { Prepared } from './overlays.js';
export class FrameAudit {
  private frames = new Map<number, { active: string[]; problems: string[] }>();
  log(text: string) {
    if (!text.startsWith('R3FRAME ')) return;
    const row = JSON.parse(text.slice(8));
    this.frames.set(row.frame, row);
  }
  result(count: number, layers: Prepared[]) {
    const seen = new Set<string>();
    const issues = new Map<string, { first: number; last: number; count: number }>();
    function add(code: string, i: number) {
      const hit = issues.get(code) ?? { first: i, last: i, count: 0 };
      hit.last = i;
      hit.count++;
      issues.set(code, hit);
    }
    for (let i = 0; i < count; i++) {
      const row = this.frames.get(i);
      if (!row) {
        add('QC_FRAME_MISSING', i);
        continue;
      }
      row.active.forEach((id) => seen.add(id));
      row.problems.forEach((code) => add(code, i));
    }
    for (const o of layers) if (!seen.has(o.id)) add(o.id + '/NEVER_ON_SCREEN', o.grid.from);
    return Object.fromEntries(issues);
  }
}
export function jointQC(scene: Scene, layers: Prepared[], audit: FrameAudit, video: string, out: string) {
  const start = Date.now();
  const geometry = audit.result(Math.round(scene.duration * scene.format.fps), layers);
  const checks = scene.overlays.map(({ id, t, dur, layer }, i) => {
    const dir = join(out, 'qc', id);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'layer.json');
    writeFileSync(file, JSON.stringify(layer));
    const report = checkSequence(
      {
        scene: file,
        out: dir,
        video: i === 0 ? video : undefined,
        config: { duration: scene.duration, requireAudio: !!scene.narration },
      },
      { t, dur, fps: scene.format.fps },
    );
    return {
      id,
      status: report.status,
      grid: report.grid,
      issues: report.issues,
      hidden: report.hiddenIssues,
      metrics: report.metrics,
    };
  });
  const status =
    Object.keys(geometry).length || checks.some((c) => c.status === 'FAIL')
      ? 'FAIL'
      : checks.some((c) => c.status === 'WARNING')
        ? 'WARNING'
        : 'PASS';
  const result = { status, geometry, checks, qcMs: Date.now() - start };
  writeFileSync(join(out, 'joint-qc.json'), JSON.stringify(result, null, 2));
  return result;
}
