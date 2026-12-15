/**
 * Путь R, версия 2: попиксельная разметка цельной иллюстрации на части тела (без сетки, без разметки человеком).
 * Контракт входа (docs/R1-P1-ASSET-SPEC.md, C1): персонаж в полный рост, вид спереди, A-поза — руки отведены от тела
 * с просветом, ноги раздельно, хвост (если есть) не перекрывает руки; прозрачный или однотонный фон.
 *
 * Шаги: силуэт → ось по голове → ноги трассируются снизу вверх до слияния (пах) с отсечением хвоста по скачку ширины →
 * шея (самая узкая строка под самой широкой строкой головы) → подмышки (первая строка, где сбоку отделился участок) →
 * рука = связная область вне торса, ось руки — по центрам строк верхней части, суставы по длине руки →
 * торс с ограничением скачка краёв (хвост за бедром не уходит в торс) → остаток крупнее 0.8 % — хвост,
 * его ось — геодезический путь от корня (ближе всего к тазу) до самой дальней точки → 3 кости хвоста.
 * Каждый пиксель получает ровно одну метку: в покое слои складываются в исходную картинку без швов.
 */
import type { Raster } from './importer.js';

export const LABELS = ['none', 'head', 'torso', 'upperArmA', 'forearmA', 'handA', 'upperArmB', 'forearmB', 'handB', 'thighA', 'shinA', 'footA', 'thighB', 'shinB', 'footB', 'tail1', 'tail2', 'tail3'] as const;
export type Label = (typeof LABELS)[number];
const L = Object.fromEntries(LABELS.map((n, i) => [n, i])) as Record<Label, number>;
export interface P { x: number; y: number }
export interface SegBone { id: Label | 'root' | 'spine'; parent: string | null; joint: P; tip: P; r: number; /** перекрытие сустава берётся только сбоку от этой вертикали (плечо: не тащить грудь с рукой) */ cut?: { x: number; side: number; axis?: P } }
export interface Segmentation {
  ok: boolean; warnings: string[]; steps: Record<string, string>;
  w: number; h: number; labels: Uint8Array; top: number; bot: number; H: number; cx: number; neck: number; crotch: number;
  bones: SegBone[]; tail: boolean; armsSeparated: boolean; headBox: { x0: number; x1: number; top: number; neck: number };
}
type Run = { a: number; b: number };

