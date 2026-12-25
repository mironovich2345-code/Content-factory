import { z } from 'zod';
import { DEFAULT_EXPRESSIONS, DEFAULT_VISEMES, EMOTIONS, VISEMES, type BoneId, type Character, type Emotion, type Expression, type MouthShapeT, type Viseme } from './schema.js';

/**
 * R1: движок движения. Вход — персонаж (данные) и сценарий действий (cf-actions/1); выход — поза кадра:
 * мировые повороты костей, положения суставов и параметры лица. Ни одно действие не знает о конкретном персонаже:
 * цели рук и ног задаются в долях длины конечности, обратная кинематика подстраивается под пропорции.
 */
export const GESTURES = ['wave', 'explain', 'point', 'shrug', 'think', 'handsUp', 'drink', 'present'] as const;
export const ActionSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('walk'), t: z.number(), to: z.number(), speed: z.number().positive().default(1) }),
  z.object({ do: z.literal('sit'), t: z.number(), seat: z.object({ x: z.number(), y: z.number() }) }),
  z.object({ do: z.literal('stand'), t: z.number() }),
  z.object({ do: z.literal('gesture'), t: z.number(), name: z.enum(GESTURES), dur: z.number().positive(), hand: z.enum(['A', 'B', 'both']).default('B') }),
  z.object({ do: z.literal('turnHead'), t: z.number(), turn: z.number().min(-1).max(1), tilt: z.number().default(0), dur: z.number().default(0.35) }),
  z.object({ do: z.literal('look'), t: z.number(), x: z.number().min(-1).max(1), y: z.number().min(-1).max(1), dur: z.number().default(0.15) }),
  z.object({ do: z.literal('blink'), t: z.number() }),
  z.object({ do: z.literal('emote'), t: z.number(), emotion: z.enum(EMOTIONS), dur: z.number().default(0.3) }),
  z.object({ do: z.literal('say'), t: z.number(), visemes: z.array(z.object({ t: z.number(), v: z.enum(VISEMES) })) }),
  z.object({ do: z.literal('face'), t: z.number(), dir: z.union([z.literal(1), z.literal(-1)]) }),
  /** Поза из библиотеки спрайтов (путь R): персонаж показывается целой картинкой позы на время dur. */
  /** fadeIn/fadeOut — длительность растворения, с (по умолчанию из персонажа); 0 — смена на монтажной склейке, без растворения. */
  z.object({ do: z.literal('pose'), t: z.number(), name: z.string(), dur: z.number().positive(), fadeIn: z.number().min(0).optional(), fadeOut: z.number().min(0).optional() }),
  z.object({ do: z.literal('pickUp'), t: z.number(), prop: z.string(), hand: z.enum(['A', 'B', 'auto']).default('auto'), dur: z.number().default(1.4) }),
  /** Вернуть взятый предмет на его место: рука несёт его обратно и отпускает. */
  z.object({ do: z.literal('putDown'), t: z.number(), prop: z.string(), dur: z.number().default(1.1) }),
  /** Коснуться предмета (открыть ноутбук, нажать кнопку лампы): рука тянется к точке предмета и возвращается. */
  z.object({ do: z.literal('reach'), t: z.number(), prop: z.string(), hand: z.enum(['A', 'B', 'auto']).default('auto'), dur: z.number().default(1.0), at: z.enum(['top', 'grip', 'front']).default('top') }),
]);
export type Action = z.infer<typeof ActionSchema>;
export interface Prop { id: string; x: number; y: number; w: number; h: number; draw: 'cup' | 'book' | 'ball' | 'phone'; grip?: V }
export const ActionsSchema = z.object({ schema: z.literal('cf-actions/1'), start: z.object({ x: z.number(), dir: z.union([z.literal(1), z.literal(-1)]).default(1) }), actions: z.array(ActionSchema) });
export type Actions = z.infer<typeof ActionsSchema>;
/** Входной формат (значения по умолчанию можно опускать). */
export type ActionsIn = z.input<typeof ActionsSchema>;

