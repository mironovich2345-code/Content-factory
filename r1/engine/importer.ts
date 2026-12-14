// Импорт внешних ассетов (не зависит от генератора): маска силуэта, разрезка листов на фигуры,
// порядок в сетке, обрезка полей, проверки пригодности для рига. Чистые функции над RGBA-растром.
export interface Raster { w: number; h: number; data: Uint8Array | Uint8ClampedArray }
export interface Box { x0: number; y0: number; x1: number; y1: number; area: number }

/** Маска объекта: прозрачность, иначе заливка однотонного фона от краёв (контур персонажа её останавливает). */
export function silhouette(img: Raster, tol = 40): { mask: Uint8Array; mode: 'alpha' | 'flood'; bg?: [number, number, number] } {
  const { w, h, data } = img; const mask = new Uint8Array(w * h);
  let transparentEdge = 0; let edge = 0;
  for (let x = 0; x < w; x += 4) for (const y of [0, h - 1]) { edge++; if (data[(y * w + x) * 4 + 3]! < 16) transparentEdge++; }
  if (transparentEdge / edge > 0.9) { for (let i = 0; i < w * h; i++) mask[i] = data[i * 4 + 3]! > 40 ? 1 : 0; return { mask, mode: 'alpha' }; }
  const bg: [number, number, number] = [data[0]!, data[1]!, data[2]!];
  const near = (i: number) => Math.abs(data[i * 4]! - bg[0]) + Math.abs(data[i * 4 + 1]! - bg[1]) + Math.abs(data[i * 4 + 2]! - bg[2]) < tol;
  mask.fill(1); const st: number[] = [];
  for (let x = 0; x < w; x++) st.push(x, (h - 1) * w + x); for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1);
  while (st.length) { const i = st.pop()!; if (!mask[i] || !near(i)) continue; mask[i] = 0; const x = i % w; if (x > 0) st.push(i - 1); if (x < w - 1) st.push(i + 1); if (i >= w) st.push(i - w); if (i < w * (h - 1)) st.push(i + w); }
  return { mask, mode: 'flood', bg };
}

/** Связные области маски (4-связность) с отбрасыванием мусора меньше minArea пикселей. */
export function components(mask: Uint8Array, w: number, h: number, minArea: number): Box[] {
  const lab = new Int32Array(w * h); const out: Box[] = []; let id = 0; const st: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || lab[s]) continue; id++; lab[s] = id; st.push(s); const b: Box = { x0: w, y0: h, x1: 0, y1: 0, area: 0 };
    while (st.length) { const i = st.pop()!; const x = i % w; const y = (i / w) | 0; b.area++; if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && mask[j] && !lab[j]) { lab[j] = id; st.push(j); } }
    if (b.area >= minArea) out.push(b);
  }
  return out;
}

const gap = (a: Box, b: Box) => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1), Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), area: a.area + b.area });

/**
 * Фигуры листа: области, между которыми меньше joinPx, сливаются (оторванные уши, блики, усы);
 * мелкие «спутники» (< 15 % площади крупнейшей фигуры) присоединяются к ближайшей фигуре.
 */
export function figures(boxes: Box[], joinPx: number): Box[] {
  const bs = [...boxes]; let changed = true;
  while (changed) { changed = false; outer: for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) if (gap(bs[i]!, bs[j]!) <= joinPx) { bs[i] = union(bs[i]!, bs[j]!); bs.splice(j, 1); changed = true; break outer; } }
  const big = Math.max(0, ...bs.map((b) => b.area)); const main = bs.filter((b) => b.area >= big * 0.15); const small = bs.filter((b) => b.area < big * 0.15);
  for (const s of small) { if (!main.length) break; let bi = 0; let bg = Infinity; main.forEach((m, k) => { const g = gap(m, s); if (g < bg) { bg = g; bi = k; } }); main[bi] = union(main[bi]!, s); }
  return main;
}

/** Порядок листа: строки по вертикали (кластеры по центру), внутри строки — слева направо. */
export function gridOrder(bs: Box[]): Box[][] {
  const sorted = [...bs].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1)); const rows: Box[][] = [];
  for (const b of sorted) { const cy = (b.y0 + b.y1) / 2; const row = rows.find((r) => { const r0 = r[0]!; return cy >= r0.y0 && cy <= r0.y1; }); if (row) row.push(b); else rows.push([b]); }
  return rows.map((r) => r.sort((a, b) => a.x0 - b.x0));
}

