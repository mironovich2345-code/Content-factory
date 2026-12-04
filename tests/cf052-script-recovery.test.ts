import { describe, expect, it } from 'vitest';
import { BotStore } from '../src/bot/store.js';
import { OpenAiIncompleteError } from '../src/core/errors.js';
import { generateBatch } from '../src/editorial/library.js';
import { BudgetMeter, newJobBudget, remainingRub } from '../src/editorial/meter.js';
import { emptyEditorial, type Problem } from '../src/editorial/types.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { EXPERT_LIBRARY_JSON_SCHEMA, ExpertPlanZ } from '../src/expert/plan.js';
import { testEnv, tmpDir } from './helpers.js';

describe('CF-AUDIT-01: сценарии и учёт', () => {
  it('отражает границу текста визуала в API-схеме и сохраняет совместимость старых планов', () => {
    expect(JSON.stringify(EXPERT_LIBRARY_JSON_SCHEMA)).toContain('"maxLength":90');
    const plan = structuredClone(EXPERT_PLAN_FIXTURES[0]!);
    expect(ExpertPlanZ.safeParse(plan).success).toBe(true);
    plan.segments[0]!.visual.items[0]!.text = 'а'.repeat(91);
    const invalid = ExpertPlanZ.safeParse(plan);
    expect(invalid.error?.issues[0]?.path).toEqual(['segments', 0, 'visual', 'items', 0, 'text']);
  });

  it('сохраняет пригодный сценарий до оборванного исправления второго с одиночным лимитом', async () => {
    const ed = emptyEditorial();
    const problem: Problem = {
      id: 'a', title: 'Совещания', description: 'Рабочие встречи', evidence: '', sources: [],
      week: 'W', fingerprint: 'a', status: 'new', origin: 'reserve', createdAt: '2026-12-02T10:00:00Z',
      audience: 'сотрудники', trigger: 'лишние встречи', humorPotential: 3, productLink: '', score: 80,
    };
    ed.problems.a = problem;
    ed.problems.b = { ...problem, id: 'b', fingerprint: 'b' };
    const plans = structuredClone(EXPERT_PLAN_FIXTURES.slice(0, 2));
    plans[1]!.segments.find((segment) => segment.visual.items.length)!.visual.items[0]!.text = 'а'.repeat(91);
    const saved: string[] = [];
    let calls = 0;
    const result = await generateBatch({
      env: testEnv({ EDITORIAL_FORMAT: 'expert' }),
      generate: async (request) => {
        if (++calls === 1) return { text: JSON.stringify({ scripts: plans }), costRub: 0.30 };
        expect(saved).toEqual(['a']);
        expect(request.maxOutputTokens).toBe(3500);
        expect(JSON.parse(request.input).problems.map((p: { problemId: string }) => p.problemId)).toEqual(['b']);
        throw new OpenAiIncompleteError('оборвано', 0.18);
      },
    }, ed, [{ problemId: 'a', angle: 'main' }, { problemId: 'b', angle: 'main' }], (i) => `ls${i}`, {
      onAccepted: async (results) => { saved.push(...results.map((row) => row.item.problemId)); },
    });
    expect(calls).toBe(2);
    expect(result.results[0]?.plan).toBeDefined();
    expect(result.results[1]?.errors.join(' ')).toMatch(/исправление не выполнено.*оборвано/);
  });

  it('снимает резерв и списывает фактический расход оборванного ответа', async () => {
    const store = new BotStore(tmpDir());
    await store.tx((state) => {
      const ed = (state.editorial ??= emptyEditorial());
      ed.proposals.p = { id: 'p', kind: 'autopilot', estimateRub: 1, params: {}, token: 'p',
        status: 'approved', createdAt: new Date().toISOString(), budget: newJobBudget(1) };
    });
    const meter = new BudgetMeter(store, 'p');
    await expect(meter.run(0.60, async () => { throw new OpenAiIncompleteError('оборвано', 0.20, 500, 300); })).rejects.toMatchObject({ code: 'OPENAI_INCOMPLETE' });
    expect(meter.budget()).toMatchObject({ spentRub: 0.20, reservedRub: 0, uncertainRub: 0, openaiInputTokens: 500, openaiOutputTokens: 300 });
    expect(remainingRub(meter.budget())).toBeCloseTo(0.80);
  });
});