type V = { x: number; y: number };
export interface FaceState { turn: number; tilt: number; gazeX: number; gazeY: number; blink: number; mouth: MouthShapeT; expr: Expression; emotion: Emotion; viseme: Viseme; prevEmotion: Emotion; emoK: number }
export interface Frame {
  /** Положение корня (таз) в пикселях сцены относительно пола, направление (зеркало). */
  x: number; dir: 1 | -1;
  /** Мировой поворот костей относительно покоя, градусы; суставы в координатах персонажа (до зеркала). */
  rot: Partial<Record<BoneId, number>>;
  joints: Partial<Record<BoneId, V>>;
  /** Сдвиг корня в координатах персонажа (подъём/опускание таза). */
  rootOffset: V;
  face: FaceState;
  /** Предметы: где нарисовать (в координатах сцены) и кто держит. */
  held?: { prop: string; at: V; angle: number; hand: 'A' | 'B' };
  /** Рука перед лицом (пьёт): кисть и предплечье этой руки рисуются поверх головы. */
  front?: 'A' | 'B';
  /** Активная поза-спрайт: k — появление (0..1), out — остаток до конца (1 → 0 на выходе), since — секунды с начала. */
  pose?: { name: string; k: number; out: number; since: number; prev?: string };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (t: number) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const deg = (r: number) => r * 180 / Math.PI;
const ang = (p: V) => Math.atan2(p.y, p.x);
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y });
const len = (a: V) => Math.hypot(a.x, a.y);
const rotP = (p: V, c: V, d: number): V => { const r = d * Math.PI / 180; const x = p.x - c.x; const y = p.y - c.y; return { x: c.x + x * Math.cos(r) - y * Math.sin(r), y: c.y + x * Math.sin(r) + y * Math.cos(r) }; };
/** Детерминированный «шум» для моргания и микродвижений. */
const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };

/** Двухзвенная обратная кинематика: из корня s к цели t, длины a и b, знак изгиба bend. Возвращает средний сустав и конец. */
export function ik2(s: V, t: V, a: number, b: number, bend: 1 | -1): { mid: V; end: V } {
  let d = sub(t, s); let dl = len(d);
  const max = (a + b) * 0.999; const min = Math.abs(a - b) * 1.001 + 1e-3;
  if (dl > max) { d = { x: d.x / dl * max, y: d.y / dl * max }; dl = max; }
  if (dl < min) { const k = dl < 1e-6 ? 0 : min / dl; d = dl < 1e-6 ? { x: 0, y: min } : { x: d.x * k, y: d.y * k }; dl = min; }
  const cosA = clamp((a * a + dl * dl - b * b) / (2 * a * dl), -1, 1);
  const base = ang(d); const A = Math.acos(cosA) * bend;
  const mid = { x: s.x + Math.cos(base + A) * a, y: s.y + Math.sin(base + A) * a };
  return { mid, end: add(s, d) };
}

export class Rig {
  readonly bone: Record<string, Character['bones'][number]>;
  readonly armLen: number; readonly legLen: number; readonly upper: number; readonly fore: number; readonly thigh: number; readonly shin: number;
  constructor(readonly c: Character) {
    this.bone = Object.fromEntries(c.bones.map((b) => [b.id, b]));
    const L = (id: BoneId) => len(sub(this.bone[id]!.tip, this.bone[id]!.joint));
    this.upper = L('upperArmB'); this.fore = L('forearmB'); this.thigh = L('thighB'); this.shin = L('shinB');
    this.armLen = this.upper + this.fore; this.legLen = this.thigh + this.shin;
  }
  restDir(id: BoneId): number { const b = this.bone[id]!; return ang(sub(b.tip, b.joint)); }
  /** Мировой угол кости из её мирового направления. */
  deltaFor(id: BoneId, worldDir: number): number { let d = deg(worldDir - this.restDir(id)); while (d > 180) d -= 360; while (d < -180) d += 360; return d; }
}

