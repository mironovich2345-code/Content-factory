import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { SceneSchema, animK, cameraAt, estimateWords, resolveCues } from '../r1/engine/scene.js';
import { outputTokens } from '../r1/scripts/imagegen.js';

const raw = JSON.parse(readFileSync('r1/scenes/p1-preview.scene.json', 'utf8')) as Record<string, unknown> & { narration: { text: string } };
const words = estimateWords(raw.narration.text, 0.3, 11.5);
const scene = () => SceneSchema.parse({ ...(resolveCues(raw, words, 13) as object), narration: { ...raw.narration, words } });

describe('cf-scene/1', () => {
  it('сцена-превью валидна после привязки к словам', () => {
    const s = scene();
    expect(s.shots).toHaveLength(5);
    expect(s.shots.every((x, i) => i === 0 || Math.abs(s.shots[i - 1]!.t + s.shots[i - 1]!.dur - x.t) < 1e-6)).toBe(true);
    expect(s.shots.at(-1)!.t + s.shots.at(-1)!.dur).toBeCloseTo(13, 3);
  });
  it('"@слово" даёт время слова, смещение и номер вхождения', () => {
    const w = [{ w: 'Раз,', t0: 1, t1: 1.4 }, { w: 'два', t0: 1.5, t1: 1.8 }, { w: 'раз!', t0: 2, t1: 2.3 }];
    expect(resolveCues({ t: '@раз' }, w, 3)).toEqual({ t: 1 });
    expect(resolveCues({ t: '@раз#2-0.5' }, w, 3)).toEqual({ t: 1.5 });
    expect(() => resolveCues({ t: '@три' }, w, 3)).toThrow(/не найдено/);
  });
  it('ссылки камеры и pickUp проверяются схемой', () => {
    const bad = scene() as unknown as { shots: { camera: { target: string } }[] };
    bad.shots[0]!.camera.target = 'prop:нет';
    expect(SceneSchema.safeParse(bad).success).toBe(false);
  });
  it('камера: общий план показывает весь мир, крупный — приближает, кадр не выходит за мир', () => {
    const s = scene(); const subj = { 'cast:host': { x: 1020, floor: 2080, height: 860 }, 'prop:cup': { x: 660, floor: 1750, height: 260 } };
    const wide = cameraAt(s, 0.01, subj); expect(wide.zoom).toBeCloseTo(1, 1);
    const close = cameraAt(s, 12.9, subj); expect(close.zoom).toBeGreaterThan(3);
    const sc = Math.max(1080 / 1440, 1920 / 2560) * close.zoom;
    expect(close.cx - 540 / sc).toBeGreaterThanOrEqual(-1e-6); expect(close.cx + 540 / sc).toBeLessThanOrEqual(1440 + 1e-6);
  });
  it('появление/исчезновение графики', () => {
    expect(animK(0.9, { type: 'pop', at: 1, dur: 0.3 }).o).toBe(0);
    expect(animK(1.5, { type: 'pop', at: 1, dur: 0.3 }).o).toBe(1);
    expect(animK(2.1, undefined, { type: 'fade', at: 2, dur: 0.2 }).o).toBeLessThan(1);
  });
  it('слова распределяются по отрезку речи без нахлёста', () => {
    const w = estimateWords('Пишешь одну строку.', 1, 2.5);
    expect(w[0]!.t0).toBe(1); expect(w.at(-1)!.t1).toBeCloseTo(2.5, 2);
    for (let i = 1; i < w.length; i++) expect(w[i]!.t0).toBeCloseTo(w[i - 1]!.t1, 3);
  });
});

describe('R1-P1 смета генерации', () => {
  it('формула выходных токенов совпадает с калькулятором OpenAI', () => {
    expect(outputTokens(1024, 1024, 'low')).toBe(824); // значение по умолчанию на странице калькулятора
    expect(outputTokens(1536, 1024, 'high')).toBe(1372);
  });
});