export function segment(img: Raster, mask: Uint8Array): Segmentation {
  const { w, h } = img; const warnings: string[] = []; const steps: Record<string, string> = {};
  const rowRuns: Run[][] = [];
  for (let y = 0; y < h; y++) { const r: Run[] = []; let s = -1; for (let x = 0; x <= w; x++) { const m = x < w && mask[y * w + x]; if (m && s < 0) s = x; if (!m && s >= 0) { if (x - s >= 2) r.push({ a: s, b: x - 1 }); s = -1; } } rowRuns.push(r); }
  let top = 0; while (top < h && !rowRuns[top]!.length) top++;
  let bot = h - 1; while (bot > top && !rowRuns[bot]!.length) bot--;
  const H = bot - top; const labels = new Uint8Array(w * h);
  const fail = (m: string): Segmentation => ({ ok: false, warnings: [...warnings, m], steps, w, h, labels, top, bot, H, cx: w / 2, neck: top, crotch: bot, bones: [], tail: false, armsSeparated: false, headBox: { x0: 0, x1: 0, top, neck: top } });
  if (H < 60) return fail('силуэт не найден');
  const widest = (y: number) => rowRuns[y]!.reduce<Run | undefined>((m, r) => (!m || r.b - r.a > m.b - m.a ? r : m), undefined);
  // ось — медиана середин самого широкого участка в строках головы (хвост и руки ось не смещают)
  const mids: number[] = []; for (let y = Math.round(top + H * 0.05); y < top + H * 0.2; y++) { const r = widest(y); if (r) mids.push((r.a + r.b) / 2); }
  mids.sort((a, b) => a - b); const cx = mids[mids.length >> 1] ?? w / 2;
  const runAt = (y: number, x: number) => rowRuns[y]?.find((r) => r.a <= x && x <= r.b);
  const nearest = (y: number, x: number) => rowRuns[y]!.reduce<Run | undefined>((m, r) => { const d = (q: Run) => (x < q.a ? q.a - x : x > q.b ? x - q.b : 0); return !m || d(r) < d(m) ? r : m; }, undefined);

  // --- ноги: два участка у пола, ближайшие к оси; трассировка вверх по перекрытию до слияния
  const yb = bot - Math.max(1, Math.round(H * 0.01));
  const feet = rowRuns[yb]!.filter((r) => r.b - r.a > H * 0.02);
  const fl = feet.filter((r) => (r.a + r.b) / 2 < cx).at(-1); const fr = feet.find((r) => (r.a + r.b) / 2 > cx);
  if (!fl || !fr || fl === fr) return fail('ноги не разделены у пола — нужна поза с расставленными ногами');
  const legs: Record<'A' | 'B', Map<number, Run>> = { A: new Map(), B: new Map() };
  let prev: Record<'A' | 'B', Run> = { A: fl, B: fr }; let crotch = top + Math.round(H * 0.55); const widthHist: Record<'A' | 'B', number[]> = { A: [], B: [] };
  for (let y = yb; y > top + H * 0.3; y--) {
    const pick = (q: Run) => rowRuns[y]!.reduce<{ r: Run; o: number } | undefined>((m, r) => { const o = Math.min(r.b, q.b) - Math.max(r.a, q.a); return o > 0 && (!m || o > m.o) ? { r, o } : m; }, undefined)?.r;
    const ra = pick(prev.A); const rb = pick(prev.B);
    if (!ra || !rb || ra === rb) { crotch = y + 1; break; }
    const next = { A: ra, B: rb } as Record<'A' | 'B', Run>;
    for (const s of ['A', 'B'] as const) {
      const hist = widthHist[s]; const med = hist.length > 8 ? [...hist].sort((a, b) => a - b)[hist.length >> 1]! : Infinity; let r = next[s];
      // скачок ширины — к ноге прилип хвост или кисть: оставляем полосу ноги
      if (r.b - r.a > med * 1.45) { const tol = H * 0.006; r = { a: Math.max(r.a, prev[s].a - tol), b: Math.min(r.b, prev[s].b + tol) }; }
      // симметрия ног (A-поза): нога заметно шире зеркала другой — к ней прилип хвост; обрезаем по зеркалу
      const o = next[s === 'A' ? 'B' : 'A']; const mir = { a: 2 * cx - o.b, b: 2 * cx - o.a }; const tolM = H * 0.02;
      if (r.b - r.a > (o.b - o.a) * 1.25) r = { a: Math.max(r.a, Math.round(mir.a - tolM)), b: Math.min(r.b, Math.round(mir.b + tolM)) };
      if (s === 'A') r = { a: r.a, b: Math.min(r.b, Math.floor(cx)) }; else r = { a: Math.max(r.a, Math.ceil(cx)), b: r.b };
      legs[s].set(y, r); hist.push(r.b - r.a); if (hist.length > 40) hist.shift(); next[s] = r;
    }
    prev = next;
  }
  if (bot - crotch < H * 0.15) warnings.push(`ноги короткие или пах не найден (ноги ${Math.round((bot - crotch) / H * 100)} % роста)`);
  steps.legs = `ноги разделены от пола до ${Math.round((crotch - top) / H * 100)} % роста`;

  // --- шея: самая узкая строка (участок через ось) ниже самой широкой строки головы
  let hmY = top; let hmW = 0; for (let y = top; y < top + H * 0.25; y++) { const r = runAt(y, cx); if (r && r.b - r.a > hmW) { hmW = r.b - r.a; hmY = y; } }
  let neck = hmY; let nW = Infinity; for (let y = hmY; y < top + H * 0.45; y++) { const r = runAt(y, cx); const ww = r ? r.b - r.a : Infinity; if (ww < nW) { nW = ww; neck = y; } if (ww > nW * 1.6 && ww !== Infinity) break; /* плечи — дальше не ищем */ }
  let hx0 = cx; let hx1 = cx; for (let y = top; y <= neck; y++) for (const r of rowRuns[y]!) { hx0 = Math.min(hx0, r.a); hx1 = Math.max(hx1, r.b); }
  steps.head = `голова ${Math.round((neck - top) / H * 100)} % роста, шея ${nW}px`;

  // --- подмышки и руки
  const torsoRun = (y: number) => runAt(y, cx) ?? nearest(y, cx);
  const bones: SegBone[] = []; let armsSeparated = true;
  const armInfo: Record<'A' | 'B', { pit: P; sh: P; el: P; wr: P; tip: P; thick: number } | undefined> = { A: undefined, B: undefined };
  for (const s of ['A', 'B'] as const) {
    const side = s === 'A' ? -1 : 1;
    let pitY = -1;
    const sep = (y: number) => { const T = torsoRun(y); return !!T && rowRuns[y]!.some((r) => r !== T && (side < 0 ? r.b < T.a - 1 : r.a > T.b + 1)); };
    // подмышка — первая строка устойчивого просвета (6 строк подряд): случайные щели в 1 px не в счёт
    for (let y = neck + Math.round(H * 0.02); y < crotch; y++) { let ok = true; for (let k = 0; k < 6 && ok; k++) ok = sep(y + k); if (ok) { pitY = y; break; } }
    if (pitY < 0) { armsSeparated = false; warnings.push(`рука ${s}: не отделена от торса — нужна A-поза с просветом`); continue; }
    const T0 = torsoRun(pitY)!; const pitX = side < 0 ? T0.a : T0.b;
    // область руки: ниже подмышки — участки вне торса с этой стороны; выше — всё дальше линии подмышки
    const inArmZone = (x: number, y: number) => {
      if (y < neck || y > bot) return false;
      if (y < pitY) return side < 0 ? x < pitX : x > pitX;
      const T = torsoRun(y); if (T && x >= T.a && x <= T.b) return false;
      const lg = legs.A.get(y) ?? undefined; const lgB = legs.B.get(y);
      if ((lg && x >= lg.a && x <= lg.b) || (lgB && x >= lgB.a && x <= lgB.b)) return false;
      return side < 0 ? x < cx : x > cx;
    };
    const T2 = torsoRun(pitY + 2)!; const seedRun = rowRuns[pitY + 2]?.find((r) => r !== T2 && (side < 0 ? r.b < T2.a : r.a > T2.b)); if (!seedRun) { armsSeparated = false; warnings.push(`рука ${s}: не найдена затравка`); continue; }
    const comp: number[] = []; const seen = new Uint8Array(w * h); const st = [(pitY + 2) * w + ((seedRun.a + seedRun.b) >> 1)];
    while (st.length) { const i = st.pop()!; if (seen[i]) continue; seen[i] = 1; const x = i % w; const y = (i / w) | 0; if (!mask[i] || !inArmZone(x, y)) continue; comp.push(i); if (x > 0) st.push(i - 1); if (x < w - 1) st.push(i + 1); if (y > 0) st.push(i - w); if (y < h - 1) st.push(i + w); }
    // ось руки: центры участков в строках сразу под подмышкой (верхняя треть руки — без кисти и хвоста)
    const byRow = new Map<number, number[]>(); for (const i of comp) { const y = (i / w) | 0; if (y >= pitY && y < pitY + H * 0.12) { const a = byRow.get(y) ?? []; a.push(i % w); byRow.set(y, a); } }
    const cs = [...byRow.entries()].map(([y, xs]) => ({ x: xs.reduce((a, b) => a + b, 0) / xs.length, y, hw: (Math.max(...xs) - Math.min(...xs)) }));
    if (cs.length < 5) { armsSeparated = false; warnings.push(`рука ${s}: слишком короткая`); continue; }
    const n = cs.length; const mx = cs.reduce((a, c) => a + c.x, 0) / n; const my = cs.reduce((a, c) => a + c.y, 0) / n;
    let sxy = 0; let syy = 0; for (const c of cs) { sxy += (c.x - mx) * (c.y - my); syy += (c.y - my) ** 2; }
    const slope = syy ? sxy / syy : 0; // dx/dy
    let d = { x: slope, y: 1 }; const dl = Math.hypot(d.x, d.y); d = { x: d.x / dl, y: d.y / dl };
    const hwMed = [...cs].sort((a, b) => a.hw - b.hw)[n >> 1]!.hw; const thick = Math.max(4, hwMed * Math.abs(d.y));
    // плечо: точка оси на линии подмышки, поднятая на полтолщины руки
    const tAtPit = (pitY - my); const onAxis = { x: mx + slope * tAtPit, y: pitY };
    const sh = { x: onAxis.x - d.x * thick * 0.55, y: onAxis.y - d.y * thick * 0.55 };
    // кисть: дальняя по оси точка, отбрасывая пиксели дальше 2.2 толщины от оси (хвост, прилипший к кисти)
    let tipT = 0; const perp = (x: number, y: number) => Math.abs((x - sh.x) * d.y - (y - sh.y) * d.x);
    const armPx: number[] = [];
    // граница с торсом: выше подмышки — вертикаль подмышки (торс не шире себя), ниже — перпендикуляр к оси руки
    for (const i of comp) { const x = i % w; const y = (i / w) | 0; const t = (x - sh.x) * d.x + (y - sh.y) * d.y; if (t < (y >= pitY ? 0 : -thick * 0.35)) continue; if (perp(x, y) <= thick * 2.4 || y < pitY) { armPx.push(i); if (t > tipT) tipT = t; } }
    const tip = { x: sh.x + d.x * tipT, y: sh.y + d.y * tipT };
    const el = { x: sh.x + d.x * tipT * 0.38, y: sh.y + d.y * tipT * 0.38 }; const wr = { x: sh.x + d.x * tipT * 0.72, y: sh.y + d.y * tipT * 0.72 };
    for (const i of armPx) { const x = i % w; const y = (i / w) | 0; const t = (x - sh.x) * d.x + (y - sh.y) * d.y; labels[i] = t < tipT * 0.38 ? L[`upperArm${s}`] : t < tipT * 0.72 ? L[`forearm${s}`] : L[`hand${s}`]; }
    armInfo[s] = { pit: { x: pitX, y: pitY }, sh, el, wr, tip, thick };
    steps[`arm${s}`] = `рука ${s}: подмышка ${Math.round((pitY - top) / H * 100)} %, угол ${Math.round(Math.atan2(d.x, d.y) * 180 / Math.PI)}°, толщина ${Math.round(thick)}px, ${armPx.length} px`;
  }

  // --- голова, ноги, торс
  const ankleFor = (s: 'A' | 'B') => {
    const rows = [...legs[s].entries()].sort((a, b) => b[0] - a[0]); const ws = rows.filter(([y]) => y < bot - H * 0.15 && y > crotch + H * 0.05).map(([, r]) => r.b - r.a).sort((a, b) => a - b);
    const med = ws[ws.length >> 1] ?? H * 0.08; let ank = bot - H * 0.07;
    for (const [y, r] of rows) { if (y < bot - H * 0.15) break; if (r.b - r.a > med * 1.18) ank = y; }
    return { y: Math.max(bot - H * 0.14, Math.min(bot - H * 0.04, ank)), med };
  };
  const legC = (s: 'A' | 'B', y: number) => { const r = legs[s].get(Math.round(y)) ?? [...legs[s].values()][0]!; return (r.a + r.b) / 2; };
  const ank = { A: ankleFor('A'), B: ankleFor('B') };
  const knee = { A: (crotch + ank.A.y) / 2, B: (crotch + ank.B.y) / 2 };
  for (let y = top; y <= bot; y++) for (const r of rowRuns[y]!) for (let x = r.a; x <= r.b; x++) {
    const i = y * w + x; if (labels[i]) continue;
    if (y <= neck) { labels[i] = L.head; continue; }
    if (y >= crotch) for (const s of ['A', 'B'] as const) { const g = legs[s].get(y); if (g && x >= g.a && x <= g.b) labels[i] = y < knee[s] ? L[`thigh${s}`] : y < ank[s].y ? L[`shin${s}`] : L[`foot${s}`]; }
  }
  // торс: участок через ось; край не может «прыгнуть» наружу больше чем на 1.5 % роста за строку (хвост за бедром)
  let ea = -1; let eb = -1; const pitMax0 = Math.max(armInfo.A?.pit.y ?? neck, armInfo.B?.pit.y ?? neck) + 3;
  for (let y = neck + 1; y < crotch + Math.round(H * 0.02); y++) {
    const T = torsoRun(y); if (!T) continue; let a = T.a; let b = T.b;
    if (ea >= 0 && y > (armInfo.A?.pit.y ?? neck) + 3 && a < ea - H * 0.015) a = ea - 1;
    if (eb >= 0 && y > (armInfo.B?.pit.y ?? neck) + 3 && b > eb + H * 0.015) b = eb + 1;
    // симметрия торса (вид спереди): край не дальше зеркала противоположного края — хвост, прилегающий сбоку, отсекается
    if (y > pitMax0) { const tolS = H * 0.025; const ma = 2 * cx - b; const mb = 2 * cx - a; if (b > mb + tolS) b = Math.round(mb + tolS); if (a < ma - tolS) a = Math.round(ma - tolS); }
    ea = a; eb = b;
    for (let x = a; x <= b; x++) { const i = y * w + x; if (!labels[i]) labels[i] = L.torso; }
  }
  // плечи выше подмышек, не ушедшие в руку, — торс
  const pitMax = Math.max(armInfo.A?.pit.y ?? neck, armInfo.B?.pit.y ?? neck);
  for (let y = neck + 1; y <= pitMax; y++) for (const r of rowRuns[y]!) for (let x = r.a; x <= r.b; x++) { const i = y * w + x; if (!labels[i]) labels[i] = L.torso; }
  // --- хвост: крупнейший неразмеченный остаток ниже шеи
  const seen = new Uint8Array(w * h); let tailPx: number[] = [];
  for (let s0 = (neck + 1) * w; s0 < w * h; s0++) {
    if (!mask[s0] || labels[s0] || seen[s0]) continue; const comp: number[] = []; const st = [s0]; seen[s0] = 1;
    while (st.length) { const i = st.pop()!; comp.push(i); const x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && mask[j] && !labels[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    if (comp.length > tailPx.length) tailPx = comp;
  }
  let maskN = 0; for (let i = 0; i < w * h; i++) maskN += mask[i]!;
  const hasTail = tailPx.length > maskN * 0.008;
  const tailBones: SegBone[] = [];
  if (hasTail) {
    // корень — точка хвоста, ближайшая к тазу; вдоль хвоста — геодезические расстояния (BFS внутри хвоста)
    const set = new Uint8Array(w * h); for (const i of tailPx) set[i] = 1;
    const pelvis = { x: cx, y: crotch - H * 0.05 }; let root = tailPx[0]!; let bd = Infinity;
    for (const i of tailPx) { const dd = Math.hypot(i % w - pelvis.x, ((i / w) | 0) - pelvis.y); if (dd < bd) { bd = dd; root = i; } }
    const dist = new Int32Array(w * h).fill(-1); const q = [root]; dist[root] = 0; let far = root;
    for (let k = 0; k < q.length; k++) { const i = q[k]!; if (dist[i]! > dist[far]!) far = i; const x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && set[j] && dist[j]! < 0) { dist[j] = dist[i]! + 1; q.push(j); } }
    const D = dist[far]!; const cen = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, n: 0 }));
    // центры полос геодезического расстояния → суставы хвоста
    const band = (dv: number) => Math.min(3, Math.round(dv / D * 3));
    for (const i of tailPx) { const k = band(dist[i]!); const c = cen[k]!; c.x += i % w; c.y += (i / w) | 0; c.n++; labels[i] = L[(['tail1', 'tail1', 'tail2', 'tail3'] as const)[Math.min(3, Math.floor(dist[i]! / D * 3) + 1)]!]; }
    const pts = [{ x: root % w, y: (root / w) | 0 }, ...cen.slice(1, 3).map((c) => ({ x: c.x / Math.max(1, c.n), y: c.y / Math.max(1, c.n) })), { x: far % w, y: (far / w) | 0 }];
    const tr = Math.max(4, tailPx.length / Math.max(1, D) / 2);
    (['tail1', 'tail2', 'tail3'] as const).forEach((id, k) => tailBones.push({ id, parent: k ? (['tail1', 'tail2'] as const)[k - 1]! : 'root', joint: pts[k]!, tip: pts[k + 1]!, r: tr * (1 - k * 0.2) }));
    steps.tail = `хвост: ${tailPx.length} px (${(tailPx.length / maskN * 100).toFixed(1)} % силуэта), длина ${D}px, 3 кости`;
  } else steps.tail = 'хвоста нет';
  // остатки (полупрозрачные края, мелкие куски) — метка ближайшего размеченного соседа
  const q: number[] = []; for (let i = 0; i < w * h; i++) if (labels[i]) q.push(i);
  for (let k = 0; k < q.length; k++) { const i = q[k]!; const x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && !labels[j] && img.data[j * 4 + 3]! > 0) { labels[j] = labels[i]!; q.push(j); } }

  // --- кости (пиксели исходника)
  const legW = (s: 'A' | 'B') => ank[s].med;
  bones.push({ id: 'root', parent: null, joint: { x: cx, y: crotch }, tip: { x: cx, y: crotch }, r: 0 });
  bones.push({ id: 'spine', parent: 'root', joint: { x: cx, y: crotch }, tip: { x: cx, y: neck }, r: 0 });
  bones.push({ id: 'head', parent: 'spine', joint: { x: cx, y: neck }, tip: { x: cx, y: top }, r: nW * 0.45 });
  for (const s of ['A', 'B'] as const) {
    const a = armInfo[s]; const side = s === 'A' ? -1 : 1;
    const A = a ?? (() => { const sh = { x: cx + side * hmW * 0.45, y: neck + H * 0.08 }; return { sh, el: { x: sh.x, y: sh.y + H * 0.13 }, wr: { x: sh.x, y: sh.y + H * 0.26 }, tip: { x: sh.x, y: sh.y + H * 0.33 }, thick: H * 0.05, pit: sh }; })();
    bones.push({ id: `upperArm${s}`, parent: 'spine', joint: A.sh, tip: A.el, r: A.thick * 0.85, cut: { x: A.pit.x - side * A.thick * 0.12, side, ...(a ? { axis: { x: (a.el.x - a.sh.x), y: (a.el.y - a.sh.y) } } : {}) } });
    bones.push({ id: `forearm${s}`, parent: `upperArm${s}`, joint: A.el, tip: A.wr, r: A.thick * 0.55 });
    bones.push({ id: `hand${s}`, parent: `forearm${s}`, joint: A.wr, tip: A.tip, r: A.thick * 0.55 });
    const hip = { x: legC(s, crotch + H * 0.02), y: crotch - H * 0.015 }; const kn = { x: legC(s, knee[s]), y: knee[s] }; const an = { x: legC(s, ank[s].y), y: ank[s].y };
    const footRow = legs[s].get(yb) ?? { a: an.x - 5, b: an.x + 5 }; const toe = { x: side < 0 ? footRow.a + (footRow.b - footRow.a) * 0.3 : footRow.b - (footRow.b - footRow.a) * 0.3, y: bot };
    bones.push({ id: `thigh${s}`, parent: 'root', joint: hip, tip: kn, r: legW(s) * 0.55 });
    bones.push({ id: `shin${s}`, parent: `thigh${s}`, joint: kn, tip: an, r: legW(s) * 0.5 });
    bones.push({ id: `foot${s}`, parent: `shin${s}`, joint: an, tip: toe, r: legW(s) * 0.5 });
  }
  bones.push(...tailBones);
  return { ok: true, warnings, steps, w, h, labels, top, bot, H, cx, neck, crotch, bones, tail: hasTail, armsSeparated, headBox: { x0: hx0, x1: hx1, top, neck } };
}