/** Набор действий, развёрнутый во времени. */
export class Performance {
  private readonly acts: Action[];
  readonly script: Actions;
  constructor(readonly rig: Rig, script: ActionsIn, readonly props: Prop[] = []) {
    this.script = ActionsSchema.parse(script); this.acts = [...this.script.actions].sort((a, b) => a.t - b.t);
    // hand: 'auto' — берёт ближняя к предмету рука (рука B на стороне +x персонажа), чтобы рука не шла через корпус
    this.acts = this.acts.map((a) => {
      if ((a.do !== 'pickUp' && a.do !== 'reach') || a.hand !== 'auto') return a;
      const p = this.props.find((x) => x.id === a.prop); const loc = this.locomotion(a.t);
      return { ...a, hand: p && (p.x - loc.x) * loc.dir < 0 ? 'A' as const : 'B' as const };
    });
    // иллюстрированная поза ведёт за собой жест скелета (данные персонажа: sprites.poses.<имя>.gesture):
    // руки рига заранее идут к позе и плавно опускаются после неё — переход без скачка
    const extra: Action[] = [];
    for (const a of this.acts) {
      if (a.do !== 'pose') continue; const g = rig.c.sprites?.poses?.[a.name]?.gesture;
      if (g && (GESTURES as readonly string[]).includes(g.name)) extra.push({ do: 'gesture', t: Math.max(0, a.t - 0.32), name: g.name as (typeof GESTURES)[number], dur: a.dur + 0.64, hand: g.hand });
    }
    if (extra.length) this.acts = [...this.acts, ...extra].sort((a, b) => a.t - b.t);
  }

  /** Положение и режим (стоит/идёт/сидит) в момент t. */
  private locomotion(t: number): { x: number; dir: 1 | -1; walkPhase: number; walking: number; sit: number; seat?: V } {
    let x = this.script.start.x; let dir = this.script.start.dir as 1 | -1; let walking = 0; let phase = 0; let sit = 0; let seat: V | undefined;
    const stepLen = this.rig.legLen * this.rig.c.motion.stride * 2; // длина полного цикла (два шага), px персонажа
    for (const a of this.acts) {
      if (a.t > t) break;
      if (a.do === 'face') dir = a.dir;
      if (a.do === 'walk') {
        const dist = a.to - x; const speed = this.rig.legLen * 1.35 * a.speed; const dur = Math.abs(dist) / speed;
        const k = clamp((t - a.t) / Math.max(dur, 1e-3), 0, 1);
        if (Math.abs(dist) > 1) dir = dist > 0 ? 1 : -1;
        const travelled = Math.abs(dist) * k;
        if (k < 1) { walking = Math.min(1, (t - a.t) / 0.2, (dur - (t - a.t)) / 0.2 + 0.0001); phase = travelled / stepLen; }
        x = x + dist * k;
      }
      if (a.do === 'sit') { sit = ease((t - a.t) / 0.7); seat = a.seat; }
      if (a.do === 'stand') { sit = 1 - ease((t - a.t) / 0.6); }
    }
    return { x, dir, walkPhase: phase, walking: clamp(walking, 0, 1), sit, ...(seat ? { seat } : {}) };
  }

  private emotion(t: number): Expression {
    const base = (e: Emotion) => ({ ...ZERO, ...(this.rig.c.expressions?.[e] ?? DEFAULT_EXPRESSIONS[e]) }) as Expression;
    let cur = base('neutral'); let prev = cur; let since = -99; let dur = 0.3;
    for (const a of this.acts) { if (a.t > t) break; if (a.do === 'emote') { prev = mix(prev, cur, ease((a.t - since) / dur)); cur = base(a.emotion); since = a.t; dur = a.dur; } }
    return mix(prev, cur, ease((t - since) / dur));
  }

  private keyed<K extends 'turnHead' | 'look'>(t: number, kind: K, get: (a: Extract<Action, { do: K }>) => number[], init: number[]): number[] {
    let prev = init; let cur = init; let since = -99; let dur = 0.3;
    for (const a of this.acts) { if (a.t > t) break; if (a.do === kind) { const p = lerpArr(prev, cur, ease((a.t - since) / dur)); prev = p; cur = get(a as Extract<Action, { do: K }>); since = a.t; dur = (a as { dur: number }).dur; } }
    return lerpArr(prev, cur, ease((t - since) / dur));
  }

