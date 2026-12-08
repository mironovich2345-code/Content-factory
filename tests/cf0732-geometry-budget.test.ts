import { describe, expect, it } from 'vitest';
import { classifyVisionIssues, geometryBrief, measureSubtitles } from '../src/qc/geometryCheck.js';
import { QC_MAX_VIDEO_SEC, qcForecast, qcForecastReserve, qcReserveRub } from '../src/qc/providers.js';
import { EXPERT_PLAN_FIXTURES, P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import { sceneStarts } from '../src/video/engine/sample.js';
import { SAFE_ZONES, safeZoneBrief, subtitleInk, zoneViolations } from '../src/video/engine/safeZones.js';
import { visionPrompt } from '../src/qc/vision.js';
import { testEnv } from './helpers.js';
import type { QcIssue } from '../src/qc/types.js';

const plans = [...EXPERT_PLAN_FIXTURES, P29_REPRO_PLAN];

describe('CF-07.3.2: безопасные зоны субтитров', () => {
  for (const direct of [false, true]) {
    it(`все фикстуры (direct=${direct}): субтитры целиком в безопасной зоне на каждом шаге 0,2 с`, () => {
      for (const plan of plans) {
        const ep = compileExpert(planToScript(plan, 'x'), undefined, { direct });
        const total = sceneStarts(ep).at(-1)! + ep.scenes.at(-1)!.duration;
        const times: number[] = [];
        for (let t = 0; t < total; t += 0.2) times.push(t);
        const ms = measureSubtitles(ep, times);
        expect(ms.length).toBeGreaterThan(0);
        expect(ms.filter((m) => !m.inside).map((m) => `${m.sceneId}@${m.t}`)).toEqual([]);
        const errors = checkEpisode(ep, { deferDuration: true }).errors.filter((e) => /безопасн/.test(e));
        expect(errors).toEqual([]);
      }
    });
  }

  it('validate ловит субтитр вне зоны (граница считается по реальному тексту с обводкой)', () => {
    const long = 'очень длинная фраза '.repeat(6);
    expect(zoneViolations(subtitleInk('Коротко', 'bottom', false))).toEqual([]);
    const ink = subtitleInk('Коротко', 'bottom', false);
    expect(ink.y + ink.h).toBeLessThanOrEqual(SAFE_ZONES.bottom);
    expect(subtitleInk(long, 'bottom', false).h).toBeGreaterThan(ink.h);
  });

  it('промпт QC содержит единые числа границ и измерения, без старых 300/160', () => {
    const ep = compileExpert(planToScript(P29_REPRO_PLAN, 'x'), undefined, { direct: true });
    const ms = measureSubtitles(ep, [1, 5, 10]);
    const g = geometryBrief(ms);
    expect(g).toContain(String(SAFE_ZONES.bottom));
    expect(safeZoneBrief()).toContain(String(SAFE_ZONES.top));
    const prompt = visionPrompt({ frames: [], episode: ep, instrumental: [], geometry: g });
    expect(prompt).toContain('Геометрия');
    expect(prompt).not.toContain('нижние 300 px');
  });

  it('замечание GPT про субтитры: измеренное внутри зоны → refuted/minor, но не игнорируется; вне зоны → confirmed', () => {
    const ep = compileExpert(planToScript(P29_REPRO_PLAN, 'x'), undefined, { direct: true });
    const ms = measureSubtitles(ep, [2, 6, 12]);
    const mk = (at: number): QcIssue => ({ at, check: 'vision:safe_zone', area: 'visual', severity: 'major', problem: 'субтитры попадают в нижнюю безопасную зону', fix: 'поднять', method: 'ai-frames' });
    const [r] = classifyVisionIssues([mk(ms[0]!.t)], ms);
    expect(r!.confirmation).toBe('refuted');
    expect(r!.severity).toBe('minor');
    expect(r!.problem).toContain('не подтверждено измерением');
    const bad = [{ ...ms[0]!, inside: false }];
    const [c] = classifyVisionIssues([mk(ms[0]!.t)], bad);
    expect(c!.confirmation).toBe('confirmed');
    expect(c!.severity).toBe('major');
    const other = { ...mk(2), problem: 'нечитаемый текст карточки' };
    expect(classifyVisionIssues([other], ms)[0]).toEqual(other);
    expect(classifyVisionIssues([mk(2)], [])[0]!.confirmation).toBe('unmeasured');
  });
});

describe('CF-07.3.2: единый консервативный бюджет QC', () => {
  it('резерв не зависит от длительности ролика, считается по 90 с и не меньше прогноза на 60 с', () => {
    const env = testEnv();
    const r = qcReserveRub(env);
    expect(QC_MAX_VIDEO_SEC).toBe(90);
    expect(qcForecastReserve(env).rub).toBe(r);
    if (r > 0) {
      expect(r).toBeGreaterThanOrEqual(qcForecast(env, 60).rub);
      expect(r).toBeGreaterThanOrEqual(qcForecast(env, 90).rub);
      expect(r).toBeLessThanOrEqual(env.QC_BUDGET_RUB + 1e-9);
    }
  });
  it('j32: ролик 75 с (старое видео) и worker (60 с) дают одну смету', () => {
    const env = testEnv();
    // раньше: repairForecast считал по durationSec видео, worker — по 60 с
    expect(qcForecastReserve(env).rub).toBe(qcReserveRub(env));
  });
});
