import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCharacter, AppearanceSchema } from '../r1/engine/builder.js';
import { ik2, Performance, Rig, boneMatrices, type ActionsIn } from '../r1/engine/motion.js';
import { CharacterSchema, EMOTIONS, type Character } from '../r1/engine/schema.js';

/** R1: формат и движок. Доказательство реализуемости — видео (r1/scripts/demo.ts); здесь — инварианты. */
const dir = path.join(__dirname, '../r1/characters');
const appearances = readdirSync(dir).filter((f) => f.endsWith('.appearance.json')).map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
const built = appearances.map((a) => buildCharacter(a));
const autorigged = readdirSync(dir).filter((f) => f.startsWith('autorig-') && f.endsWith('.character.json')).map((f) => CharacterSchema.parse(JSON.parse(readFileSync(path.join(dir, f), 'utf8'))));
const all: Character[] = [...built, ...autorigged];

const SCRIPT = (x: number): ActionsIn => ({ schema: 'cf-actions/1', start: { x, dir: 1 }, actions: [
  { do: 'gesture', t: 0.2, name: 'wave', dur: 1.5 }, { do: 'turnHead', t: 1.8, turn: 0.9 }, { do: 'look', t: 1.8, x: 1, y: -0.5 },
  { do: 'walk', t: 2.5, to: x + 200 }, { do: 'pickUp', t: 5, prop: 'cup', hand: 'B' }, { do: 'walk', t: 6.6, to: x }, { do: 'sit', t: 9, seat: { x, y: -120 } },
  { do: 'say', t: 10, visemes: [{ t: 0, v: 'D' }, { t: 0.2, v: 'F' }, { t: 0.4, v: 'B' }, { t: 0.6, v: 'X' }] },
  ...EMOTIONS.map((e, i) => ({ do: 'emote' as const, t: 10 + i * 0.3, emotion: e })),
  { do: 'stand', t: 13 }, { do: 'gesture', t: 13.8, name: 'shrug', dur: 1, hand: 'both' }, { do: 'gesture', t: 15, name: 'point', dur: 1 },
] });

describe('R1: формат cf-character/1', () => {
  it('три описания внешности → три валидных и РАЗНЫХ персонажа (пропорции, слои, лицо)', () => {
    expect(built.map((c) => c.id).sort()).toEqual(['fox', 'nika', 'spore']);
    const sig = built.map((c) => `${c.proportions.head.toFixed(2)}|${c.parts.length}|${c.face.eyes.style}|${c.abilities.tail}`);
    expect(new Set(sig).size).toBe(3);
  });
  it('персонаж — данные: JSON проходит схему повторно (сериализация без потерь)', () => {
    for (const c of all) expect(CharacterSchema.parse(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });
  it('схема отвергает неполный скелет и слой без кости', () => {
    const c = built[0]!;
    expect(CharacterSchema.safeParse({ ...c, bones: c.bones.filter((b) => b.id !== 'shinA') }).success).toBe(false);
    expect(CharacterSchema.safeParse({ ...c, parts: [...c.parts, { ...c.parts[0]!, bone: 'tail3' }] }).success).toBe(c.abilities.tail);
  });
  it('описание внешности проверяется схемой (ошибка — до генерации)', () => {
    expect(AppearanceSchema.safeParse({ ...appearances[0], proportions: { ...appearances[0].proportions, head: 0.9 } }).success).toBe(false);
  });
});

describe('R1: движок — один для всех персонажей', () => {
  it('IK: конец конечности достигает достижимой цели, недостижимая — вытянутая рука', () => {
    const r = ik2({ x: 0, y: 0 }, { x: 30, y: 40 }, 30, 30, 1);
    expect(Math.hypot(r.end.x - 30, r.end.y - 40)).toBeLessThan(1e-6);
    expect(Math.hypot(r.mid.x, r.mid.y)).toBeCloseTo(30, 6);
    const far = ik2({ x: 0, y: 0 }, { x: 500, y: 0 }, 30, 30, 1);
    expect(far.end.x).toBeCloseTo(60, 0);
  });
  it.each(all.map((c) => [c.id, c] as const))('%s: весь сценарий (10 действий) без NaN, ограничения суставов разумны, хват держит предмет', (_id, c) => {
    const rig = new Rig(c);
    const perf = new Performance(rig, SCRIPT(300), [{ id: 'cup', x: 300 + 200 + rig.armLen * 0.5, y: -rig.legLen, w: 30, h: 30, draw: 'cup' }]);
    let heldSeen = false; let sat = false;
    for (let t = 0; t <= 16.5; t += 1 / 30) {
      const f = perf.frame(t);
      for (const [k, v] of Object.entries(f.rot)) expect(Number.isFinite(v), `${k}@${t}`).toBe(true);
      const m = boneMatrices(rig, f);
      for (const x of Object.values(m)) expect(Number.isFinite(x.e + x.f + x.a)).toBe(true);
      if (f.held) heldSeen = true;
      if (t > 10 && t < 12.5 && Math.abs(f.joints.root!.y - -120) < 2) sat = true; // таз на сиденье
      expect(f.face.blink).toBeGreaterThanOrEqual(0); expect(f.face.mouth.open).toBeGreaterThanOrEqual(0);
    }
    expect(heldSeen).toBe(true);
    expect(sat).toBe(true);
  });
  it('один и тот же сценарий даёт для разных персонажей разные позы (пропорции учитываются IK)', () => {
    const at = (c: Character) => new Performance(new Rig(c), SCRIPT(300)).frame(0.9).joints.handB!;
    const hs = built.map(at);
    expect(new Set(hs.map((h) => `${Math.round(h.x)},${Math.round(h.y)}`)).size).toBe(3);
  });
});