  private emotionName(t: number): { e: Emotion; prev: Emotion; k: number } {
    let e: Emotion = 'neutral'; let prev: Emotion = 'neutral'; let since = -99; let dur = 0.3;
    for (const a of this.acts) { if (a.t > t) break; if (a.do === 'emote') { prev = e; e = a.emotion; since = a.t; dur = a.dur; } }
    // смена рисованных голов — растворение в 1–2 кадра: дольше видно «двоение» глаз
    return { e, prev, k: clamp((t - since) / Math.min(0.05, Math.max(0.03, dur)), 0, 1) };
  }
  private visemeAt(t: number): Viseme { let v: Viseme = 'X'; for (const a of this.acts) { if (a.do !== 'say' || a.t > t) continue; for (const k of a.visemes) if (a.t + k.t <= t) v = k.v; } return v; }
  private poseAt(t: number): Frame['pose'] {
    const live = this.acts.filter((x): x is Extract<Action, { do: 'pose' }> => x.do === 'pose' && t >= x.t && t < x.t + x.dur);
    const a = live.at(-1); if (!a) return undefined; const def = this.rig.c.sprites?.poses?.[a.name]?.fade ?? 0.1;
    const fi = a.fadeIn ?? def; const fo = a.fadeOut ?? def;
    // поза поверх ещё не закончившейся позы — переход поза → поза (под новой — предыдущая, а не скелет)
    const prev = live.length > 1 ? live.at(-2)!.name : undefined;
    return { name: a.name, k: fi > 0 ? clamp((t - a.t) / fi, 0, 1) : 1, out: fo > 0 ? clamp((a.t + a.dur - t) / fo, 0, 1) : 1, since: t - a.t, ...(prev ? { prev } : {}) };
  }

  private mouth(t: number): MouthShapeT {
    const vis = { ...DEFAULT_VISEMES, ...(this.rig.c.visemes ?? {}) } as Record<Viseme, MouthShapeT>;
    let v: Viseme = 'X'; let pv: Viseme = 'X'; let at = -99;
    for (const a of this.acts) {
      if (a.do !== 'say' || a.t > t) continue;
      for (const k of a.visemes) { const tt = a.t + k.t; if (tt <= t) { pv = v; v = k.v; at = tt; } }
    }
    const k = ease((t - at) / 0.06);
    const A = vis[pv]; const B = vis[v];
    return { open: lerp(A.open, B.open, k), wide: lerp(A.wide, B.wide, k), round: lerp(A.round, B.round, k), teeth: k > 0.5 ? B.teeth : A.teeth, tongue: k > 0.5 ? B.tongue : A.tongue };
  }

  private blink(t: number): number {
    let b = 0;
    // автоматическое моргание: каждые 2.5–5 с, 0.16 с
    let s = 0.7; let i = 0;
    while (s < t + 0.2 && i < 400) { const d = t - s; if (d >= 0 && d < 0.16) b = Math.max(b, Math.sin((d / 0.16) * Math.PI)); s += 2.5 + hash(++i) * 2.5; }
    for (const a of this.acts) if (a.do === 'blink') { const d = t - a.t; if (d >= 0 && d < 0.18) b = Math.max(b, Math.sin((d / 0.18) * Math.PI)); }
    return b;
  }

