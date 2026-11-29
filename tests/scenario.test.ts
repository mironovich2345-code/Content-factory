import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../src/config/env.js';
import { scenarioJsonSchema, scenarioVoiceLines, validateScenario } from '../src/schema/scenario.js';

const example = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'examples', 'scenario.example.json'), 'utf8'));

describe('схема сценария', () => {
  it('пример валиден', () => {
    const r = validateScenario(example);
    expect(r.ok).toBe(true);
    if (r.ok) expect(scenarioVoiceLines(r.scenario)).toHaveLength(3);
  });

  it('реклама без ERID/рекламодателя/пометки отклоняется (38-ФЗ)', () => {
    const r = validateScenario({ ...example, compliance: { containsAdvertising: true } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(/ERID/);
  });

  it('неизвестный персонаж и дубли сцен отклоняются', () => {
    const scenes = [...example.scenes, { ...example.scenes[0], beats: [{ characterId: 'nobody', line: 'x' }] }];
    const r = validateScenario({ ...example, scenes });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.join('\n')).toMatch(/неизвестный персонаж/);
      expect(r.errors.join('\n')).toMatch(/повторяющийся id сцены/);
    }
  });

  it('schemas/scenario.schema.json актуален (npm run schema:generate)', () => {
    const file = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'schemas', 'scenario.schema.json'), 'utf8'));
    const { $id: _id, title: _t, ...rest } = file;
    expect(rest).toEqual(JSON.parse(JSON.stringify(scenarioJsonSchema())));
  });
});
