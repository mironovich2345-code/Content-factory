import { describe, expect, it } from 'vitest';
import { buildCharacter } from '../r1/engine/builder.js';
import { Performance, Rig, type ActionsIn } from '../r1/engine/motion.js';
import { resolveCues } from '../r1/engine/scene.js';
import { CharacterSchema, EMOTIONS, type Character } from '../r1/engine/schema.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** R1-P2: переходы поз, касание и возврат предмета, смена эмоций, привязка конца действия к слову. */
const base = buildCharacter(JSON.parse(readFileSync(path.join(__dirname, '../r1/characters/fox.appearance.json'), 'utf8')));
const img = { href: 'p.png', x: -100, y: -400, w: 200, h: 400 };
const ch: Character = CharacterSchema.parse({ ...base, sprites: { mode: 'parametric', poses: { explain: { ...img, gesture: { name: 'explain', hand: 'B' } }, point: img } } });
const props = [{ id: 'laptop', x: 220, y: -150, w: 120, h: 100, draw: 'cup' as const, grip: { x: 0, y: -50 } }, { id: 'cup', x: 180, y: -150, w: 40, h: 50, draw: 'cup' as const, grip: { x: 15, y: -30 } }];
const perf = (actions: ActionsIn['actions']) => new Performance(new Rig(ch), { schema: 'cf-actions/1', start: { x: 0, dir: 1 }, actions }, props);

describe('R1-P2: позы-иллюстрации', () => {
  it('растворение по умолчанию, 0 — смена на склейке; поза поверх позы помнит предыдущую', () => {
    const p = perf([{ do: 'pose', t: 1, name: 'explain', dur: 2 }, { do: 'pose', t: 2, name: 'point', dur: 1, fadeIn: 0, fadeOut: 0 }]);
    expect(p.frame(1.05).pose!.k).toBeGreaterThan(0); expect(p.frame(1.05).pose!.k).toBeLessThan(1);
    expect(p.frame(2).pose).toMatchObject({ name: 'point', k: 1, out: 1, prev: 'explain' });
    expect(p.frame(3.2).pose).toBeUndefined();
  });
  it('поза ведёт жест скелета: рука рига поднимается к позе заранее', () => {
    const p = perf([{ do: 'pose', t: 1, name: 'explain', dur: 1 }]);
    expect(p.frame(0.9).joints.handB!.x).toBeGreaterThan(p.frame(0.4).joints.handB!.x + 5);
  });
});

describe('R1-P2: предметы', () => {
  it('reach: кисть подходит к предмету и возвращается', () => {
    const p = perf([{ do: 'reach', t: 1, prop: 'laptop', dur: 1, hand: 'B' }]);
    const d = (t: number) => Math.hypot(p.frame(t).joints.handB!.x - 220, p.frame(t).joints.handB!.y + 150);
    expect(d(1.5)).toBeLessThan(d(0.5)); expect(d(2.5)).toBeGreaterThan(d(1.5));
  });
  it('putDown: предмет в руке до возврата, затем снова на месте', () => {
    const p = perf([{ do: 'pickUp', t: 1, prop: 'cup', hand: 'B', dur: 1 }, { do: 'putDown', t: 3, prop: 'cup', dur: 1 }]);
    expect(p.isHeld(0.5, 'cup')).toBe(false); expect(p.isHeld(2, 'cup')).toBe(true); expect(p.frame(2).held?.prop).toBe('cup');
    expect(p.isHeld(4.2, 'cup')).toBe(false);
  });
  it('drink: кисть с предметом поднимается к лицу и рисуется поверх головы', () => {
    const p = perf([{ do: 'pickUp', t: 0, prop: 'cup', hand: 'B', dur: 1 }, { do: 'gesture', t: 1.2, name: 'drink', dur: 1.2, hand: 'B' }]);
    expect(p.frame(1.8).joints.handB!.y).toBeLessThan(p.frame(1.1).joints.handB!.y - 20); expect(p.frame(1.8).front).toBe('B');
  });
});

describe('R1-P2: эмоции и привязка к речи', () => {
  it('excited — эмоция схемы; смена головы помнит предыдущую и коротко растворяется', () => {
    expect(EMOTIONS).toContain('excited');
    const p = perf([{ do: 'emote', t: 1, emotion: 'excited', dur: 0.2 }]);
    expect(p.frame(1.01).face).toMatchObject({ emotion: 'excited', prevEmotion: 'neutral' });
    expect(p.frame(1.01).face.emoK).toBeLessThan(1); expect(p.frame(1.1).face.emoK).toBe(1);
  });
  it('until: "@слово" превращается в dur до начала слова', () => {
    const words = [{ w: 'прошу', t0: 1, t1: 1.3 }, { w: 'Она,', t0: 2.5, t1: 2.7 }];
    const out = resolveCues({ shots: [], cast: [{ actions: [{ do: 'pose', t: '@прошу', until: '@она', name: 'x' }] }] }, words, 5) as { cast: { actions: { t: number; dur: number; until?: number }[] }[] };
    expect(out.cast[0]!.actions[0]).toMatchObject({ t: 1, dur: 1.5 }); expect(out.cast[0]!.actions[0]!.until).toBeUndefined();
  });
});