  /** Цели кистей относительно плеча (доли длины руки) для жестов; x — «вперёд» (в сторону взгляда), y — вниз. */
  private gestureTargets(t: number): { A?: V; B?: V; shoulders: number; weight: number; name?: string } {
    let res: { A?: V; B?: V; shoulders: number; weight: number; name?: string } = { shoulders: 0, weight: 0 };
    for (const a of this.acts) {
      if (a.do !== 'gesture' || t < a.t || t > a.t + a.dur) continue;
      const u = t - a.t; const w = Math.min(ease(u / 0.35), ease((a.dur - u) / 0.35));
      const osc = Math.sin(u * Math.PI * 2 * 2.2);
      let tgt: V; let sh = 0;
      switch (a.name) {
        case 'wave': tgt = { x: 0.55 + osc * 0.18, y: -0.75 }; break;
        case 'explain': tgt = { x: 0.62 + Math.sin(u * 5) * 0.1, y: 0.1 + Math.sin(u * 3.3) * 0.12 }; break;
        case 'point': tgt = { x: 0.97, y: -0.12 }; break;
        // кисти в стороны ладонями вверх, но плечо не выше угла покоя (A-поза): иначе в подмышке открывается клин слоя
        case 'shrug': tgt = { x: 0.5, y: 0.46 }; sh = 0.7; break;
        case 'think': tgt = { x: 0.05, y: -0.42 }; break;
        case 'handsUp': tgt = { x: 0.35, y: -0.92 }; sh = 0.2; break;
        case 'present': tgt = { x: 0.8, y: 0.0 + Math.sin(u * 2.4) * 0.04 }; break;
        case 'drink': tgt = this.mouthTarget(); break;
      }
      const hands = a.name === 'drink' ? [a.hand === 'A' ? 'A' : 'B'] : a.hand === 'both' || a.name === 'shrug' || a.name === 'handsUp' ? ['A', 'B'] : [a.hand];
      res = { ...res, shoulders: sh * w, weight: w, name: a.name };
      for (const h of hands) (res as Record<string, unknown>)[h] = tgt!;
    }
    return res;
  }

  /** Цель кисти «к губам» (доли руки от плеча B): из положения рта персонажа (данные), предмет в кисти — у рта. */
  private mouthTarget(): V {
    const c = this.rig.c; const H = c.proportions.height; const L = this.rig.armLen; const sh = this.rig.bone['upperArmB']!.joint;
    const m = c.sprites?.mouth ?? { x: c.face.center.x, y: this.rig.bone['head']!.joint.y + c.face.mouth.y };
    return { x: (m.x + H * 0.05 - sh.x) / L, y: (m.y + H * 0.05 - sh.y) / L };
  }

