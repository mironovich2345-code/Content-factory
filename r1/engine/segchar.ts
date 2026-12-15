/**
 * Сборка cf-character/1 из попиксельной разметки (путь R v2): каждая часть — отдельная картинка-слой из исходника,
 * лицо — «бережное»: исходные глаза и рот остаются как нарисованы, движок рисует только веки при моргании
 * и открытый рот при речи (полное перерисовывание лица заменят спрайты C3/C4).
 */
import type { Raster } from './importer.js';
import { LABELS, type P, type Segmentation } from './segment.js';
import { CharacterSchema, DEFAULT_VISEMES, type Bone, type BoneId, type Character, type Part } from './schema.js';

export interface FaceFound { eyeL: Box; eyeR: Box; nose?: Box; mouth?: Box; fur: string; lid: string; muzzle: string; dark: string }
interface Box { x0: number; y0: number; x1: number; y1: number; n: number }
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((q) => Math.max(0, Math.min(255, Math.round(q))).toString(16).padStart(2, '0')).join('')}`;
const cxOf = (b: Box) => (b.x0 + b.x1) / 2; const cyOf = (b: Box) => (b.y0 + b.y1) / 2;

/** Средний цвет непрозрачных пикселей в окружности (для век и «заплатки» под открытый рот). */
function sample(img: Raster, p: P, r: number): string {
  // самый частый цвет круга (контурные линии темнее 35 не в счёт) — цвет меха/кожи вокруг точки
  const hist = new Map<string, { n: number; r: number; g: number; b: number }>();
  for (let y = Math.round(p.y - r); y <= p.y + r; y++) for (let x = Math.round(p.x - r); x <= p.x + r; x++) {
    if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue; const i = (y * img.w + x) * 4; if (img.data[i + 3]! < 200) continue;
    const R = img.data[i]!; const G = img.data[i + 1]!; const B = img.data[i + 2]!; if (lum(R, G, B) < 35) continue;
    const k = `${R >> 4},${G >> 4},${B >> 4}`; const e = hist.get(k) ?? { n: 0, r: 0, g: 0, b: 0 }; e.n++; e.r += R; e.g += G; e.b += B; hist.set(k, e);
  }
  const best = [...hist.values()].sort((a, b) => b.n - a.n)[0];
  return best ? hex(best.r / best.n, best.g / best.n, best.b / best.n) : '#c08060';
}

/** Глаза, нос и рот — тёмные пятна в нижних 2/3 головы: пара глаз симметрично оси, нос — крупное пятно на оси ниже, рот — под носом. */
export function findFace(img: Raster, seg: Segmentation): FaceFound | undefined {
  const { w } = img; const hb = seg.headBox; const HH = hb.neck - hb.top; const HW = hb.x1 - hb.x0;
  const y0 = Math.round(hb.top + HH * 0.3); const y1 = hb.neck; const xa = Math.max(0, Math.round(seg.cx - HW * 0.4)); const xb = Math.min(w - 1, Math.round(seg.cx + HW * 0.4));
  const hist = new Map<string, number>();
  for (let y = y0; y < y1; y++) for (let x = Math.round(seg.cx - HW * 0.2); x < seg.cx + HW * 0.2; x++) { const i = (y * w + x) * 4; if (img.data[i + 3]! < 200) continue; const k = `${img.data[i]! >> 4},${img.data[i + 1]! >> 4},${img.data[i + 2]! >> 4}`; hist.set(k, (hist.get(k) ?? 0) + 1); }
  const top = [...hist.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; if (!top) return undefined;
  const [fr, fg, fb] = top.split(',').map((q) => Number(q) * 16 + 8) as [number, number, number];
  const thr = Math.min(90, lum(fr, fg, fb) * 0.5);
  const dark = new Uint8Array(w * img.h);
  for (let y = y0; y < y1; y++) for (let x = xa; x <= xb; x++) { const i = y * w + x; if (seg.labels[i] === 1 && img.data[i * 4 + 3]! > 200 && lum(img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!) < thr) dark[i] = 1; }
  const blobs: Box[] = []; const seen = new Uint8Array(w * img.h);
  for (let s = 0; s < dark.length; s++) {
    if (!dark[s] || seen[s]) continue; const b: Box = { x0: w, y0: img.h, x1: 0, y1: 0, n: 0 }; const st = [s]; seen[s] = 1;
    while (st.length) { const i = st.pop()!; const x = i % w; const y = (i / w) | 0; b.n++; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); for (const j of [i - 1, i + 1, i - w, i + w]) if (dark[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    if (b.n > HH * HH * 0.0004 && b.x1 - b.x0 < HW * 0.45) blobs.push(b);
  }
  let best: { l: Box; r: Box; s: number } | undefined;
  for (const l of blobs) for (const r of blobs) {
    if (cxOf(l) >= seg.cx || cxOf(r) <= seg.cx) continue;
    const dy = Math.abs(cyOf(l) - cyOf(r)); const sym = Math.abs((seg.cx - cxOf(l)) - (cxOf(r) - seg.cx)); const size = Math.abs(l.n - r.n) / Math.max(l.n, r.n);
    const s = dy * 2 + sym + size * HH * 0.2 - (l.n + r.n) / (HH * 2);
    if (dy < HH * 0.08 && size < 0.5 && (l.y1 - l.y0) > HH * 0.06 && (!best || s < best.s)) best = { l, r, s };
  }
  if (!best) return undefined;
  // тёмное пятно намного больше белка внутри — «маска» вокруг глаза (енот): глаз уточняется по белку
  const refine = (b: Box): Box => {
    if (b.x1 - b.x0 < HW * 0.27) return b; // обычный глаз в контуре
    let x0 = w; let y0 = img.h; let x1 = 0; let y1 = 0; let n = 0;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) { const i = (y * w + x) * 4; const r = img.data[i]!; const g = img.data[i + 1]!; const bb = img.data[i + 2]!; if (lum(r, g, bb) > 232 && Math.max(r, g, bb) - Math.min(r, g, bb) < 22) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
    if (n < 30 || (x1 - x0) * (y1 - y0) > (b.x1 - b.x0) * (b.y1 - b.y0) * 0.45) return b; const px = (x1 - x0) * 0.12; const py = (y1 - y0) * 0.12;
    return { x0: Math.round(x0 - px), y0: Math.round(y0 - py), x1: Math.round(x1 + px), y1: Math.round(y1 + py), n };
  };
  best = { ...best, l: refine(best.l), r: refine(best.r) };
  const ey = (best.l.y1 + best.r.y1) / 2;
  const centre = blobs.filter((q) => q !== best!.l && q !== best!.r && q.y0 > ey - HH * 0.04 && Math.abs(cxOf(q) - seg.cx) < HW * 0.12).sort((a, b) => a.y0 - b.y0);
  // широкое плоское пятно на оси — это линия рта, а не нос (нос тогда светлее порога)
  const flat = (q: Box) => q.x1 - q.x0 > (q.y1 - q.y0) * 2.2;
  const nose = centre.find((q) => !flat(q)); const flatMouth = centre.find((q) => flat(q) && (!nose || q.y0 >= nose.y1 - 2));
  const below = blobs.filter((q) => q !== nose && q !== best!.l && q !== best!.r && nose && q.y0 >= nose.y1 - 2 && q.y0 < nose.y1 + HH * 0.2 && Math.abs(cxOf(q) - seg.cx) < HW * 0.2);
  let mouth: Box | undefined = flatMouth ?? (below.length ? below.reduce((m, q) => ({ x0: Math.min(m.x0, q.x0), y0: Math.min(m.y0, q.y0), x1: Math.max(m.x1, q.x1), y1: Math.max(m.y1, q.y1), n: m.n + q.n })) : undefined);
  // рот не отделён от носа (линия-«ш» срослась) — под носом на 0.6 его высоты, ширина 1.4 носа
  if (!mouth && nose) { const nh = nose.y1 - nose.y0; const nw = nose.x1 - nose.x0; mouth = { x0: Math.round(cxOf(nose) - nw * 0.7), x1: Math.round(cxOf(nose) + nw * 0.7), y0: Math.round(nose.y1 + nh * 0.3), y1: Math.round(nose.y1 + nh * 0.9), n: 0 }; }
  const eR = (best.l.y1 - best.l.y0) / 2;
  const lid = sample(img, { x: cxOf(best.l), y: best.l.y0 - eR * 0.45 }, Math.max(3, eR * 0.3));
  const muzzle = mouth ? sample(img, { x: cxOf(mouth) + (mouth.x1 - mouth.x0) * 0.75, y: cyOf(mouth) }, Math.max(2, eR * 0.25)) : sample(img, { x: seg.cx, y: ey + HH * 0.2 }, 3);
  return { eyeL: best.l, eyeR: best.r, ...(nose ? { nose } : {}), ...(mouth ? { mouth } : {}), fur: hex(fr, fg, fb), lid, muzzle, dark: '#3b2417' };
}

const Z: Record<string, number> = { tail3: 3, tail2: 3.5, tail1: 4, thighA: 10, thighB: 10, shinA: 11, shinB: 11, footA: 12, footB: 12, torso: 20, upperArmA: 30, upperArmB: 30, forearmA: 31, forearmB: 31, handA: 32, handB: 32, head: 42 };
const BONE_OF: Record<string, BoneId> = { torso: 'spine' };

/** Персонаж из разметки. layer(label) — ссылка и рамка (в пикселях исходника) уже вырезанного слоя. */
export function characterFromSegmentation(seg: Segmentation, face: FaceFound | undefined, layer: (label: number) => { href: string; x0: number; y0: number; x1: number; y1: number } | undefined, opts: { id: string; name: string; height: number; ref?: string; license?: string }): Character {
  const S = opts.height / seg.H; const X = (x: number) => Math.round((x - seg.cx) * S * 10) / 10; const Y = (y: number) => Math.round((y - seg.bot) * S * 10) / 10; const v = (p: P) => ({ x: X(p.x), y: Y(p.y) });
  const bones: Bone[] = seg.bones.map((b) => ({ id: b.id as BoneId, parent: b.parent as BoneId | null, joint: v(b.joint), tip: v(b.tip), minDeg: b.id === 'head' ? -40 : -180, maxDeg: b.id === 'head' ? 40 : 180 }));
  const parts: Part[] = [];
  LABELS.forEach((name, i) => {
    if (!i) return; const L = layer(i); if (!L) return;
    parts.push({ id: name, bone: BONE_OF[name] ?? (name as BoneId), z: Z[name] ?? 20, kind: 'image', href: L.href, x: X(L.x0), y: Y(L.y0), w: Math.round((L.x1 - L.x0 + 1) * S * 100) / 100, h: Math.round((L.y1 - L.y0 + 1) * S * 100) / 100 });
  });
  const hb = seg.headBox; const HH = (hb.neck - hb.top) * S;
  const eyeY = face ? (cyOf(face.eyeL) + cyOf(face.eyeR)) / 2 : hb.top + (hb.neck - hb.top) * 0.55;
  const eyes = face
    ? { dx: Math.round((cxOf(face.eyeR) - cxOf(face.eyeL)) / 2 * S * 10) / 10, rx: Math.max(face.eyeL.x1 - face.eyeL.x0, face.eyeR.x1 - face.eyeR.x0) / 2 * S * 1.12, ry: Math.max(face.eyeL.y1 - face.eyeL.y0, face.eyeR.y1 - face.eyeR.y0) / 2 * S * 1.12 }
    : { dx: (hb.x1 - hb.x0) * 0.17 * S, rx: HH * 0.09, ry: HH * 0.11 };
  const m = face?.mouth; const mouthY = m ? cyOf(m) : hb.top + (hb.neck - hb.top) * 0.8; const mouthW = m ? Math.max((m.x1 - m.x0) * S, HH * 0.18) : HH * 0.22;
  const byId = Object.fromEntries(seg.bones.map((b) => [b.id, b]));
  const c: Character = {
    schema: 'cf-character/1', id: opts.id, version: 2, name: opts.name, skeleton: 'biped/1',
    source: { kind: 'autorig', ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.license ? { license: opts.license } : {}) },
    style: { outline: face?.dark ?? '#3b2417', outlineWidth: 2.2, palette: { fur: face?.fur ?? '#c08060' } },
    proportions: { height: opts.height, head: (seg.neck - seg.top) / seg.H, torso: (seg.crotch - seg.neck) / seg.H, legs: (seg.bot - seg.crotch) / seg.H, arms: Math.hypot(byId.handB!.tip.x - byId.upperArmB!.joint.x, byId.handB!.tip.y - byId.upperArmB!.joint.y) / seg.H, shoulders: Math.abs(byId.upperArmB!.joint.x - byId.upperArmA!.joint.x) / seg.H, hips: Math.abs(byId.thighB!.joint.x - byId.thighA!.joint.x) / seg.H },
    bones, parts,
    face: {
      overlay: 'minimal', center: { x: 0, y: Y((hb.top + hb.neck) / 2) }, turnShift: 0,
      eyes: { style: 'dot', dx: eyes.dx, y: Y(eyeY), rx: Math.round(eyes.rx * 10) / 10, ry: Math.round(eyes.ry * 10) / 10, iris: '#2a1a12', pupil: '#2a1a12', sclera: '#ffffff', lid: face?.lid ?? '#c08060', outline: face?.dark ?? '#3b2417', irisScale: 0.9 },
      mouth: { y: Y(mouthY), w: Math.round(mouthW * 10) / 10, h: Math.round(HH * 0.16 * 10) / 10, lip: face?.dark ?? '#3b2417', inside: '#5a1a22', teeth: '#ffffff', tongue: '#e06070', patch: face?.muzzle ?? '#f0e0d0' },
    },
    visemes: DEFAULT_VISEMES,
    attachments: { handA: v(byId.handA!.tip), handB: v(byId.handB!.tip), headTop: { x: 0, y: Y(seg.top) } },
    abilities: { walk: true, sit: true, grab: seg.armsSeparated, talk: true, tail: seg.tail },
    motion: { stride: 0.4, bounce: 0.02, tailSway: seg.tail ? 7 : 0, armSwing: 0.18 },
  };
  return CharacterSchema.parse(c);
}
