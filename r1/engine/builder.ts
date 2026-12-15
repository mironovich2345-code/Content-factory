import { z } from 'zod';
import { CharacterSchema, DEFAULT_VISEMES, type Bone, type BoneId, type Character, type Part } from './schema.js';

/**
 * R1: генератор персонажа из ОПИСАНИЯ ВНЕШНОСТИ (cf-appearance/1) → cf-character/1.
 * Описание — короткий JSON, который на продукте заполняет мультимодальная модель по референсам (платный шаг, см. смету).
 * Генератор детерминирован и бесплатен: скелет, слои, лицо, виземы и эмоции строятся автоматически, без дизайнера.
 */
const C = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const AppearanceSchema = z.object({
  schema: z.literal('cf-appearance/1'),
  id: z.string().regex(/^[a-z0-9-]{2,40}$/), name: z.string(),
  /** Рост персонажа в пикселях сцены 1280×720 (человек ≈ 520). */
  height: z.number().min(200).max(700),
  /** Доли роста. */
  proportions: z.object({ head: z.number().min(0.12).max(0.45), torso: z.number().min(0.15).max(0.45), arms: z.number().min(0.2).max(0.5), shoulders: z.number().min(0.12).max(0.45), hips: z.number().min(0.08).max(0.4) }),
  build: z.enum(['slim', 'regular', 'round']),
  outline: C, outlineWidth: z.number().min(0).max(8),
  skin: C,
  head: z.object({ shape: z.enum(['oval', 'round', 'wide']), ears: z.enum(['none', 'human', 'pointy', 'round']), earColor: C.optional(), earInner: C.optional(),
    muzzle: C.optional(), nose: z.enum(['none', 'human', 'button', 'animal']), noseColor: C.optional(),
    hair: z.object({ style: z.enum(['none', 'bob', 'short', 'ponytail']), color: C }).optional(),
    cap: z.object({ color: C, spots: C.optional() }).optional(),
    cheeks: C.optional() }),
  eyes: z.object({ style: z.enum(['sclera', 'dot', 'glow']), iris: C, size: z.number().min(0.5).max(2), spacing: z.number().min(0.6).max(1.6).default(1) }),
  brows: z.object({ color: C, thickness: z.number() }).optional(),
  mouth: z.object({ lip: C, width: z.number().min(0.5).max(1.6).default(1) }),
  top: z.object({ color: C, type: z.enum(['jacket', 'shirt', 'fur', 'robe']), accent: C.optional(), belly: C.optional() }),
  bottom: z.object({ color: C, type: z.enum(['pants', 'skirt', 'fur', 'robe']) }),
  hands: z.object({ color: C, type: z.enum(['hand', 'paw', 'mitten']) }),
  feet: z.object({ color: C, type: z.enum(['shoe', 'paw', 'boot']) }),
  tail: z.object({ color: C, tip: C.optional(), length: z.number().min(0.2).max(0.9) }).optional(),
  glow: C.optional(),
});
export type Appearance = z.infer<typeof AppearanceSchema>;