  frame(t: number): Frame {
    const r = this.rig; const c = r.c; const B = r.bone;
    const loc = this.locomotion(t);
    const e = this.emotion(t);
    const [turnK = 0, tilt = 0] = this.keyed(t, 'turnHead', (a) => [a.turn, a.tilt], [0, 0]);
    const [gx = 0, gy = 0] = this.keyed(t, 'look', (a) => [a.x, a.y], [0, 0]);
    const H = c.proportions.height;
    const rot: Partial<Record<BoneId, number>> = {}; const joints: Partial<Record<BoneId, V>> = {};
    // --- таз и позвоночник
    const breath = Math.sin(t * Math.PI * 2 / 3.2);
    const ph = loc.walkPhase * Math.PI * 2;
    const bob = -Math.abs(Math.sin(ph)) * c.motion.bounce * H * loc.walking + (1 - loc.walking) * breath * H * 0.003;
    const hip0 = B['root']!.joint;
    const idle = (1 - loc.walking) * (1 - loc.sit); // перенос веса стоя: таз чуть качается, корпус отвечает
    let pelvis: V = { x: hip0.x + Math.sin(t * 0.83) * H * 0.0035 * idle, y: hip0.y + bob + H * 0.004 * loc.walking };
    const seatLocal = loc.seat ? { x: 0, y: loc.seat.y } : { x: 0, y: hip0.y * 0.45 };
    if (loc.sit > 0) pelvis = { x: lerp(pelvis.x, seatLocal.x, loc.sit), y: lerp(pelvis.y, seatLocal.y, loc.sit) };
    rot.root = 0;
    const lean = e.lean + loc.walking * 4 + loc.sit * -4;
    rot.spine = lean + breath * 0.6 + Math.sin(t * 0.83 + 0.9) * 0.7 * idle;
    const rootOff = sub(pelvis, hip0);
    joints.root = pelvis; joints.spine = pelvis;
    const spineM = (p: V) => rotP(add(p, rootOff), pelvis, rot.spine!);
    // --- голова
    const g = this.gestureTargets(t);
    const shrug = g.shoulders + e.shoulders * 0.6;
    rot.head = rot.spine! * 0.3 + tilt + e.headTilt + Math.sin(t * 1.3) * 0.8 + (g.name === 'think' ? -6 * g.weight : 0);
    joints.head = spineM(B['head']!.joint);
    // --- руки
    const forward = 1; // все цели — в локальной системе «лицом вправо»; зеркало применяет рендер
    const armSide = (s: 'A' | 'B') => (s === 'A' ? -1 : 1);
    for (const s of ['A', 'B'] as const) {
      const sh0 = B[`upperArm${s}`]!.joint;
      const sh = add(spineM(sh0), { x: 0, y: -shrug * H * 0.03 });
      joints[`upperArm${s}`] = sh;
      const k = armSide(s); const L = r.armLen;
      // расслабленная рука, качание при ходьбе, руки на коленях сидя
      const swing = Math.sin(ph + (s === 'A' ? 0 : Math.PI)) * c.motion.armSwing * loc.walking;
      let tgt: V = add(sh, { x: k * L * 0.07 + swing * L * forward, y: L * 0.975 });
      if (loc.sit > 0) tgt = { x: lerp(tgt.x, sh.x + k * L * 0.12 + L * 0.35, loc.sit), y: lerp(tgt.y, sh.y + L * 0.78, loc.sit) };
      const gt = g.name === 'drink' ? undefined : g[s];
      if (gt) { const gw = add(sh, { x: (s === 'B' ? gt.x : -gt.x * 0.9) * L * (s === 'A' && g.name !== 'shrug' && g.name !== 'handsUp' ? 1 : 1), y: gt.y * L }); tgt = { x: lerp(tgt.x, s === 'A' ? sh.x - Math.abs(gw.x - sh.x) : gw.x, g.weight), y: lerp(tgt.y, gw.y, g.weight) }; }
      const pk = this.pickTarget(t, s, sh);
      if (pk) tgt = { x: lerp(tgt.x, pk.at.x, pk.w), y: lerp(tgt.y, pk.at.y, pk.w) };
      const rc = this.reachTarget(t, s);
      if (rc) tgt = { x: lerp(tgt.x, rc.at.x, rc.w), y: lerp(tgt.y, rc.at.y, rc.w) };
      if (g.name === 'drink' && g[s]) { const d = add(spineM(B[`upperArm${s}`]!.joint), { x: g[s]!.x * L, y: g[s]!.y * L }); tgt = { x: lerp(tgt.x, d.x, g.weight), y: lerp(tgt.y, d.y, g.weight) }; }
      const bend: 1 | -1 = s === 'B' ? -1 : 1; // локти наружу
      const { mid, end } = ik2(sh, tgt, r.upper, r.fore, bend);
      rot[`upperArm${s}`] = r.deltaFor(`upperArm${s}`, ang(sub(mid, sh)));
      rot[`forearm${s}`] = r.deltaFor(`forearm${s}`, ang(sub(end, mid)));
      rot[`hand${s}`] = rot[`forearm${s}`]! * 0.6;
      joints[`forearm${s}`] = mid; joints[`hand${s}`] = end;
    }
    // --- ноги
    for (const s of ['A', 'B'] as const) {
      const hp0 = B[`thigh${s}`]!.joint; const an0 = B[`foot${s}`]!.joint;
      const hp = add(hp0, rootOff);
      joints[`thigh${s}`] = hp;
      const off = s === 'A' ? 0 : Math.PI;
      const p = ph + off;
      // стопа: опора (скользит назад вместе с землёй) / перенос (поднимается и выносится вперёд)
      const cyc = ((p / (Math.PI * 2)) % 1 + 1) % 1;
      const stride = r.legLen * c.motion.stride;
      let fx: number; let fy: number;
      if (cyc < 0.5) { fx = lerp(stride * 0.5, -stride * 0.5, cyc / 0.5); fy = 0; } else { const u = (cyc - 0.5) / 0.5; fx = lerp(-stride * 0.5, stride * 0.5, ease(u)); fy = -Math.sin(u * Math.PI) * r.legLen * 0.16; }
      let foot: V = { x: an0.x + fx * loc.walking, y: an0.y + fy * loc.walking };
      if (loc.sit > 0) foot = { x: lerp(foot.x, hp.x + r.thigh * 0.95, loc.sit), y: lerp(foot.y, an0.y, loc.sit) };
      const bend: 1 | -1 = -1; // колени вперёд (в сторону взгляда)
      const { mid, end } = ik2(hp, foot, r.thigh, r.shin, bend);
      rot[`thigh${s}`] = r.deltaFor(`thigh${s}`, ang(sub(mid, hp)));
      rot[`shin${s}`] = r.deltaFor(`shin${s}`, ang(sub(end, mid)));
      rot[`foot${s}`] = loc.walking * (cyc >= 0.5 ? -10 * Math.sin(((cyc - 0.5) / 0.5) * Math.PI) : 0);
      joints[`shin${s}`] = mid; joints[`foot${s}`] = end;
    }
    // --- хвост: запаздывающая волна
    if (c.abilities.tail) {
      const sway = c.motion.tailSway;
      let acc = 0;
      (['tail1', 'tail2', 'tail3'] as const).forEach((id, i) => { acc += Math.sin(t * 2.6 - i * 0.7) * sway * (0.5 + i * 0.35) + loc.walking * 6; rot[id] = acc; });
    }
    const mouth = this.mouth(t); const en = this.emotionName(t);
    const held = this.held(t, joints); const pose = this.poseAt(t);
    const turn = clamp(turnK + loc.walking * 0.55 * (1 - Math.abs(turnK)), -1, 1);
    return {
      x: loc.x, dir: loc.dir, rot, joints, rootOffset: rootOff,
      face: { turn, tilt, gazeX: clamp(gx + turn * 0.25, -1, 1), gazeY: gy, blink: this.blink(t), mouth: { ...mouth, open: clamp(mouth.open + e.mouthOpen, 0, 1), wide: mouth.wide + e.mouthWide }, expr: e, emotion: en.e, prevEmotion: en.prev, emoK: en.k, viseme: this.visemeAt(t) },
      ...(held ? { held } : {}),
      ...(pose ? { pose } : {}),
      ...(g.name === 'drink' && g.weight > 0.25 ? { front: (g.A ? 'A' : 'B') as 'A' | 'B' } : {}),
    };
  }

