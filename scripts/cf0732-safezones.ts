import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { EXPERT_PLAN_FIXTURES, P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { drawSafeZones } from '../src/qc/safeZonePreview.js';
import { renderStillFrame } from '../src/video/render.js';
import { applyLook } from '../src/video/engine/lookFit.js';
import { repairVisualLayout } from '../src/qc/visualLayout.js';
import { sceneStarts } from '../src/video/engine/sample.js';

/** CF-07.3.2: бесплатный предрендер контрольных кадров с наложением безопасных зон — все фикстуры и образы. */
const dir = process.argv[2] ?? 'out/cf0732/safezones';
mkdirSync(dir, { recursive: true });
const plans = [...EXPERT_PLAN_FIXTURES, P29_REPRO_PLAN];
for (const look of ['classic', 'chibi'] as const) {
  for (const [pi, plan] of plans.entries()) {
    const ep = repairVisualLayout(applyLook(compileExpert(planToScript(plan, `f${pi}`), undefined, { direct: true }), look).episode);
    const starts = sceneStarts(ep);
    for (const [i, sc] of ep.scenes.entries()) {
      const t = starts[i]! + sc.duration * 0.5;
      const raw = path.join(dir, `${look}-p${pi}-s${i}.raw.png`);
      await renderStillFrame({ id: 'Episode', props: { episode: ep, platform: 'youtube' }, frame: Math.round(t * 30), out: raw, scale: 0.35 });
      drawSafeZones(ep, t, 0.35, raw, path.join(dir, `${look}-p${pi}-s${i}.png`));
    }
  }
}
