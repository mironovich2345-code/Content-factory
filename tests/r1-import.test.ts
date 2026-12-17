import { describe, expect, it } from 'vitest';
import { anchors, components, figures, gridOrder, headBox, objectCheck, sheetCheck, silhouette } from '../r1/engine/importer.js';

// синтетический растр: белый фон, фигуры — заливки цветом с тёмным контуром
function raster(w: number, h: number, paint: (x: number, y: number) => [number, number, number, number] | undefined) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(paint(x, y) ?? [255, 255, 255, 255], (y * w + x) * 4);
  return { w, h, data };
}
const disc = (cx: number, cy: number, r: number) => (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

describe('R1 импорт ассетов', () => {
  it('лист 3×3: фон удаляется, 9 фигур в порядке слева-направо сверху-вниз, спутники присоединяются', () => {
    const cs: { cx: number; cy: number; r: number }[] = []; for (let i = 0; i < 9; i++) cs.push({ cx: 50 + (i % 3) * 100, cy: 50 + Math.floor(i / 3) * 100, r: 30 });
    const img = raster(300, 300, (x, y) => { if (disc(80, 22, 4)(x, y)) return [20, 20, 200, 255]; /* «слеза» у первой фигуры */ for (const [i, c] of cs.entries()) if (disc(c.cx, c.cy, c.r)(x, y)) return [i * 20, 120, 60, 255]; return undefined; });
    const s = silhouette(img); expect(s.mode).toBe('flood');
    const figs = gridOrder(figures(components(s.mask, img.w, img.h, 4), 4)).flat();
    expect(figs).toHaveLength(9); expect(sheetCheck(figs, 9)).toEqual([]);
    expect(figs.map((b) => Math.round((b.x0 + b.x1) / 200))).toEqual([0, 1, 1, 0, 1, 1, 0, 1, 1].map((_, i) => Math.round((50 + (i % 3) * 100) / 100)));
    expect(figs[0]!.x1).toBeGreaterThanOrEqual(83); // слеза вошла в первую фигуру
    expect(sheetCheck(figs.slice(0, 8), 9)[0]).toContain('ожидалось 9');
  });
  it('прозрачный фон: маска по альфе; разный масштаб на листе — предупреждение', () => {
    const img = { w: 200, h: 100, data: new Uint8Array(200 * 100 * 4) };
    for (let y = 0; y < 100; y++) for (let x = 0; x < 200; x++) if (disc(50, 50, 30)(x, y) || disc(150, 50, 15)(x, y)) img.data.set([200, 100, 50, 255], (y * 200 + x) * 4);
    const s = silhouette(img); expect(s.mode).toBe('alpha');
    const figs = figures(components(s.mask, 200, 100, 4), 2); expect(figs).toHaveLength(2);
    expect(sheetCheck(figs, 2).join()).toContain('15 %');
  });
  it('голова и шея по силуэту, хват предмета по центру масс', () => {
    // голова-круг r=20 над узкой шеей и широким телом
    const img = raster(120, 200, (x, y) => (disc(60, 30, 20)(x, y) || (y >= 48 && y < 58 && Math.abs(x - 60) < 6) || (y >= 58 && y < 190 && Math.abs(x - 60) < 30) ? [180, 90, 40, 255] : undefined));
    const s = silhouette(img); const b = figures(components(s.mask, 120, 200, 4), 2)[0]!;
    const hb = headBox(s.mask, 120, b);
    expect(hb.top).toBe(10); expect(hb.neck).toBeGreaterThanOrEqual(48); expect(hb.neck).toBeLessThan(58);
    expect(hb.x1 - hb.x0).toBeGreaterThanOrEqual(38); expect(hb.x1 - hb.x0).toBeLessThanOrEqual(41);
    const a = anchors(s.mask, 120, b); expect(a.base).toEqual({ x: 60, y: 189 }); expect(Math.abs(a.grip.x - 60)).toBeLessThan(1);
    expect(objectCheck(s.mask, 120, 200, b)).toEqual([]);
  });
});

describe('R1 путь R v2: попиксельная разметка A-позы', async () => {
  const { segment, partMask, LABELS } = await import('../r1/engine/segment.js');
  // синтетическая фигура: голова, шея, торс, руки по диагонали с просветом, раздельные ноги, хвост справа у бедра
  const W = 400; const Hh = 600;
  const seg2 = (px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number) => { const dx = bx - ax; const dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2 <= r * r; };
  const inside = (x: number, y: number) =>
    (x - 200) ** 2 + (y - 90) ** 2 <= 70 ** 2 || (Math.abs(x - 200) < 22 && y >= 150 && y < 180) || (Math.abs(x - 200) < 70 && y >= 175 && y < 380)
    || seg2(x, y, 140, 195, 50, 330, 16) || seg2(x, y, 260, 195, 350, 330, 16)
    || (x >= 140 && x < 190 && y >= 370 && y < 580) || (x >= 210 && x < 260 && y >= 370 && y < 580) || seg2(x, y, 250, 360, 345, 470, 22);
  const img = { w: W, h: Hh, data: new Uint8Array(W * Hh * 4) }; const mask = new Uint8Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (inside(x, y)) { img.data.set([200, 120, 60, 255], (y * W + x) * 4); mask[y * W + x] = 1; }
  const s = segment(img, mask);
  it('находит шею, подмышки, пах, руки по диагонали и хвост', () => {
    expect(s.ok).toBe(true); expect(s.armsSeparated).toBe(true); expect(s.tail).toBe(true);
    expect(s.neck).toBeGreaterThan(140); expect(s.neck).toBeLessThan(182);
    expect(s.crotch).toBeGreaterThan(360); expect(s.crotch).toBeLessThan(385);
    const ua = s.bones.find((b) => b.id === 'upperArmA')!; expect(ua.tip.x).toBeLessThan(ua.joint.x); expect(ua.tip.y).toBeGreaterThan(ua.joint.y); // вниз-влево
    const hb = s.bones.find((b) => b.id === 'handB')!; expect(hb.tip.x).toBeGreaterThan(330);
  });
  it('каждая часть получила пиксели, хвост не ушёл в ногу, слои перекрываются у суставов', () => {
    const count = (l: number) => { let n = 0; for (const v of s.labels) if (v === l) n++; return n; };
    for (let l = 1; l < LABELS.length; l++) expect(count(l), LABELS[l]).toBeGreaterThan(20);
    const at = (x: number, y: number) => LABELS[s.labels[y * W + x]!];
    expect(at(330, 455)).toMatch(/^tail/); expect(at(235, 470)).toMatch(/^(thigh|shin)B$/); expect(at(200, 80)).toBe('head'); expect(at(200, 300)).toBe('torso');
    const torso = partMask(s, LABELS.indexOf('torso')); let extra = 0; for (let i = 0; i < torso.length; i++) if (torso[i] && s.labels[i] !== LABELS.indexOf('torso')) extra++;
    expect(extra).toBeGreaterThan(0); // перекрытие с соседями
  });
});