  /** Где предмет в координатах персонажа (на момент t0). */
  private propLocal(p: Prop, t0: number, at: 'top' | 'grip' | 'front' = 'grip'): V {
    const loc = this.locomotion(t0); const g = p.grip ?? { x: 0, y: -p.h * 0.5 };
    const base: V = { x: (p.x - loc.x) * loc.dir, y: p.y };
    if (at === 'top') return { x: base.x - Math.sign(base.x || 1) * p.w * 0.18, y: base.y - p.h * 0.92 };
    if (at === 'front') return { x: base.x - Math.sign(base.x || 1) * p.w * 0.3, y: base.y - p.h * 0.35 };
    return { x: base.x + g.x * loc.dir, y: base.y + g.y };
  }

  /** Захват предмета: рука тянется к предмету, несёт его у груди; putDown — несёт обратно и отпускает. */
  private pickTarget(t: number, s: 'A' | 'B', sh: V): { at: V; w: number } | undefined {
    const a = [...this.acts].reverse().find((x): x is Extract<Action, { do: 'pickUp' }> => x.do === 'pickUp' && x.hand === s && t >= x.t);
    if (!a) return undefined;
    const p = this.props.find((x) => x.id === a.prop); if (!p) return undefined;
    const local = this.propLocal(p, a.t);
    const u = t - a.t; const reach = ease(u / (a.dur * 0.45));
    const hold = add(sh, { x: this.rig.armLen * 0.45, y: this.rig.armLen * 0.45 });
    const pd = this.acts.find((x): x is Extract<Action, { do: 'putDown' }> => x.do === 'putDown' && x.prop === a.prop && x.t >= a.t);
    if (pd && t >= pd.t) {
      const v = t - pd.t; const k1 = ease(v / (pd.dur * 0.5)); const k2 = ease((v - pd.dur * 0.5) / (pd.dur * 0.5));
      return { at: { x: lerp(hold.x, local.x, k1), y: lerp(hold.y, local.y, k1) }, w: 1 - k2 };
    }
    if (u < a.dur * 0.5) return { at: local, w: reach };
    return { at: { x: lerp(local.x, hold.x, ease((u - a.dur * 0.5) / (a.dur * 0.5))), y: lerp(local.y, hold.y, ease((u - a.dur * 0.5) / (a.dur * 0.5))) }, w: 1 };
  }

