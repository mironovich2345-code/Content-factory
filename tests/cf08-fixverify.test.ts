import { describe, expect, it } from 'vitest';
import { verifyAndRepair, residualProblems } from '../src/autopilot/fixVerify.js';
import { P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { semanticSyncProblems } from '../src/expert/semantic.js';

describe('CF-08: исправление подтверждается до рендера', () => {
  const ep = () => compileExpert(planToScript(P29_REPRO_PLAN, 'p'), undefined, { direct: true });
  it('здоровый эпизод — без правок; графика не по речи — исправляется бесплатно, речь не меняется', () => {
    const ok = ep();
    expect(verifyAndRepair(ok, []).steps).toEqual([]);
    const broken = structuredClone(ok);
    for (const sc of broken.scenes) for (const b of sc.blocks) if (b.type === 'checklist') b.items.forEach((it) => (it.t = b.t + 0.05));
    expect(semanticSyncProblems(broken).length).toBeGreaterThan(0);
    const r = verifyAndRepair(broken, broken.scenes.map((s) => s.id));
    expect(semanticSyncProblems(r.episode)).toEqual([]);
    expect(r.steps.join()).toMatch(/привязка графики/);
    expect(residualProblems(r.episode)).toEqual(r.residual);
    expect(JSON.stringify(r.episode.scenes.map((s) => s.lines))).toBe(JSON.stringify(broken.scenes.map((s) => s.lines)));
  });
});