const f = (n: number) => Math.round(n * 10) / 10;
const ell = (cx: number, cy: number, rx: number, ry: number) => `M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0Z`;
const poly = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`;
/** Скруглённая трапеция (торс, юбка): верх шириной wt, низ wb. */
const trap = (cx: number, top: number, bottom: number, wt: number, wb: number, r: number) => {
  const h = bottom - top;
  return `M${f(cx - wt / 2 + r)} ${f(top)}L${f(cx + wt / 2 - r)} ${f(top)}Q${f(cx + wt / 2)} ${f(top)} ${f(cx + wt / 2 + (wb - wt) * 0.08)} ${f(top + r)}L${f(cx + wb / 2)} ${f(bottom - r * 0.6)}Q${f(cx + wb / 2)} ${f(bottom)} ${f(cx + wb / 2 - r)} ${f(bottom)}L${f(cx - wb / 2 + r)} ${f(bottom)}Q${f(cx - wb / 2)} ${f(bottom)} ${f(cx - wb / 2)} ${f(bottom - r * 0.6)}L${f(cx - wt / 2 - (wb - wt) * 0.08)} ${f(top + r)}Q${f(cx - wt / 2)} ${f(top)} ${f(cx - wt / 2 + r)} ${f(top)}Z`.replace(/NaN/g, '0') + (h < 0 ? '' : '');
};

export function buildCharacter(input: Appearance): Character {
  const a = AppearanceSchema.parse(input);
  const H = a.height; const P = a.proportions;
  const headH = H * P.head; const torso = H * P.torso; const footH = H * 0.035;
  const legs = H - headH - torso - H * 0.02; // шея ≈ 2 %
  const thigh = (legs - footH) * 0.5;
  const arm = H * P.arms; const upper = arm * 0.5; const fore = arm * 0.5;
  const sw = H * P.shoulders; const hw = H * P.hips;
  const hipY = -legs; const neckY = hipY - torso; const headJ = neckY - H * 0.02; const headC = headJ - headH * 0.5;
  const shY = neckY + torso * 0.1; const shX = sw / 2;
  const spread = arm * 0.1;
  const v = (x: number, y: number) => ({ x: f(x), y: f(y) });
  const bones: Bone[] = [];
  const B = (id: BoneId, parent: BoneId | null, j: { x: number; y: number }, t: { x: number; y: number }, minDeg = -180, maxDeg = 180) => bones.push({ id, parent, joint: j, tip: t, minDeg, maxDeg });
  B('root', null, v(0, hipY), v(0, hipY));
  B('spine', 'root', v(0, hipY), v(0, neckY), -35, 35);
  B('head', 'spine', v(0, headJ), v(0, headJ - headH), -40, 40);
  for (const [s, k] of [['A', -1], ['B', 1]] as const) {
    const sh = v(k * shX, shY); const el = v(k * (shX + spread * 0.6), shY + upper); const wr = v(k * (shX + spread), shY + upper + fore);
    B(`upperArm${s}`, 'spine', sh, el); B(`forearm${s}`, `upperArm${s}`, el, wr, -160, 160); B(`hand${s}`, `forearm${s}`, wr, v(wr.x, wr.y + H * 0.06), -60, 60);
    const hp = v(k * hw * 0.32, hipY); const kn = v(k * hw * 0.34, hipY + thigh); const an = v(k * hw * 0.34, -footH);
    B(`thigh${s}`, 'root', hp, kn, -120, 120); B(`shin${s}`, `thigh${s}`, kn, an, -150, 150); B(`foot${s}`, `shin${s}`, an, v(an.x + k * H * 0.05, 0), -40, 40);
  }
  if (a.tail) {
    const L = H * a.tail.length / 3; const y0 = hipY + torso * 0.08; const x0 = -hw * 0.2;
    B('tail1', 'root', v(x0, y0), v(x0 - L * 0.95, y0 + L * 0.05));
    B('tail2', 'tail1', bones.at(-1)!.tip, v(bones.at(-1)!.tip.x - L * 0.8, bones.at(-1)!.tip.y - L * 0.55));
    B('tail3', 'tail2', bones.at(-1)!.tip, v(bones.at(-1)!.tip.x - L * 0.35, bones.at(-1)!.tip.y - L * 0.85));
  }
  const ol = a.outline; const ow = a.outlineWidth;
  const parts: Part[] = [];
  const add = (p: Part) => parts.push(p);
  const path = (id: string, bone: BoneId, z: number, d: string, fill: string, extra: Partial<Extract<Part, { kind: 'path' }>> = {}) =>
    add({ id, bone, z, kind: 'path', d, fill, stroke: ol, strokeWidth: ow, ...extra });

  // хвост — за телом: две гибкие цепочки (кончик другим цветом), изгибаются без швов
  if (a.tail) {
    const tw0 = H * 0.075; const tw1 = H * 0.1;
    add({ id: 'tailTip', bone: 'tail2', z: 1.9, kind: 'limb', upper: 'tail2', lower: 'tail3', widths: [tw1, tw1 * 0.9], fill: a.tail.tip ?? a.tail.color, stroke: ol, strokeWidth: ow });
    add({ id: 'tailBase', bone: 'tail1', z: 2, kind: 'limb', upper: 'tail1', lower: 'tail2', widths: [tw0, tw1], fill: a.tail.color, stroke: ol, strokeWidth: ow });
  }
  // ноги: гибкие трубки + стопы
  const legW = (a.build === 'round' ? 0.17 : a.build === 'slim' ? 0.12 : 0.14) * hw * 2.6;
  for (const [s, k] of [['A', -1], ['B', 1]] as const) {
    add({ id: `leg${s}`, bone: `thigh${s}`, z: 10, kind: 'limb', upper: `thigh${s}`, lower: `shin${s}`, widths: [legW, legW * 0.82], fill: a.bottom.type === 'skirt' ? a.skin : a.bottom.color, stroke: ol, strokeWidth: ow });
    const an = bones.find((b) => b.id === `foot${s}`)!.joint;
    const fl = H * (a.feet.type === 'paw' ? 0.075 : 0.085); const fh = H * 0.045;
    path(`foot${s}`, `foot${s}`, 11, `M${f(an.x - k * fl * 0.35)} ${f(an.y - fh * 0.5)}Q${f(an.x + k * fl * 0.1)} ${f(an.y - fh * 1.3)} ${f(an.x + k * fl * 0.75)} ${f(-fh * 0.55)}Q${f(an.x + k * fl * 0.95)} 0 ${f(an.x + k * fl * 0.6)} 0L${f(an.x - k * fl * 0.4)} 0Q${f(an.x - k * fl * 0.55)} ${f(-fh * 0.4)} ${f(an.x - k * fl * 0.35)} ${f(an.y - fh * 0.5)}Z`, a.feet.color);
  }
  // торс и низ одежды
  const tw = sw * (a.build === 'round' ? 1.08 : 1.0); const bw = hw * (a.build === 'round' ? 1.45 : 1.15);
  if (a.bottom.type === 'skirt' || a.bottom.type === 'robe') path('skirt', 'root', 18, trap(0, hipY - torso * 0.2, hipY + thigh * (a.bottom.type === 'robe' ? 1.6 : 0.75), bw * 0.95, bw * 1.5, H * 0.02), a.bottom.color);
  else path('pelvis', 'root', 18, trap(0, hipY - torso * 0.15, hipY + thigh * 0.28, bw, bw * 1.05, H * 0.03), a.bottom.color);
  path('torso', 'spine', 20, trap(0, neckY - H * 0.005, hipY + H * 0.01, tw, bw, H * 0.04), a.top.color);
  if (a.top.belly) path('belly', 'spine', 21, ell(0, hipY - torso * 0.4, bw * 0.3, torso * 0.33), a.top.belly, { strokeWidth: 0 });
  if (a.top.type === 'jacket' && a.top.accent) {
    path('shirt', 'spine', 21, poly([[-tw * 0.16, neckY], [tw * 0.16, neckY], [0, neckY + torso * 0.45]]), a.top.accent);
    path('lapelA', 'spine', 22, poly([[-tw * 0.17, neckY], [-tw * 0.02, neckY + torso * 0.46], [-tw * 0.26, neckY + torso * 0.2]]), a.top.color);
    path('lapelB', 'spine', 22, poly([[tw * 0.17, neckY], [tw * 0.02, neckY + torso * 0.46], [tw * 0.26, neckY + torso * 0.2]]), a.top.color);
  }
  if (a.top.type === 'robe' && a.top.accent) path('sash', 'spine', 21, trap(0, hipY - torso * 0.32, hipY - torso * 0.18, bw * 1.0, bw * 1.04, 2), a.top.accent);
  // шея
  path('neck', 'spine', 15, trap(0, headJ - H * 0.03, neckY + H * 0.02, headH * 0.32, headH * 0.36, 3), a.skin);
  // руки: трубки рукавов + кисти
  const armW = sw * (a.build === 'round' ? 0.3 : 0.24);
  for (const [s, k] of [['A', -1], ['B', 1]] as const) {
    add({ id: `arm${s}`, bone: `upperArm${s}`, z: 30, kind: 'limb', upper: `upperArm${s}`, lower: `forearm${s}`, widths: [armW, armW * 0.85], fill: a.top.type === 'fur' ? a.top.color : a.top.color, stroke: ol, strokeWidth: ow });
    const w = bones.find((b) => b.id === `hand${s}`)!.joint; const r = H * (a.hands.type === 'paw' ? 0.034 : 0.03);
    path(`hand${s}`, `hand${s}`, 31, a.hands.type === 'mitten' ? ell(w.x, w.y + r * 0.9, r * 1.05, r * 1.2) : ell(w.x + k * r * 0.1, w.y + r * 0.95, r * 1.0, r * 1.2), a.hands.color);
  }
  // голова: задние волосы, уши, голова, морда, шапка, чёлка
  const hw2 = headH * (a.head.shape === 'wide' ? 0.6 : a.head.shape === 'round' ? 0.52 : 0.44); const hh = headH * 0.5;
  if (a.head.hair && a.head.hair.style === 'bob') path('hairBack', 'head', 39, trap(0, headC - hh * 1.05, headC + hh * 0.85, hw2 * 2.1, hw2 * 2.35, hw2 * 0.5), a.head.hair.color);
  if (a.head.hair && a.head.hair.style === 'ponytail') path('pony', 'head', 39, ell(-hw2 * 0.95, headC + hh * 0.1, hw2 * 0.35, hh * 0.7), a.head.hair.color, { parallax: -0.6 });
  if (a.head.ears === 'pointy') for (const k of [-1, 1]) {
    const ex = k * hw2 * 0.72; const ey = headC - hh * 0.55;
    path(`ear${k}`, 'head', 41, poly([[ex - k * hw2 * 0.45, ey + hh * 0.2], [ex + k * hw2 * 0.12, ey - hh * 0.95], [ex + k * hw2 * 0.42, ey + hh * 0.35]]), a.head.earColor ?? a.skin, { parallax: -0.25 });
    if (a.head.earInner) path(`earIn${k}`, 'head', 41.5, poly([[ex - k * hw2 * 0.22, ey + hh * 0.1], [ex + k * hw2 * 0.1, ey - hh * 0.6], [ex + k * hw2 * 0.25, ey + hh * 0.2]]), a.head.earInner, { strokeWidth: 0, parallax: -0.25 });
  }
  if (a.head.ears === 'human' || a.head.ears === 'round') for (const k of [-1, 1]) path(`ear${k}`, 'head', 41, ell(k * hw2 * 0.98, headC + hh * 0.05, hw2 * 0.18, hh * 0.22), a.head.earColor ?? a.skin, { parallax: -0.5 });
  path('head', 'head', 42, ell(0, headC, hw2, hh), a.skin);
  if (a.head.muzzle) path('muzzle', 'head', 43, `M${f(-hw2 * 0.62)} ${f(headC + hh * 0.05)}Q0 ${f(headC - hh * 0.25)} ${f(hw2 * 0.62)} ${f(headC + hh * 0.05)}Q${f(hw2 * 0.55)} ${f(headC + hh * 0.95)} 0 ${f(headC + hh)}Q${f(-hw2 * 0.55)} ${f(headC + hh * 0.95)} ${f(-hw2 * 0.62)} ${f(headC + hh * 0.05)}Z`, a.head.muzzle, { strokeWidth: 0, parallax: 0.5 });
  if (a.head.cap) {
    path('cap', 'head', 50, `M${f(-hw2 * 1.55)} ${f(headC - hh * 0.15)}Q${f(-hw2 * 1.4)} ${f(headC - hh * 1.9)} 0 ${f(headC - hh * 1.95)}Q${f(hw2 * 1.4)} ${f(headC - hh * 1.9)} ${f(hw2 * 1.55)} ${f(headC - hh * 0.15)}Q0 ${f(headC + hh * 0.12)} ${f(-hw2 * 1.55)} ${f(headC - hh * 0.15)}Z`, a.head.cap.color, { parallax: -0.15 });
    if (a.head.cap.spots) for (const [x, y, r] of [[-0.85, -1.0, 0.22], [0.25, -1.45, 0.28], [0.95, -0.75, 0.18], [-0.2, -0.7, 0.14]] as const) path(`spot${x}`, 'head', 51, ell(hw2 * x, headC + hh * y, hw2 * r, hw2 * r * 0.8), a.head.cap.spots, { strokeWidth: 0, parallax: -0.1 });
  }
  if (a.head.hair && a.head.hair.style !== 'none') path('bangs', 'head', 52, `M${f(-hw2 * 1.04)} ${f(headC - hh * 0.05)}Q${f(-hw2 * 1.05)} ${f(headC - hh * 1.15)} 0 ${f(headC - hh * 1.08)}Q${f(hw2 * 1.05)} ${f(headC - hh * 1.15)} ${f(hw2 * 1.04)} ${f(headC - hh * 0.05)}Q${f(hw2 * 0.6)} ${f(headC - hh * 0.62)} ${f(-hw2 * 0.1)} ${f(headC - hh * 0.5)}Q${f(-hw2 * 0.7)} ${f(headC - hh * 0.4)} ${f(-hw2 * 1.04)} ${f(headC - hh * 0.05)}Z`, a.head.hair.color, { parallax: 0.15 });

  const es = a.eyes.size; const eyeY = headC + (a.head.cap ? hh * 0.15 : -hh * 0.02);
  const nose = a.head.nose === 'none' ? undefined
    : a.head.nose === 'animal' ? { d: `M${f(-hw2 * 0.12)} ${f(headC + hh * 0.3)}Q0 ${f(headC + hh * 0.22)} ${f(hw2 * 0.12)} ${f(headC + hh * 0.3)}Q0 ${f(headC + hh * 0.48)} ${f(-hw2 * 0.12)} ${f(headC + hh * 0.3)}Z`, fill: a.head.noseColor ?? '#222222' }
    : a.head.nose === 'button' ? { d: ell(0, headC + hh * 0.3, hw2 * 0.08, hh * 0.06), fill: a.head.noseColor ?? a.skin, stroke: ol }
    : { d: `M${f(-hw2 * 0.02)} ${f(headC + hh * 0.05)}Q${f(hw2 * 0.12)} ${f(headC + hh * 0.33)} ${f(-hw2 * 0.06)} ${f(headC + hh * 0.36)}`, fill: 'none', stroke: ol };
  const ch: Character = {
    schema: 'cf-character/1', id: a.id, version: 1, name: a.name, skeleton: 'biped/1',
    source: { kind: 'builder', ref: `cf-appearance/1:${a.id}` },
    style: { outline: ol, outlineWidth: ow, palette: { skin: a.skin, top: a.top.color, bottom: a.bottom.color } },
    proportions: { height: H, head: P.head, torso: P.torso, legs: f(legs / H * 100) / 100, arms: P.arms, shoulders: P.shoulders, hips: P.hips },
    bones, parts,
    face: {
      overlay: 'full', center: { x: 0, y: f(headC) }, turnShift: 0.3,
      eyes: { style: a.eyes.style, dx: f(hw2 * 0.42 * a.eyes.spacing), y: f(eyeY), rx: f(hw2 * 0.17 * es), ry: f(hh * 0.2 * es), iris: a.eyes.iris, pupil: '#111111', sclera: a.eyes.style === 'glow' ? (a.glow ?? '#ffffff') : '#ffffff', lid: a.skin, outline: ol, irisScale: a.eyes.style === 'sclera' ? 0.62 : 0.9 },
      ...(a.brows ? { brows: { dx: f(hw2 * 0.42 * a.eyes.spacing), y: f(eyeY - hh * 0.32 * es), len: f(hw2 * 0.32), width: a.brows.thickness, color: a.brows.color } } : {}),
      mouth: { y: f(headC + hh * (a.head.muzzle ? 0.62 : 0.55)), w: f(hw2 * 0.55 * a.mouth.width), h: f(hh * 0.42), lip: a.mouth.lip, inside: '#5a1a22', teeth: '#ffffff', tongue: '#e06070' },
      ...(nose ? { nose } : {}),
      ...(a.head.cheeks ? { blush: a.head.cheeks } : {}),
    },
    visemes: DEFAULT_VISEMES,
    attachments: { handA: { x: f(-(shX + spread)), y: f(shY + upper + fore + H * 0.03) }, handB: { x: f(shX + spread), y: f(shY + upper + fore + H * 0.03) }, headTop: { x: 0, y: f(headC - hh) } },
    abilities: { walk: true, sit: true, grab: true, talk: true, tail: !!a.tail },
    motion: { stride: 0.55, bounce: a.build === 'round' ? 0.045 : 0.03, tailSway: 14, armSwing: 0.25 },
  };
  return CharacterSchema.parse(ch);
}