/** Проверки листа: ожидаемое число фигур и разброс размеров (генератор «плывёт» масштабом). */
export function sheetCheck(bs: Box[], expected: number): string[] {
  const w: string[] = [];
  if (bs.length !== expected) w.push(`найдено фигур ${bs.length}, ожидалось ${expected}`);
  const hs = bs.map((b) => b.y1 - b.y0).sort((a, b) => a - b); const med = hs[Math.floor(hs.length / 2)] ?? 0;
  const off = bs.filter((b) => Math.abs((b.y1 - b.y0) - med) > med * 0.15).length;
  if (off) w.push(`${off} фигур отличаются по высоте от медианы больше чем на 15 % — масштаб на листе не одинаков`);
  return w;
}

/** Проверки одиночного объекта: касание краёв, поля, доля фона. */
export function objectCheck(mask: Uint8Array, w: number, h: number, b: Box): string[] {
  const out: string[] = [];
  if (b.x0 <= 1 || b.y0 <= 1 || b.x1 >= w - 2 || b.y1 >= h - 2) out.push('объект касается края картинки — возможно обрезан');
  const fill = b.area / ((b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1)); if (fill < 0.12) out.push(`очень разреженный силуэт (${Math.round(fill * 100)} % рамки) — проверьте фон`);
  let fg = 0; for (let i = 0; i < w * h; i++) fg += mask[i]!; if (fg / (w * h) > 0.92) out.push('фон не отделился (нет прозрачности и однотонного фона)');
  return out;
}

/** Опорные точки предмета: центр масс (точка хвата по умолчанию) и середина основания. */
export function anchors(mask: Uint8Array, w: number, b: Box): { grip: { x: number; y: number }; base: { x: number; y: number } } {
  let sx = 0; let sy = 0; let n = 0;
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (mask[y * w + x]) { sx += x; sy += y; n++; }
  return { grip: { x: sx / Math.max(1, n), y: sy / Math.max(1, n) }, base: { x: (b.x0 + b.x1) / 2, y: b.y1 } };
}

/** Голова по силуэту: от верха до самой узкой строки (шея) в верхних 45 %, ширина — участок через ось. */
export function headBox(mask: Uint8Array, w: number, b: Box): { x0: number; x1: number; top: number; neck: number } {
  const cx = Math.round((b.x0 + b.x1) / 2); const H = b.y1 - b.y0;
  const runAt = (y: number) => { if (!mask[y * w + cx]) return undefined; let a = cx; let z = cx; while (a > b.x0 && mask[y * w + a - 1]) a--; while (z < b.x1 && mask[y * w + z + 1]) z++; return { a, z }; };
  let hmax = 0; let hmaxY = b.y0;
  for (let y = b.y0; y < b.y0 + H * 0.22; y++) { const r = runAt(y); if (r && r.z - r.a > hmax) { hmax = r.z - r.a; hmaxY = y; } }
  let neck = hmaxY; let nw = Infinity;
  for (let y = hmaxY; y < b.y0 + H * 0.45; y++) { const r = runAt(y); const ww = r ? r.z - r.a : Infinity; if (ww < nw) { nw = ww; neck = y; } if (r && ww > hmax * 1.25) break; }
  let x0 = cx; let x1 = cx; for (let y = b.y0; y <= neck; y++) { const r = runAt(y); if (r) { x0 = Math.min(x0, r.a); x1 = Math.max(x1, r.z); } }
  return { x0, x1, top: b.y0, neck };
}

/** Центр тёмных пикселей в нижней центральной части головы — положение рта. */
export function mouthSpot(img: Raster, mask: Uint8Array, hb: { x0: number; x1: number; top: number; neck: number }): { x: number; y: number } | undefined {
  const { w, data } = img; const W = hb.x1 - hb.x0; const H = hb.neck - hb.top; let sx = 0; let sy = 0; let n = 0;
  for (let y = Math.round(hb.top + H * 0.55); y < hb.top + H * 0.88; y++) for (let x = Math.round(hb.x0 + W * 0.33); x < hb.x0 + W * 0.67; x++) {
    const i = y * w + x; if (!mask[i]) continue; const l = (data[i * 4]! * 0.3 + data[i * 4 + 1]! * 0.59 + data[i * 4 + 2]! * 0.11);
    if (l < 80) { sx += x; sy += y; n++; }
  }
  return n > 6 ? { x: sx / n, y: sy / n } : undefined;
}
