import { it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from '../r2/qc/report.js';
import { preflight } from '../r2/mg/preflight.js';

const probe = (name: string) => 'r2/stress/probes/' + name + '.json';
const read = (name: string) => JSON.parse(readFileSync(probe(name), 'utf8'));
const out = () => mkdtempSync(join(tmpdir(), 'fix03-'));
for (const name of ['padding', 'wide'])
  it(
    'QC rejects ' + name,
    () => {
      const result = check({ scene: probe(name), out: out() });
      expect(result.status).toBe('FAIL');
      expect(result.issues).toContainEqual(
        expect.objectContaining({ severity: 'FAIL', code: 'TEXT_CLIPPED', id: read(name).items[0].id }),
      );
    },
    60000,
  );
it('rejects focus inside drag before render', () => {
  expect(() => preflight(read('focus-drag'))).toThrow(/Invisible drag source/);
});
it('checks non-linear extrema between frames and allows partial focus', () => {
  const raw = read('focus-drag');
  const focus = raw.motion.events[0];
  Object.assign(focus, { t: 2.65, dur: 1.2, ease: 'out' });
  expect(() => preflight(raw)).toThrow(/Invisible drag source/);
  focus.strength = 0.6;
  expect(() => preflight(raw)).not.toThrow();
});
it('measures actual room after icons and padding for prices, percentages and IDs', () => {
  const dir = out(),
    scene = join(dir, 'scene.json');
  const items = ['7', '70', '999 ₽', '99%', 'SKU-2026-123456789', 'Цена', '100 %'].map((text, i) => ({
    ...read('padding').items[0],
    id: 'field' + i,
    x: 100,
    y: 100 + i * 210,
    text,
    w: i === 5 ? 280 : i === 6 ? 400 : 80,
    h: 150,
    kind: i === 5 ? 'card' : 'button',
  }));
  writeFileSync(scene, JSON.stringify({ duration: 3, items }));
  const result = check({ scene, out: dir });
  expect(
    result.issues
      .filter((i) => i.code === 'TEXT_CLIPPED')
      .map((i) => i.id)
      .sort(),
  ).toEqual(['field1', 'field2', 'field3', 'field4', 'field5']);
}, 60000);
