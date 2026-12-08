import { describe, expect, it } from 'vitest';
import { VisionResponseError, parseVision } from '../src/qc/vision.js';
import { SCORE_MAX } from '../src/qc/types.js';

const scores = Object.fromEntries(Object.entries(SCORE_MAX).map(([k, v]) => [k, v]));
const ok = { scores, issues: [], summary: 'всё хорошо' };

describe('CF-06.3 строгая валидация Vision QC', () => {
  it('корректный ответ принимается', () => {
    expect(parseVision(JSON.stringify(ok), 0.1).summary).toBe('всё хорошо');
  });
  it.each([
    ['не JSON', 'oops'],
    ['нет баллов', JSON.stringify({ issues: [], summary: 'x yz' })],
    ['не хватает балла', JSON.stringify({ ...ok, scores: Object.fromEntries(Object.entries(scores).slice(1)) })],
    ['балл вне диапазона', JSON.stringify({ ...ok, scores: { ...scores, [Object.keys(SCORE_MAX)[0]!]: 999 } })],
    ['дробный балл', JSON.stringify({ ...ok, scores: { ...scores, [Object.keys(SCORE_MAX)[0]!]: 1.5 } })],
    ['неизвестная категория', JSON.stringify({ ...ok, issues: [{ at: 1, category: 'zzz', severity: 'major', area: 'visual', problem: 'abc', fix: 'x' }] })],
    ['пустая сводка', JSON.stringify({ ...ok, summary: '' })],
    ['лишнее поле', JSON.stringify({ ...ok, extra: 1 })],
  ])('отклоняет: %s', (_n, text) => {
    expect(() => parseVision(text, 0.2)).toThrow(VisionResponseError);
  });
  it('оплаченная стоимость сохраняется в ошибке', () => {
    try {
      parseVision('x', 0.42);
    } catch (e) {
      expect((e as VisionResponseError).costRub).toBe(0.42);
    }
  });
});
