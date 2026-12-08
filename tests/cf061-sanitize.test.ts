import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { clampToSchema, fitString, parseItemsLenient, withLimitHints } from '../src/generator/sanitize.js';
import { PROBLEMS_JSON_SCHEMA } from '../src/editorial/research.js';

const Item = z.object({ trigger: z.string().min(3).max(100), tags: z.array(z.string().max(5)).max(2), n: z.number(), d: z.string().max(10).default('') });

describe('CF-06.1 восстановление ответов модели', () => {
  it('fitString режет по границе слова и не превышает лимит', () => {
    const r = fitString('слово '.repeat(40), 100);
    expect([...r].length).toBeLessThanOrEqual(100);
    expect(r.endsWith('слово')).toBe(true);
    expect(fitString('коротко', 100)).toBe('коротко');
  });
  it('clampToSchema обрезает длинные строки, массивы и вложенные значения, включая default', () => {
    const { value, repairs } = clampToSchema(Item, { trigger: 'а'.repeat(130), tags: ['aaaaaaaa', 'b', 'c'], n: 1, d: 'x'.repeat(30) });
    const v = value as { trigger: string; tags: string[]; d: string };
    expect([...v.trigger].length).toBeLessThanOrEqual(100);
    expect(v.tags).toHaveLength(2);
    expect(v.tags[0]!.length).toBeLessThanOrEqual(5);
    expect(v.d.length).toBeLessThanOrEqual(10);
    expect(repairs.length).toBeGreaterThanOrEqual(4);
  });
  it('один негодный элемент не отвергает всю пачку (ошибка j28: trigger > 100 символов)', () => {
    const r = parseItemsLenient(Item, [
      { trigger: 'ок триггер', tags: [], n: 1 },
      { trigger: 'я'.repeat(140), tags: [], n: 2 },
      { trigger: 'x', tags: [], n: 3 },
      { trigger: 'нет числа', tags: [] },
    ], 'проблема');
    expect(r.items).toHaveLength(2);
    expect(r.repaired).toBe(1);
    expect(r.dropped).toBe(2);
    expect(r.errors[0]).toContain('проблема 3');
    expect(r.errors[0]).toContain('trigger');
  });
  it('не список — понятная ошибка, без исключения', () => {
    expect(parseItemsLenient(Item, undefined).errors).toHaveLength(1);
  });
  it('подсказки лимитов попадают в JSON Schema и структуру не меняют', () => {
    const Z = z.object({ problems: z.array(z.object({ trigger: z.string().max(100) })).max(40) });
    const js = withLimitHints({ type: 'object', properties: { problems: { type: 'array', items: { type: 'object', properties: { trigger: { type: 'string' } } } } } }, Z) as unknown as { properties: { problems: { description: string; items: { properties: { trigger: { type: string; description: string } } } } } };
    expect(js.properties.problems.items.properties.trigger.description).toContain('100');
    expect(js.properties.problems.description).toContain('40');
    expect(js.properties.problems.items.properties.trigger.type).toBe('string');
    expect(PROBLEMS_JSON_SCHEMA.required).toEqual(['problems']);
  });
});

describe('CF-06.1 обрезка не искажает факты', () => {
  const S = z.object({ t: z.string().max(30) });
  it('не обрезает, если в отбрасываемой части есть числа', () => {
    const v = 'Сотрудники теряют время на отчёты каждую неделю — это 37% рабочего времени';
    const r = parseItemsLenient(S, [{ t: v }]);
    expect(r.items).toHaveLength(0);
    expect(r.dropped).toBe(1);
  });
  it('обрезает, если в хвосте нет чисел', () => {
    const r = parseItemsLenient(S, [{ t: 'Сотрудники теряют время на длинные отчёты каждую неделю' }]);
    expect(r.items).toHaveLength(1);
  });
});