/** Точка со стороны верха плеча относительно оси руки (со стороны подмышки перекрытие не нужно — там торс). */
function topSide(d: P, j: P, x: number, y: number, r: number): boolean {
  const c = d.x * (y - j.y) - d.y * (x - j.x); const up = -d.x; const n = Math.hypot(d.x, d.y) || 1;
  return (c / n) * Math.sign(up || 1) >= -r * 0.15;
}

/** Слой части: её пиксели плюс диски перекрытия вокруг суставов с соседями (шов закрыт при повороте). */
export function partMask(seg: Segmentation, label: number): Uint8Array {
  const { w, h, labels, bones } = seg; const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (labels[i] === label) m[i] = 1;
  const name = LABELS[label]!;
  const own = bones.find((b) => b.id === name); const kids = bones.filter((b) => b.parent === name || (name === 'torso' && (b.parent === 'spine' || b.parent === 'root') && b.id !== 'spine'));
  const discs: { p: P; r: number; from: number[]; cut?: { x: number; side: number; axis?: P } }[] = [];
  const labelOf = (id: string): number[] => (id === 'spine' || id === 'root' ? [L.torso] : id in L ? [L[id as Label]] : []);
  if (own?.parent) discs.push({ p: own.joint, r: own.r, from: labelOf(own.parent), ...(own.cut ? { cut: own.cut } : {}) });
  for (const k of kids) discs.push({ p: k.joint, r: k.r, from: labelOf(k.id), ...(k.cut ? { cut: k.cut } : {}) });
  // полоса перекрытия вдоль всей границы с соседями по скелету: при сглаживании краёв не видно шва
  const nb = new Set<number>(discs.flatMap((d) => d.from)); const band = Math.max(2, Math.round(seg.H * 0.01));
  if (nb.size) {
    const dist = new Int16Array(w * h).fill(-1); const q: number[] = [];
    for (let i = 0; i < w * h; i++) if (labels[i] === label) { dist[i] = 0; q.push(i); }
    for (let k = 0; k < q.length; k++) { const i = q[k]!; if (dist[i]! >= band) continue; const x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && dist[j]! < 0 && nb.has(labels[j]!)) { dist[j] = dist[i]! + 1; m[j] = 1; q.push(j); } }
  }
  for (const d of discs) {
    if (d.r <= 0) continue; const r = Math.ceil(d.r);
    for (let y = Math.max(0, Math.floor(d.p.y - r)); y <= Math.min(h - 1, d.p.y + r); y++) for (let x = Math.max(0, Math.floor(d.p.x - r)); x <= Math.min(w - 1, d.p.x + r); x++) {
      const i = y * w + x; if ((x - d.p.x) ** 2 + (y - d.p.y) ** 2 <= d.r * d.r && d.from.includes(labels[i]!) && (!d.cut || ((x - d.cut.x) * d.cut.side >= 0 && (!d.cut.axis || topSide(d.cut.axis, d.p, x, y, d.r))))) m[i] = 1;
    }
  }
  return m;
}
