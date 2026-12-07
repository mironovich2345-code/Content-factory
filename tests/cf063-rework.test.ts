import { describe, expect, it } from 'vitest';
import { loadEpisode } from '../src/bot/catalog.js';
import { MAX_REWORK_ATTEMPTS, planRework, sceneAt } from '../src/autopilot/reworkPlan.js';
import { simplifyScenes } from '../src/qc/visualLayout.js';
import type { QcIssue, QcReport } from '../src/qc/types.js';

const ep = loadEpisode('ai-more-work');
const issue = (o: Partial<QcIssue>): QcIssue => ({ check: 'vision:overlap', area: 'visual', severity: 'major', problem: 'пересечение', fix: 'x', method: 'ai-frames', at: 22, ...o });
const report = (issues: QcIssue[]) => ({ issues } as unknown as QcReport);
const base = { episode: ep, attempts: 0, history: [] as string[], sha: 'a', prevShas: [] as string[] };

describe('CF-06.3 целевая автодоработка', () => {
  it('таймкод → сцена', () => {
    expect(sceneAt(ep, 0.5)).toBe(ep.scenes[0]!.id);
    expect(sceneAt(ep, 22)).toBe('06-real-problem');
  });
  it('визуальный дефект → исправляется только своя сцена', () => {
    const d = planRework({ ...base, report: report([issue({})]) });
    expect(d).toMatchObject({ kind: 'visual', sceneIds: ['06-real-problem'], replace: false });
    const fixed = simplifyScenes(ep, d.sceneIds);
    expect(fixed.scenes.map((s) => s.lines)).toEqual(ep.scenes.map((s) => s.lines)); // реплики и тайминг не тронуты
    expect(fixed.scenes.map((s) => s.duration)).toEqual(ep.scenes.map((s) => s.duration));
    const changed = fixed.scenes.filter((s, i) => JSON.stringify(s) !== JSON.stringify(ep.scenes[i]));
    expect(changed.map((s) => s.id)).toEqual(['06-real-problem']);
  });
  it('озвучка/монтаж → пересборка без платных запросов', () => {
    expect(planRework({ ...base, report: report([issue({ area: 'edit', check: 'audio' })]) }).kind).toBe('remix');
  });
  it('дефект сценария → блокировка и замена', () => {
    expect(planRework({ ...base, report: report([issue({ area: 'script' })]) })).toMatchObject({ kind: 'block', replace: true });
  });
  it('не больше двух попыток', () => {
    expect(planRework({ ...base, attempts: MAX_REWORK_ATTEMPTS, report: report([issue({})]) })).toMatchObject({ kind: 'block', replace: true });
  });
  it('то же исправление дважды не повторяется', () => {
    const first = planRework({ ...base, report: report([issue({})]) });
    expect(planRework({ ...base, attempts: 1, history: [first.fingerprint], report: report([issue({})]) }).kind).toBe('block');
  });
  it('если файл не изменился после доработки — блокировка', () => {
    expect(planRework({ ...base, attempts: 1, prevShas: ['a'], report: report([issue({})]) }).reason).toMatch(/файл тот же/);
  });
  it('второй визуальный дефект в другой сцене — допустим', () => {
    const first = planRework({ ...base, report: report([issue({})]) });
    const second = planRework({ ...base, attempts: 1, history: [first.fingerprint], report: report([issue({ at: 12 })]) });
    expect(second.kind).toBe('visual');
  });
});