  /** Касание предмета: подвод руки (40 %), удержание (20 %), возврат (40 %). */
  private reachTarget(t: number, s: 'A' | 'B'): { at: V; w: number } | undefined {
    const a = this.acts.find((x): x is Extract<Action, { do: 'reach' }> => x.do === 'reach' && x.hand === s && t >= x.t && t <= x.t + x.dur);
    if (!a) return undefined; const p = this.props.find((x) => x.id === a.prop); if (!p) return undefined;
    const u = (t - a.t) / a.dur; const w = u < 0.4 ? ease(u / 0.4) : u < 0.6 ? 1 : 1 - ease((u - 0.6) / 0.4);
    return { at: this.propLocal(p, a.t, a.at), w };
  }

  private heldAct(t: number, prop?: string): Extract<Action, { do: 'pickUp' }> | undefined {
    return [...this.acts].reverse().find((x): x is Extract<Action, { do: 'pickUp' }> => {
      if (x.do !== 'pickUp' || (prop && x.prop !== prop) || t < x.t + x.dur * 0.45) return false;
      const pd = this.acts.find((y): y is Extract<Action, { do: 'putDown' }> => y.do === 'putDown' && y.prop === x.prop && y.t >= x.t);
      return !pd || t < pd.t + pd.dur * 0.5;
    });
  }

  private held(t: number, joints: Partial<Record<BoneId, V>>): Frame['held'] {
    const a = this.heldAct(t); if (!a) return undefined;
    const hnd = joints[a.hand === 'A' ? 'handA' : 'handB']; if (!hnd) return undefined;
    return { prop: a.prop, at: add(hnd, { x: 0, y: this.rig.c.proportions.height * 0.035 }), angle: 0, hand: a.hand === 'A' ? 'A' : 'B' };
  }

  /** Захвачен ли предмет (тогда его не рисуют на исходном месте). */
  isHeld(t: number, prop: string): boolean { return !!this.heldAct(t, prop); }
}

const ZERO: Expression = { browY: 0, browTilt: 0, lidTop: 0, lidBottom: 0, pupil: 1, mouthCurve: 0, mouthOpen: 0, mouthWide: 0, headTilt: 0, headNod: 0, shoulders: 0, lean: 0, blush: 0 };
function mix(a: Expression, b: Expression, k: number): Expression { const o = { ...a }; for (const key of Object.keys(ZERO) as (keyof Expression)[]) o[key] = lerp(a[key] ?? ZERO[key], b[key] ?? ZERO[key], k); return o; }
const lerpArr = (a: number[], b: number[], k: number) => a.map((x, i) => lerp(x, b[i]!, k));

/** Мировая матрица кости: покой → кадр (FK). Возвращает функцию преобразования точки и угол. */
export function boneMatrices(r: Rig, f: Frame): Record<string, { a: number; b: number; c: number; d: number; e: number; f: number }> {
  const out: Record<string, { a: number; b: number; c: number; d: number; e: number; f: number }> = {};
  const order = r.c.bones; // родители объявлены раньше детей
  const world: Record<string, V> = {};
  for (const b of order) {
    const rotDeg = (f.rot[b.id] ?? (b.parent ? (f.rot[b.parent] ?? 0) : 0)) + (b.id === 'head' ? f.face.expr.headNod * 0 : 0);
    let j: V;
    const forced = f.joints[b.id];
    if (forced) j = forced;
    else if (b.parent && out[b.parent]) { const m = out[b.parent]!; j = { x: m.a * b.joint.x + m.c * b.joint.y + m.e, y: m.b * b.joint.x + m.d * b.joint.y + m.f }; }
    else j = add(b.joint, f.rootOffset);
    world[b.id] = j;
    const rr = rotDeg * Math.PI / 180; const cs = Math.cos(rr); const sn = Math.sin(rr);
    // M = T(j) · R · T(−joint)
    out[b.id] = { a: cs, b: sn, c: -sn, d: cs, e: j.x - (cs * b.joint.x - sn * b.joint.y), f: j.y - (sn * b.joint.x + cs * b.joint.y) };
  }
  return out;
}
