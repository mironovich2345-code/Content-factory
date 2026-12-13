import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyFailure, errorExcerpt } from '../src/gptnative/diagnose.js';
import { sceneCodeErrors, typecheckScenes, type SceneCode } from '../src/gptnative/typecheck.js';
import { validateComponent } from '../src/gptnative/validate.js';

/**
 * CF-09.8.2: фикстуры — реальный вывод Remotion из воспроизведения CF-AUDIT-02 (§4.2) и сцены selftest-пакета,
 * который рендерится на VDSina. Не mock-строки.
 */
const fx = (f: string) => readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const BASE = JSON.parse(fx('cf09-selftest-scenes.json')) as SceneCode[];
const mutate = (from: string, to: string): SceneCode[] => BASE.map((s, i) => (i === 0 ? { ...s, component: s.component.replace(from, to) } : s));

describe('CF-09.8.2: выдержка ошибки из реального вывода Remotion', () => {
  it.each([
    ['remotion-react130.log', /Minified React error #130/, /несуществующий компонент/],
    ['remotion-typeerror.log', /TypeError: Cannot read properties of undefined \(reading 'headTilt'\)/, /TypeError/],
  ])('%s: сообщение попадает в выдержку, хвост — нет', (f, msg, hint) => {
    const out = fx(f);
    expect(out.slice(-1800)).not.toMatch(msg); // старое поведение (slice(-1800)) теряло сообщение
    const e = errorExcerpt(out);
    expect(e).toMatch(msg); expect(e).toMatch(hint); expect(e.length).toBeLessThanOrEqual(1800);
    expect(e.indexOf(msg.source.slice(0, 8).replace(/\\/g, ''))).toBeLessThan(400); // сообщение — в начале
  });
  it('классификация: ошибки кода сцены — tsx, а не timeout (строка delayRenderCall есть в стеке)', () => {
    for (const f of ['remotion-react130.log', 'remotion-typeerror.log']) {
      expect(fx(f)).toMatch(/delayRender/);
      expect(classifyFailure(fx(f))).toBe('tsx');
      expect(classifyFailure(errorExcerpt(fx(f)))).toBe('tsx');
    }
  });
  it.each([
    ['A delayRender() "Loading font" was called but not cleared after 28000ms', 'timeout'],
    ['Error: Timeout exceeded rendering frame 12', 'timeout'],
    ['delayRenderCall: null', 'unknown'],
  ])('настоящий таймаут сохраняется: %s → %s', (t, c) => { expect(classifyFailure(t)).toBe(c); });
  it('выдержка короткого вывода — без потерь', () => { expect(errorExcerpt('кратко')).toBe('кратко'); });
});

describe('CF-09.8.2: семантическая проверка кода сцен против API набора', () => {
  it('selftest-пакет (рендерится на VDSina) проходит', () => {
    const r = typecheckScenes(BASE);
    expect(r.available).toBe(true); expect(r.errors).toEqual({}); expect(r.ok).toBe(true);
  }, 30_000);
  it.each([
    ['несуществующий экспорт', "import { Stage,", "import { Character, Stage,", /TS2459.*Character/],
    ['неверная поза', 'pose="point"', 'pose="jump"', /TS2322.*"jump"/],
    ['неверный предмет', 'type="message"', 'type="laptopz"', /TS2820|TS2322/],
    ['неверная локация', 'id="cabinet"', 'id="beach"', /TS2322.*"beach"/],
    ['неверная эмоция', 'emotion="confident"', 'emotion="happyy"', /"happyy"/],
    ['неизвестный пропс компонента', 'facing={1}', 'facing={1} wings', /wings/],
  ])('%s → ошибка с номером строки, AST её пропускает', (_n, from, to, re) => {
    const sc = mutate(from, to);
    expect(sc[0]!.component).toContain(to.split(' ').pop()!.replace(/[{}]/g, '').slice(0, 6));
    expect(validateComponent(sc[0]!.component).ok).toBe(true);
    const r = typecheckScenes(sc);
    expect(r.ok).toBe(false);
    expect(Object.keys(r.errors)).toEqual([sc[0]!.id]);
    expect(r.errors[sc[0]!.id]![0]).toMatch(/^не прошла проверку типов API набора: строка \d+: TS\d+/);
    expect(r.errors[sc[0]!.id]!.join(' ')).toMatch(re);
  }, 30_000);
  it('типовые приёмы GPT не дают ложных срабатываний (неявный any, map, стили, SVG, remotion)', () => {
    const code = `import React from 'react';
import { interpolate, useCurrentFrame } from 'remotion';
import { Stage, Location, Gennady, useScene, lerp, clamp01, PALETTE } from '@cf/kit';
const pts = [1, 2, 3];
export default function Scene() {
  const s = useScene(); const f = useCurrentFrame();
  const o = interpolate(f, [0, 10], [0, 1], { extrapolateRight: 'clamp' });
  const xs = pts.map((p, i) => lerp(0, 100, clamp01(s.t - i)) * p);
  return (<Stage><Location id="openOffice" />
    <svg width={200} height={100} style={{ opacity: o, position: 'absolute' }}>{xs.map((x, i) => <circle key={i} cx={x} cy={50} r={8} fill={PALETTE.ink} />)}</svg>
    <Gennady x={400} y={1300} scale={0.8} emotion="pleased" pose="explain" /></Stage>);
}`;
    expect(validateComponent(code).ok).toBe(true);
    const r = typecheckScenes([{ id: 's9', component: code }]);
    expect(r.errors).toEqual({});
  }, 30_000);
  it('небезопасный код компилятору не передаётся: сначала AST', () => {
    const bad = mutate("import React from 'react';", "import fs from 'fs';");
    const e = sceneCodeErrors(bad, undefined, validateComponent);
    expect(e[bad[0]!.id]![0]).toMatch(/импорт «fs» запрещён/);
  });
  it('без типов React проверка честно помечается недоступной и не блокирует', () => {
    const r = typecheckScenes(BASE, { root: '/nonexistent-root' });
    expect(r.available).toBe(false); expect(r.ok).toBe(true); expect(r.note).toMatch(/пропущена|нет модуля/);
  });
});
