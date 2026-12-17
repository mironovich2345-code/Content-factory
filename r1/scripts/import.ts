/**
 * R1-P1: импорт внешних ассетов (путь R). Не зависит от генератора картинок: принимает PNG/WebP/JPEG,
 * прозрачный фон или ровный однотонный фон, листы (выражения, рты) и отдельные картинки (база, позы, предметы, задник).
 *   npx tsx r1/scripts/import.ts <assets-in/вселенная> <выход> [--height 460]
 * Структура входа — docs/R1-P1-ASSET-SPEC.md §6. Необязательный manifest.json во входной папке переопределяет
 * размеры предметов, раскладку мебели, линию пола и т. п.
 * Выход: <выход>/public/assets/<вселенная>/… (вырезанные PNG), <выход>/characters/<id>.character.json,
 * <выход>/universe.json (окружения и каталог предметов для cf-scene/1), import-report.json и debug/*.png.
 * Код не знает конкретных персонажей: всё выводится из силуэта и порядка в листе.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { autorig } from '../engine/autorig.js';
import { LABELS, partMask, segment, type Segmentation } from '../engine/segment.js';
import { characterFromSegmentation, findFace, type FaceFound } from '../engine/segchar.js';
import { anchors, components, figures, gridOrder, headBox, objectCheck, sheetCheck, silhouette, type Box, type Raster } from '../engine/importer.js';
import { CharacterSchema, type Character } from '../engine/schema.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const HEIGHT = Number(flag('--height') ?? 460);
const [IN, OUT] = args;
if (!IN || !OUT) { console.error('import <assets-in/вселенная> <выход> [--height 460]'); process.exit(2); }
const UNI = path.basename(path.resolve(IN)).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
const PUB = path.join(OUT, 'public'); const ASSETS = `assets/${UNI}`;
const DBG = path.join(OUT, 'debug'); const TMP = path.join(OUT, '.tmp');
for (const d of [PUB, DBG, TMP, path.join(OUT, 'characters')]) mkdirSync(d, { recursive: true });
/** Правка картинки мебели: clear — прозрачный прямоугольник, copy — перенос прямоугольника (закрасить место убранной детали). */
type Edit = { clear: [number, number, number, number] } | { copy: { from: [number, number, number, number]; to: [number, number] } };
interface CharManifest {
  name?: string; height?: number;
  /** Листы: сетка (столбцы, строки) вместо автопоиска фигур; names — имя слота по порядку, null — слот отклонён. */
  expressions?: { grid?: [number, number]; names?: (string | null)[] };
  mouths?: { grid?: [number, number]; names?: (string | null)[]; derive?: Record<string, { from: string; scale?: number }> };
  /** Позы: жест скелета для плавного перехода; faceOverlay — заменять голову позы эмоцией (по умолчанию — по качеству совмещения). */
  poses?: Record<string, { gesture?: { name: string; hand?: 'A' | 'B' | 'both' }; faceOverlay?: boolean }>;
  rejected?: Record<string, string>;
}
const manifest = (existsSync(path.join(IN, 'manifest.json')) ? JSON.parse(readFileSync(path.join(IN, 'manifest.json'), 'utf8')) : {}) as {
  floor?: number; worldW?: number; backdropDepth?: number;
  props?: Record<string, { height?: number; grip?: { x: number; y: number }; pickable?: boolean; ref?: string }>;
  furniture?: Record<string, { x?: number; height?: number; depth?: number; z?: number; lift?: number; bottom?: number; blur?: number; edits?: Edit[]; from?: string; crop?: [number, number, number, number]; note?: string }>;
  characters?: Record<string, CharManifest>;
};

// ---------- растры
const IMG_EXT = /\.(png|webp|jpe?g)$/i;
let tmpN = 0;
function load(file: string, maxH?: number): Raster {
  const raw = path.join(TMP, `${tmpN++}.rgba`);
  const out = execFileSync('python3', ['-I', path.join(HERE, 'img.py'), 'decode', file, raw, ...(maxH ? [String(maxH)] : [])], { encoding: 'utf8' }).trim().split(/\s+/).map(Number);
  return { w: out[0]!, h: out[1]!, data: new Uint8Array(readFileSync(raw)) };
}
function save(img: Raster, file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const raw = path.join(TMP, `${tmpN++}.rgba`); writeFileSync(raw, img.data);
  execFileSync('python3', ['-I', path.join(HERE, 'img.py'), 'encode', raw, String(img.w), String(img.h), file]);
}
/** Вырезка рамки с прозрачностью вне маски (фон убран) и полем pad. */
function cut(img: Raster, mask: Uint8Array, b: Box, pad = 2): Raster {
  const x0 = Math.max(0, b.x0 - pad); const y0 = Math.max(0, b.y0 - pad); const x1 = Math.min(img.w - 1, b.x1 + pad); const y1 = Math.min(img.h - 1, b.y1 + pad);
  const w = x1 - x0 + 1; const h = y1 - y0 + 1; const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y + y0) * img.w + (x + x0); const o = (y * w + x) * 4;
    if (!mask[i]) continue; data.set(img.data.subarray(i * 4, i * 4 + 4), o);
  }
  return { w, h, data };
}
/** Вырезка заданного окна (может выходить за картинку — там прозрачно). */
function cutAt(img: Raster, mask: Uint8Array, x0: number, x1: number, y0: number, y1: number): Raster {
  const w = x1 - x0 + 1; const h = y1 - y0 + 1; const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const X = x + x0; const Y = y + y0; if (X < 0 || Y < 0 || X >= img.w || Y >= img.h) continue; const i = Y * img.w + X; if (mask[i]) data.set(img.data.subarray(i * 4, i * 4 + 4), (y * w + x) * 4); }
  return { w, h, data };
}
/** Только фигуры, попавшие в рамку b (маска соседних фигур листа обнуляется). */
function maskIn(mask: Uint8Array, w: number, b: Box): Uint8Array {
  const m = new Uint8Array(mask.length); for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) m[y * w + x] = mask[y * w + x]!; return m;
}
function split(img: Raster) {
  const sil = silhouette(img); const big = Math.max(img.w, img.h);
  const comps = components(sil.mask, img.w, img.h, Math.round(img.w * img.h * 0.00004) + 4);
  const figs = gridOrder(figures(comps, Math.round(big * 0.012))).flat();
  return { ...sil, figs };
}

// ---------- отладочные картинки: рамки, линии, точки поверх копии
function canvasOf(img: Raster): Raster { // прозрачное — на светло-серую клетку, чтобы было видно вырезку
  const d = new Uint8Array(img.data); for (let i = 0; i < img.w * img.h; i++) { const a = d[i * 4 + 3]! / 255; const bg = (((i % img.w) >> 5) + ((i / img.w) >> 5)) % 2 ? 236 : 250; for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.round(d[i * 4 + c]! * a + bg * (1 - a)); d[i * 4 + 3] = 255; }
  return { w: img.w, h: img.h, data: d };
}
function dot(c: Raster, x: number, y: number, r: number, col: [number, number, number]) {
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = Math.round(x + dx); const Y = Math.round(y + dy); if (X < 0 || Y < 0 || X >= c.w || Y >= c.h || dx * dx + dy * dy > r * r) continue; c.data.set([...col, 255], (Y * c.w + X) * 4); }
}
function line(c: Raster, a: { x: number; y: number }, b: { x: number; y: number }, r: number, col: [number, number, number]) {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y))); for (let i = 0; i <= n; i++) dot(c, a.x + (b.x - a.x) * i / n, a.y + (b.y - a.y) * i / n, r, col);
}
function rect(c: Raster, b: Box, r: number, col: [number, number, number]) {
  const p = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }]; for (let i = 0; i < 4; i++) line(c, p[i]!, p[(i + 1) % 4]!, r, col);
}
/** Поиск картинки-шаблона в другой картинке (img.py register): масштаб, поворот (°, против часовой), центр рамки шаблона в цели. */
type Reg = { s: number; rot: number; x: number; y: number; score: number; tcx: number; tcy: number };
function register(tplFile: string, b: { x0: number; y0: number; x1: number; y1: number }, target: string, smin: number, smax: number, rmax: number): Reg {
  const out = JSON.parse(execFileSync('python3', ['-I', path.join(HERE, 'img.py'), 'register', tplFile, `${Math.round(b.x0)},${Math.round(b.y0)},${Math.round(b.x1)},${Math.round(b.y1)}`, target, String(smin), String(smax), String(rmax)], { encoding: 'utf8' })) as Omit<Reg, 'tcx' | 'tcy'>;
  return { ...out, tcx: Math.round(b.x0) + (Math.round(b.x1) - Math.round(b.x0) + 1) / 2, tcy: Math.round(b.y0) + (Math.round(b.y1) - Math.round(b.y0) + 1) / 2 };
}
/** Открытый рот рядом с ожидаемой точкой: связная область красно-розовых пикселей (полость, язык) — рамка с контуром губ. */
function mouthBlob(img: Raster, cx: number, cy: number, rad: number): Box | undefined {
  const { w, h, data } = img; const R = Math.ceil(rad); const hit = new Uint8Array(w * h);
  const isM = (i: number) => { const r = data[i * 4]!; const g = data[i * 4 + 1]!; const b = data[i * 4 + 2]!; return data[i * 4 + 3]! > 200 && r > 70 && r > g + 35 && b >= g * 0.72; };
  for (let y = Math.max(0, Math.round(cy - R)); y <= Math.min(h - 1, cy + R); y++) for (let x = Math.max(0, Math.round(cx - R)); x <= Math.min(w - 1, cx + R); x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= R * R && isM(y * w + x)) hit[y * w + x] = 1;
  let best: (Box & { d: number }) | undefined; const seen = new Uint8Array(w * h);
  for (let s0 = 0; s0 < hit.length; s0++) {
    if (!hit[s0] || seen[s0]) continue; const b = { x0: w, y0: h, x1: 0, y1: 0, area: 0, d: 0 }; const st = [s0]; seen[s0] = 1;
    while (st.length) { const i = st.pop()!; const x = i % w; const y = (i / w) | 0; b.area++; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); for (const j of [i - 1, i + 1, i - w, i + w]) if (hit[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    b.d = Math.hypot((b.x0 + b.x1) / 2 - cx, (b.y0 + b.y1) / 2 - cy) - Math.sqrt(b.area);
    if (b.area > rad * rad * 0.02 && (!best || b.d < best.d)) best = b;
  }
  if (!best) return undefined;
  const ow = Math.max(3, (best.x1 - best.x0) * 0.12); // контур губ вокруг полости
  return { x0: Math.round(best.x0 - ow), y0: Math.round(best.y0 - ow), x1: Math.round(best.x1 + ow), y1: Math.round(best.y1 + ow), area: best.area };
}
/** Наложение картинки (масштаб s, ближайший пиксель) на отладочный холст; ghost — доля прозрачности. */
function blit(c: Raster, img: Raster, at: { x: number; y: number }, s: number, ghost = 0) {
  const W = Math.round(img.w * s); const Hh = Math.round(img.h * s);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const X = Math.round(at.x + x); const Y = Math.round(at.y + y); if (X < 0 || Y < 0 || X >= c.w || Y >= c.h) continue;
    const si = (Math.min(img.h - 1, Math.floor(y / s)) * img.w + Math.min(img.w - 1, Math.floor(x / s))) * 4; const a = img.data[si + 3]! / 255 * (1 - ghost); if (a <= 0) continue;
    const o = (Y * c.w + X) * 4; for (let q = 0; q < 3; q++) c.data[o + q] = Math.round(img.data[si + q]! * a + c.data[o + q]! * (1 - a));
  }
}
const PALETTE: [number, number, number][] = [[230, 57, 70], [42, 157, 143], [38, 70, 83], [244, 162, 97], [131, 56, 236], [58, 134, 255], [255, 0, 110], [6, 214, 160], [17, 138, 178]];

// ---------- отчёт
type Rep = { file: string; ok: boolean; notes: string[]; info?: string[] };
const report: Rep[] = [];
const rep = (file: string, notes: string[], fatal = false) => { report.push({ file: path.relative(IN, file), ok: !fatal, notes }); console.log(`${fatal ? 'FAIL' : notes.length ? 'WARN' : 'OK  '} ${path.relative(IN, file)}${notes.length ? ' — ' + notes.join('; ') : ''}`); };
const find = (dir: string, base: string) => ['png', 'webp', 'jpg', 'jpeg'].map((e) => path.join(dir, `${base}.${e}`)).find(existsSync);
const listImgs = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => IMG_EXT.test(f)).sort() : []);

const EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'scared', 'thinking', 'embarrassed', 'blink'];
const VISEMES = ['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Лист или папка отдельных картинок → именованные вырезки (порядок листа фиксирован спецификацией). */
type SheetItem = { name: string; img: Raster; mask: Uint8Array; box: Box; file: string };
/** Лист по сетке: фигура слота — всё непрозрачное в ячейке (рамка по маске); касание границы ячейки — замечание. */
function gridFigs(mask: Uint8Array, w: number, h: number, cols: number, rows: number, notes: string[]): Box[] {
  const out: Box[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const X0 = Math.round(c * w / cols); const X1 = Math.round((c + 1) * w / cols) - 1; const Y0 = Math.round(r * h / rows); const Y1 = Math.round((r + 1) * h / rows) - 1;
    let x0 = X1; let y0 = Y1; let x1 = X0; let y1 = Y0; let n = 0; let edge = 0;
    for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) { if (!mask[y * w + x]) continue; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (x === X0 || x === X1 || y === Y0 || y === Y1) edge++; }
    if (edge > 3) notes.push(`слот ${r * cols + c + 1}: фигура касается границы ячейки (${edge} px) — возможна обрезка`);
    out.push({ x0, y0, x1, y1, area: n });
  }
  return out;
}
function sheetItems(dir: string, sheet: string, names: (string | null)[], grid?: [number, number]): SheetItem[] {
  const out: SheetItem[] = [];
  const sf = find(dir, sheet);
  if (sf && grid) {
    const img = load(sf); const sil = silhouette(img); const notes: string[] = [];
    const figs = gridFigs(sil.mask, img.w, img.h, grid[0], grid[1], notes);
    const dbg = canvasOf(img); figs.forEach((b, i) => { if (b.area) rect(dbg, b, Math.max(2, img.w / 400), names[i] ? PALETTE[i % PALETTE.length]! : [120, 120, 120]); });
    save(dbg, path.join(DBG, `${path.basename(dir)}-${sheet}-split.png`));
    figs.forEach((b, i) => { const nm = names[i]; if (!b.area) notes.push(`слот ${i + 1}: пусто`); else if (nm) out.push({ name: nm, img, mask: maskIn(sil.mask, img.w, b), box: b, file: sf }); else notes.push(`слот ${i + 1}: отклонён (manifest)`); });
    rep(sf, notes, out.length === 0); report.at(-1)!.info = [`сетка ${grid[0]}×${grid[1]}: ${names.map((n, i) => `${i + 1}=${n ?? '—'}`).join(', ')}`];
    return out;
  }
  if (sf) {
    const img = load(sf); const s = split(img); const notes = [`фон: ${s.mode === 'alpha' ? 'прозрачный' : 'однотонный, удалён заливкой'}`, ...sheetCheck(s.figs, names.length)];
    const dbg = canvasOf(img); s.figs.forEach((b, i) => rect(dbg, b, Math.max(2, img.w / 400), PALETTE[i % PALETTE.length]!));
    save(dbg, path.join(DBG, `${path.basename(dir)}-${sheet}-split.png`));
    s.figs.slice(0, names.length).forEach((b, i) => { const nm = names[i]; if (nm) out.push({ name: nm, img, mask: maskIn(s.mask, img.w, b), box: b, file: sf }); });
    rep(sf, notes.slice(1), s.figs.length < names.length);
  } else if (existsSync(path.join(dir, sheet))) {
    for (const f of listImgs(path.join(dir, sheet))) {
      const name = f.replace(IMG_EXT, ''); if (!names.includes(name)) { rep(path.join(dir, sheet, f), [`неизвестное имя «${name}», ожидается одно из ${names.join(', ')}`]); continue; }
      const img = load(path.join(dir, sheet, f)); const s = split(img); const b = s.figs.sort((a, c) => c.area - a.area)[0];
      if (!b) { rep(path.join(dir, sheet, f), ['объект не найден'], true); continue; }
      out.push({ name, img, mask: maskIn(s.mask, img.w, b), box: b, file: path.join(dir, sheet, f) }); rep(path.join(dir, sheet, f), objectCheck(s.mask, img.w, img.h, b));
    }
  }
  return out;
}

/** Диагностика разметки: цвет каждой части поверх картинки, кости, диски перекрытия суставов, лицо; лист слоёв. */
const LABEL_COL: [number, number, number][] = [[0, 0, 0], [255, 214, 10], [58, 134, 255], [230, 57, 70], [255, 120, 80], [255, 190, 150], [131, 56, 236], [180, 120, 255], [220, 190, 255], [6, 214, 160], [60, 180, 120], [20, 120, 90], [255, 0, 110], [200, 60, 140], [140, 30, 90], [17, 138, 178], [60, 170, 210], [120, 210, 240]];
function debugSegmentation(img: Raster, seg: Segmentation, face: FaceFound | undefined, boxes: Record<number, Box>, cid: string) {
  const c = canvasOf(img); const th = Math.max(2, img.h / 450);
  for (let i = 0; i < seg.labels.length; i++) { const l = seg.labels[i]!; if (!l || img.data[i * 4 + 3]! < 40) continue; const col = LABEL_COL[l]!; for (let k = 0; k < 3; k++) c.data[i * 4 + k] = Math.round(c.data[i * 4 + k]! * 0.45 + col[k]! * 0.55); }
  const seg2 = canvasOf(img);
  for (const b of seg.bones) {
    if (b.id === 'root') continue;
    for (const cv of [c, seg2]) { line(cv, b.joint, b.tip, th, [20, 20, 20]); dot(cv, b.joint.x, b.joint.y, th * 2.6, [255, 255, 255]); dot(cv, b.joint.x, b.joint.y, th * 1.7, [230, 57, 70]); }
    if (b.r > 0) for (let a = 0; a < 64; a++) { const t = a / 64 * Math.PI * 2; dot(seg2, b.joint.x + Math.cos(t) * b.r, b.joint.y + Math.sin(t) * b.r, th * 0.5, [58, 134, 255]); }
  }
  if (face) for (const [b, col] of [[face.eyeL, [6, 214, 160]], [face.eyeR, [6, 214, 160]], [face.nose, [255, 190, 0]], [face.mouth, [255, 0, 110]]] as const) if (b) rect(c, { ...b, area: 0 }, th * 0.7, col as [number, number, number]);
  save(c, path.join(DBG, `${cid}-segmentation.png`)); save(seg2, path.join(DBG, `${cid}-skeleton.png`));
  // лист слоёв: каждая часть отдельно на клетке (рамки — из исходника, масштаб 1:1, раскладка «взрыв»)
  const pad = Math.round(img.h * 0.03); const ex = canvasOf({ w: img.w + pad * 4, h: img.h + pad * 4, data: new Uint8Array((img.w + pad * 4) * (img.h + pad * 4) * 4) });
  for (const [k, b] of Object.entries(boxes)) {
    const l = Number(k); const m = partMask(seg, l); const bone = seg.bones.find((q) => q.id === (LABELS[l] === 'torso' ? 'spine' : LABELS[l]));
    const dx = bone ? Math.round((bone.joint.x - seg.cx) * 0.16) + pad * 2 : pad * 2; const dy = bone ? Math.round((bone.joint.y - (seg.top + seg.bot) / 2) * 0.12) + pad * 2 : pad * 2;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) { const i = y * img.w + x; if (!m[i]) continue; const a = img.data[i * 4 + 3]! / 255; const o = ((y + dy) * ex.w + (x + dx)) * 4; for (let q = 0; q < 3; q++) ex.data[o + q] = Math.round(img.data[i * 4 + q]! * a + ex.data[o + q]! * (1 - a)); }
    rect(ex, { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy, area: 0 }, Math.max(1, th * 0.5), LABEL_COL[l]!);
  }
  save(ex, path.join(DBG, `${cid}-layers.png`));
}

// ---------- персонажи
const charsDir = path.join(IN, 'characters');
const characters: string[] = [];
for (const id of existsSync(charsDir) ? readdirSync(charsDir).sort() : []) {
  const dir = path.join(charsDir, id); const baseF = find(dir, 'base');
  if (!baseF) { rep(dir, ['нет base.png (C1) — персонаж пропущен'], true); continue; }
  const cid = id.toLowerCase().replace(/[^a-z0-9-]+/g, '-'); const A = `${ASSETS}/chars/${cid}`;
  // база: вырезка с прозрачностью в полном разрешении (это и есть слои), анализ — на уменьшенной копии
  const full = load(baseF); const s = split(full); const body = s.figs.sort((a, b) => b.area - a.area)[0];
  if (!body) { rep(baseF, ['силуэт не найден'], true); continue; }
  const bmask = maskIn(s.mask, full.w, body); const cutout = cut(full, bmask, { x0: 0, y0: 0, x1: full.w - 1, y1: full.h - 1, area: 0 }, 0);
  save(cutout, path.join(PUB, A, 'base.png'));
  const notes = objectCheck(s.mask, full.w, full.h, body);
  if (s.figs.length > 1) notes.push(`вне персонажа найдено ещё ${s.figs.length - 1} объект(ов) — отброшены`);
  const height = manifest.characters?.[id]?.height ?? HEIGHT;
  const meta = { id: cid, name: manifest.characters?.[id]?.name ?? id, height, license: 'владелец (внешняя генерация)', ref: path.relative(IN, baseF) };
  // путь R v2: попиксельная разметка на части в полном разрешении; при неудаче — v1 (отсечение многоугольниками)
  const seg = segment(cutout, bmask);
  let faceF: FaceFound | undefined;
  let ch: Character; let S: number; let toC: (x: number, y: number) => { x: number; y: number }; let info: string[];
  if (seg.ok) {
    const face = findFace(cutout, seg); faceF = face; const boxes: Record<number, Box> = {};
    const layerOf = (label: number) => {
      const m = partMask(seg, label); let x0 = full.w; let y0 = full.h; let x1 = -1; let y1 = -1; let n = 0;
      for (let i = 0; i < m.length; i++) if (m[i]) { const x = i % full.w; const y = (i / full.w) | 0; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (n < 20) return undefined;
      const b: Box = { x0, y0, x1, y1, area: n }; boxes[label] = b; const name = LABELS[label]!;
      save(cut(cutout, m, b, 0), path.join(PUB, A, 'layers', `${name}.png`));
      return { href: `${A}/layers/${name}.png`, x0, y0, x1, y1 };
    };
    ch = characterFromSegmentation(seg, face, layerOf, meta);
    S = height / seg.H; toC = (x, y) => ({ x: (x - seg.cx) * S, y: (y - seg.bot) * S });
    notes.push(...seg.warnings); if (!face) notes.push('черты лица не найдены — веки и рот по шаблону');
    info = [...Object.values(seg.steps), `слоёв ${ch.parts.length}`, face ? `лицо: глаза ${face.eyeL.x1 - face.eyeL.x0}×${face.eyeL.y1 - face.eyeL.y0}px, нос ${face.nose ? 'найден' : 'нет'}, рот ${face.mouth ? 'найден' : 'нет'}; веки ${face.lid}, мордочка ${face.muzzle}` : 'лицо: шаблон'];
    debugSegmentation(cutout, seg, face, boxes, cid);
  } else {
    notes.push(`разметка v2 не удалась (${seg.warnings.join('; ')}) — риг v1`);
    const ana = load(path.join(PUB, A, 'base.png'), 900);
    const rig = autorig(ana, `${A}/base.png`, meta);
    if (!rig.character) { rep(baseF, [...notes, ...rig.report.warnings], true); continue; }
    ch = rig.character; notes.push(...rig.report.warnings); info = Object.values(rig.report.steps);
    const part = ch.parts.find((p) => p.kind === 'image')!; if (part.kind !== 'image') throw new Error('нет слоя-картинки');
    const k = part.w / full.w; S = k; toC = (x, y) => ({ x: part.x + x * k, y: part.y + y * k });
  }
  const hb = headBox(bmask, full.w, body); const H = (body.y1 - body.y0) * S;
  rep(baseF, notes); report.at(-1)!.info = info;

  const cm: CharManifest = manifest.characters?.[id] ?? {};
  const sprites: NonNullable<Character['sprites']> = { mode: 'parametric' };
  // эталон головы на базе: рамка головы (до шеи); шея — линия, по которой обрезаются спрайты голов
  const tplBox = { x0: hb.x0, y0: hb.top, x1: hb.x1, y1: hb.neck };
  const neckPx = seg.ok ? seg.bones.find((b) => b.id === 'head')!.joint.y : hb.neck; const bodyPx = body.y1 - body.y0;
  const baseMouthPx = faceF?.mouth; const muzzle = faceF?.muzzle;
  const boxC = (x0: number, y0: number, x1: number, y1: number) => { const a = toC(x0, y0); const b = toC(x1, y1); return { x: r1((a.x + b.x) / 2), y: r1((a.y + b.y) / 2), w: r1(Math.abs(b.x - a.x)), h: r1(Math.abs(b.y - a.y)) }; };
  const regDbg = canvasOf(cutout);
  // C3: головы-эмоции. Нейтральная совмещается с головой базы по шаблону (масштаб + сдвиг), остальные — сдвигом при том же масштабе.
  const heads = sheetItems(dir, 'expressions', cm.expressions?.names ?? EMOTIONS, cm.expressions?.grid);
  if (heads.length) {
    const neutral = heads.find((x) => x.name === 'neutral') ?? heads[0]!;
    const top70 = (b: Box) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: Math.round(b.y0 + (b.y1 - b.y0) * 0.7) });
    const s0 = (hb.x1 - hb.x0) / (neutral.box.x1 - neutral.box.x0);
    const rn = register(neutral.file, top70(neutral.box), baseF, s0 * 0.8, s0 * 1.35, 0);
    sprites.heads = {}; const hinfo: string[] = [];
    for (const h of heads) {
      const r = h === neutral ? rn : register(h.file, top70(h.box), baseF, rn.s, rn.s, 0);
      const toBase = (u: number, v: number) => ({ x: r.x + r.s * (u - r.tcx), y: r.y + r.s * (v - r.tcy) });
      const img = cut(h.img, h.mask, h.box, 0);
      // низ спрайта (шея, наушники, капюшон) остаётся у туловища базы: прозрачность ниже линии шеи с растушёвкой
      // линия — ниже подбородка любой головы (открытый рот опускает челюсть): посередине наушников, которые совпадают у спрайта и туловища
      const cutRow = r.tcy + (neckPx + bodyPx * 0.045 - r.y) / r.s - h.box.y0; const feather = Math.max(2, bodyPx * 0.02 / r.s);
      for (let y = 0; y < img.h; y++) { const k = Math.max(0, Math.min(1, (cutRow - y) / feather)); if (k >= 1) continue; for (let x = 0; x < img.w; x++) img.data[(y * img.w + x) * 4 + 3] = Math.round(img.data[(y * img.w + x) * 4 + 3]! * k); }
      save(img, path.join(PUB, A, 'heads', `${h.name}.png`));
      const p0 = toC(toBase(h.box.x0, h.box.y0).x, toBase(h.box.x0, h.box.y0).y);
      const entry: NonNullable<typeof sprites.heads>[string] = { href: `${A}/heads/${h.name}.png`, x: r1(p0.x), y: r1(p0.y), w: r1(img.w * r.s * S), h: r1(img.h * r.s * S) };
      // рот на этой голове: открытый рот — по цвету (красно-розовый), закрытый — место рта базы
      const exp = baseMouthPx ? { x: r.tcx + ((baseMouthPx.x0 + baseMouthPx.x1) / 2 - r.x) / r.s, y: r.tcy + ((baseMouthPx.y0 + baseMouthPx.y1) / 2 - r.y) / r.s } : { x: (h.box.x0 + h.box.x1) / 2, y: h.box.y0 + (h.box.y1 - h.box.y0) * 0.55 };
      const mb = mouthBlob(h.img, exp.x, exp.y, (h.box.x1 - h.box.x0) * 0.16);
      if (mb) { const a = toBase(mb.x0, mb.y0); const b = toBase(mb.x1, mb.y1); entry.mouth = { ...boxC(a.x, a.y, b.x, b.y), rot: 0 }; }
      else if (baseMouthPx) entry.mouth = { ...boxC(baseMouthPx.x0, baseMouthPx.y0, baseMouthPx.x1, baseMouthPx.y1), rot: 0 };
      if (entry.mouth) { entry.mouth.w = r1(entry.mouth.w * 1.2 + 2); entry.mouth.h = r1(entry.mouth.h * 1.25 + 2); }
      sprites.heads[h.name] = entry;
      hinfo.push(`${h.name}: совпадение ${r.score.toFixed(2)}, сдвиг ${r1(r.x - rn.x)},${r1(r.y - rn.y)} px${mb ? ', открытый рот' : ''}`);
      if (h === neutral || h.name === 'happy') blit(regDbg, img, toBase(h.box.x0, h.box.y0), r.s, h === neutral ? 0.55 : 0);
      if (r.score < 0.5) report.at(-1)?.notes.push(`голова ${h.name}: слабое совпадение с базой (${r.score.toFixed(2)})`);
    }
    line(regDbg, { x: 0, y: neckPx + bodyPx * 0.045 }, { x: cutout.w - 1, y: neckPx + bodyPx * 0.045 }, 2, [230, 57, 70]);
    report.push({ file: path.relative(IN, neutral.file), ok: true, notes: [], info: [`совмещение с базой: масштаб ${rn.s.toFixed(3)}, совпадение ${rn.score.toFixed(2)}; обрезка ниже шеи y=${Math.round(neckPx + bodyPx * 0.045)} px базы`, ...hinfo] });
    const hd = sprites.heads[neutral.name]!; const m0 = hd.mouth ?? { x: hd.x + hd.w / 2, y: hd.y + hd.h * 0.72, w: hd.w * 0.2, h: hd.h * 0.05, rot: 0 };
    sprites.mouth = { x: m0.x, y: r1(m0.y - m0.h / 2), w: r1(hd.w * 0.3) };
    if (muzzle) sprites.patch = muzzle;
    sprites.mode = 'sprites';
  }
  // C4: рты-виземы. Масштаб листа — по ширине покоя X против рта базы; производные виземы (manifest.derive) — масштаб существующих.
  const mouths = sheetItems(dir, 'mouths', cm.mouths?.names ?? VISEMES, cm.mouths?.grid);
  if (mouths.length) {
    sprites.mouths = {};
    const xm = mouths.find((m) => m.name === 'X'); const baseW = baseMouthPx ? (baseMouthPx.x1 - baseMouthPx.x0) * S : undefined;
    const km = xm && baseW ? baseW / (xm.box.x1 - xm.box.x0 + 1) : (sprites.mouth?.w ?? 60) / Math.max(...mouths.map((m) => m.box.x1 - m.box.x0 + 1));
    for (const m of mouths) { const img = cut(m.img, m.mask, m.box, 0); save(img, path.join(PUB, A, 'mouths', `${m.name}.png`)); sprites.mouths[m.name] = { href: `${A}/mouths/${m.name}.png`, aspect: r1(img.w / img.h * 100) / 100, w: r1(img.w * km), scale: 1 }; }
    for (const [v, d] of Object.entries(cm.mouths?.derive ?? {})) { const src = sprites.mouths[d.from]; if (src) sprites.mouths[v] = { ...src, scale: d.scale ?? 1 }; }
    const miss = VISEMES.filter((v) => !sprites.mouths![v]); report.push({ file: path.relative(IN, mouths[0]!.file), ok: true, notes: miss.length ? [`нет визем ${miss.join(', ')} — будет X`] : [], info: [`масштаб листа ${km.toFixed(3)} (X = ширина рта базы)`, ...Object.entries(cm.mouths?.derive ?? {}).map(([v, d]) => `${v} = ${d.from} × ${d.scale ?? 1}`)] });
    if (!heads.length) report.push({ file: path.relative(IN, dir), ok: true, notes: ['рты без голов-эмоций (C3) не используются: нужен лист expressions'] });
  }
  // C5: позы. Голова базы ищется в позе (масштаб, поворот, сдвиг) — поза масштабируется так, чтобы голова совпала по размеру,
  // по горизонтали — голова на месте головы базы, по вертикали — ноги на полу (y = 0).
  for (const f of listImgs(path.join(dir, 'poses'))) {
    const name = f.replace(IMG_EXT, ''); const pf = path.join(dir, 'poses', f);
    const img = load(pf); const ps = split(img); const b = ps.figs.sort((a, c) => c.area - a.area)[0];
    if (!b) { rep(pf, ['силуэт не найден'], true); continue; }
    const pm = maskIn(ps.mask, img.w, b); const out = cut(img, pm, b, 0); save(out, path.join(PUB, A, 'poses', `${name}.png`));
    const r = register(baseF, tplBox, pf, 0.8, 1.8, 14); const kp = S / r.s;
    const headC = toC(r.tcx, r.tcy);
    const P = (x: number, y: number) => ({ x: headC.x + (x - r.x) * kp, y: (y - b.y1) * kp });
    const th = r.rot * Math.PI / 180; const rotS = (dx: number, dy: number) => ({ x: dx * Math.cos(th) + dy * Math.sin(th), y: -dx * Math.sin(th) + dy * Math.cos(th) });
    const pn = objectCheck(ps.mask, img.w, img.h, b); const ph = (b.y1 - b.y0) * kp;
    if (name !== 'sit' && Math.abs(ph - H) > H * 0.12) pn.push(`при совпадении головы рост в позе ${Math.round(ph)} против ${Math.round(H)} у базы (+${Math.round((ph / H - 1) * 100)} %) — пропорции позы отличаются`);
    if (r.score < 0.45) pn.push(`голова базы найдена в позе неуверенно (${r.score.toFixed(2)}): голова повёрнута — замена эмоцией отключена`);
    const p0 = P(b.x0, b.y0);
    const entry: NonNullable<NonNullable<Character['sprites']>['poses']>[string] = { href: `${A}/poses/${name}.png`, x: r1(p0.x), y: r1(p0.y), w: r1(out.w * kp), h: r1(out.h * kp), fade: 0.1 };
    const pdbg = canvasOf(img);
    if (baseMouthPx) {
      const d = rotS((baseMouthPx.x0 + baseMouthPx.x1) / 2 - r.tcx, (baseMouthPx.y0 + baseMouthPx.y1) / 2 - r.tcy); const e = { x: r.x + r.s * d.x, y: r.y + r.s * d.y };
      const mb = mouthBlob(img, e.x, e.y, (hb.x1 - hb.x0) * r.s * 0.2);
      const c = mb ? { x: (mb.x0 + mb.x1) / 2, y: (mb.y0 + mb.y1) / 2 } : e; const pc = P(c.x, c.y);
      const mw = mb ? (mb.x1 - mb.x0) * kp : (baseMouthPx.x1 - baseMouthPx.x0) * S; const mh = mb ? (mb.y1 - mb.y0) * kp : (baseMouthPx.y1 - baseMouthPx.y0) * S;
      entry.mouth = { x: r1(pc.x), y: r1(pc.y), w: r1(mw * 1.2 + 2), h: r1(mh * 1.25 + 2), rot: r1(-r.rot) };
      if (mb) rect(pdbg, { ...mb, area: 0 }, 3, [255, 0, 110]); dot(pdbg, e.x, e.y, 6, [6, 214, 160]);
      if (!mb) pn.push('рот в позе не найден по цвету — заплатка по положению рта базы');
    }
    const n = sprites.heads?.neutral;
    if (n && (cm.poses?.[name]?.faceOverlay ?? r.score >= 0.65)) {
      const hc = { x: headC.x, y: P(0, r.y).y }; const q = rotS(n.x + n.w / 2 - headC.x, n.y + n.h / 2 - headC.y);
      entry.head = { x: r1(hc.x + q.x - n.w / 2), y: r1(hc.y + q.y - n.h / 2), w: n.w, h: n.h, rot: r1(-r.rot) };
    }
    const g = cm.poses?.[name]?.gesture; if (g) entry.gesture = { name: g.name, hand: g.hand ?? 'B' };
    // отладка: рамка головы базы, перенесённая в позу
    const corners = [[tplBox.x0, tplBox.y0], [tplBox.x1, tplBox.y0], [tplBox.x1, tplBox.y1], [tplBox.x0, tplBox.y1]].map(([u, v]) => { const d = rotS(u! - r.tcx, v! - r.tcy); return { x: r.x + r.s * d.x, y: r.y + r.s * d.y }; });
    for (let i = 0; i < 4; i++) line(pdbg, corners[i]!, corners[(i + 1) % 4]!, 3, [58, 134, 255]);
    save(pdbg, path.join(DBG, `${cid}-pose-${name}.png`));
    (sprites.poses ??= {})[name] = entry; rep(pf, pn);
    report.at(-1)!.info = [`голова базы в позе: масштаб ${r.s.toFixed(3)}, поворот ${r.rot}°, совпадение ${r.score.toFixed(2)}`, `замена головы эмоцией: ${entry.head ? 'да' : 'нет (своё лицо позы, речь — рот поверх)'}`, `рост в позе ${Math.round(ph)} (база ${Math.round(H)})`];
  }
  if (heads.length) save(regDbg, path.join(DBG, `${cid}-heads-registration.png`));
  for (const [file, why] of Object.entries(cm.rejected ?? {})) report.push({ file, ok: true, notes: [`отклонено: ${why}`] });
  if (sprites.mode === 'sprites') { ch.sprites = sprites; ch.face = { ...ch.face, cover: [] }; }
  else if (sprites.poses) ch.sprites = sprites;
  const parsed = CharacterSchema.safeParse(ch);
  if (!parsed.success) { rep(dir, [parsed.error.message.slice(0, 300)], true); continue; }
  writeFileSync(path.join(OUT, 'characters', `${cid}.character.json`), JSON.stringify(parsed.data, null, 1)); characters.push(cid);
  if (existsSync(path.join(dir, 'turnaround.png'))) report.push({ file: path.relative(IN, path.join(dir, 'turnaround.png')), ok: true, notes: ['справочный лист (C2) — не импортируется, используется как образец при генерации'] });
}

// ---------- предметы: состояние = файл; размер в мире по типу (переопределяется manifest.props)
const PROP_H: Record<string, number> = { cup: 90, mug: 90, laptop: 150, lamp: 300, notebook: 40, book: 60, phone: 140, plant: 520 };
const PICKABLE = new Set(['cup', 'mug', 'notebook', 'book', 'phone']);
function imageAsset(f: string, rel: string, worldH: number) {
  const img = load(f); const s = split(img); const b = s.figs.sort((a, c) => c.area - a.area)[0];
  if (!b) { rep(f, ['объект не найден'], true); return undefined; }
  const m = maskIn(s.mask, img.w, b); const out = cut(img, m, b, 0); save(out, path.join(PUB, rel));
  const an = anchors(m, img.w, b); const k = worldH / out.h; rep(f, objectCheck(s.mask, img.w, img.h, b));
  return { href: rel, w: r1(out.w * k), h: r1(worldH), grip: { x: r1((an.grip.x - an.base.x) * k), y: r1((an.grip.y - an.base.y) * k) } };
}
const props: Record<string, { id: string; kind: 'image'; x: number; y: number; z: number; pickable: boolean; state: string; images: Record<string, NonNullable<ReturnType<typeof imageAsset>>> }> = {};
const propsDir = path.join(IN, 'props');
for (const id of existsSync(propsDir) ? readdirSync(propsDir).sort() : []) {
  const m = manifest.props?.[id]; const wh = m?.height ?? PROP_H[id] ?? 120; const images: Record<string, NonNullable<ReturnType<typeof imageAsset>>> = {};
  const files = listImgs(path.join(propsDir, id)); const states = files.map((f) => f.replace(IMG_EXT, ''));
  const loaded = files.map((f) => { const img = load(path.join(propsDir, id, f)); const sp = split(img); return { f, img, sp, b: sp.figs.sort((x, y) => y.area - x.area)[0] }; });
  const sameCanvas = loaded.length > 1 && loaded.every((q) => q.img.w === loaded[0]!.img.w && q.img.h === loaded[0]!.img.h);
  if (sameCanvas) {
    // состояния на одном холсте: общая рамка (объединение) и общий масштаб — предмет не «прыгает» при смене состояния
    const ref = m?.ref ?? (['default', 'off', 'closed'].find((x) => states.includes(x)) ?? states[0]!); const rq = loaded[states.indexOf(ref)]!;
    const U: Box = { x0: Math.min(...loaded.map((q) => q.b!.x0)), y0: Math.min(...loaded.map((q) => q.b!.y0)), x1: Math.max(...loaded.map((q) => q.b!.x1)), y1: Math.max(...loaded.map((q) => q.b!.y1)), area: 0 };
    const k = wh / (rq.b!.y1 - rq.b!.y0 + 1); const an = anchors(maskIn(rq.sp.mask, rq.img.w, rq.b!), rq.img.w, rq.b!);
    for (const q of loaded) {
      // общая ширина и высота, но низ — по своему основанию (закрытый ноутбук лежит на том же столе, а не висит)
      const st = q.f.replace(IMG_EXT, ''); const out = cutAt(q.img, q.sp.mask, U.x0, U.x1, q.b!.y1 - (U.y1 - U.y0), q.b!.y1); save(out, path.join(PUB, `${ASSETS}/props/${id}/${st}.png`));
      // основание — низ рамки, хват — центр масс опорного состояния
      images[st] = { href: `${ASSETS}/props/${id}/${st}.png`, w: r1(out.w * k), h: r1(out.h * k), grip: m?.grip ?? { x: r1((an.grip.x - (U.x0 + U.x1) / 2) * k), y: r1((an.grip.y - rq.b!.y1) * k) } };
      const dx = Math.abs((q.b!.x0 + q.b!.x1) / 2 - (rq.b!.x0 + rq.b!.x1) / 2); const dyb = Math.abs(q.b!.y1 - rq.b!.y1);
      rep(path.join(propsDir, id, q.f), [...objectCheck(q.sp.mask, q.img.w, q.img.h, q.b!), ...(dyb > 4 ? [`основание на холсте отличается от «${ref}» на ${dyb} px — поставлено на то же основание`] : [])]);
      report.at(-1)!.info = [`общая рамка состояний ${U.x1 - U.x0 + 1}×${U.y1 - U.y0 + 1} px, масштаб по «${ref}» (высота ${wh} px мира); сдвиг центра ${Math.round(dx)} px, основания ${dyb} px`];
    }
  } else for (const q of loaded) { const st = q.f.replace(IMG_EXT, ''); const a = imageAsset(path.join(propsDir, id, q.f), `${ASSETS}/props/${id}/${st}.png`, wh); if (a) images[st] = { ...a, ...(m?.grip ? { grip: m.grip } : {}) }; }
  if (!Object.keys(images).length) continue;
  const state = states.includes('default') ? 'default' : states.includes('off') ? 'off' : states.includes('closed') ? 'closed' : states[0]!;
  props[id] = { id, kind: 'image', x: 0, y: 0, z: 25, pickable: m?.pickable ?? PICKABLE.has(id), state, images };
}

// ---------- окружение: задник на весь мир (глубина 0.35), мебель — слои по раскладке комнаты
const LAYOUT: Record<string, { x: number; height: number; depth: number; z: number; lift?: number; bottom?: number; blur?: number }> = {
  sofa: { x: 0.26, height: 330, depth: 0.85, z: 6 }, shelf: { x: 0.82, height: 160, depth: 0.7, z: 4, lift: 0.42 },
  desk: { x: 0.64, height: 340, depth: 1, z: 20 }, plant: { x: 0.08, height: 520, depth: 1.15, z: 60 }, chair: { x: 0.5, height: 380, depth: 1, z: 18 },
};
const environments: Record<string, unknown> = {};
const envDir = path.join(IN, 'environment');
/** Правки мебели (manifest.furniture.<id>.edits): убрать деталь (clear) и закрасить место соседним участком (copy). */
function applyEdits(img: Raster, edits: Edit[]): Raster {
  const d = new Uint8Array(img.data); const px = (x: number, y: number) => (y * img.w + x) * 4;
  for (const e of edits) {
    if ('clear' in e) { const [x0, y0, x1, y1] = e.clear; for (let y = Math.max(0, y0); y <= Math.min(img.h - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(img.w - 1, x1); x++) d[px(x, y) + 3] = 0; }
    else { const [x0, y0, x1, y1] = e.copy.from; const [tx, ty] = e.copy.to; const src = new Uint8Array(d); for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const X = tx + x - x0; const Y = ty + y - y0; if (X < 0 || Y < 0 || X >= img.w || Y >= img.h) continue; d.set(src.subarray(px(x, y), px(x, y) + 4), px(X, Y)); } }
  }
  return { w: img.w, h: img.h, data: d };
}
for (const id of existsSync(envDir) ? readdirSync(envDir).sort() : []) {
  const dir = path.join(envDir, id); const bf = find(dir, 'backdrop'); if (!bf) { rep(dir, ['нет backdrop (E1)'], true); continue; }
  const img = load(bf); const W = manifest.worldW ?? 1440; const Hh = Math.round(W * img.h / img.w); const floorY = Math.round(Hh * (manifest.floor ?? 0.8));
  const ext = path.extname(bf).toLowerCase(); const rel = `${ASSETS}/env/${id}/backdrop${ext === '.jpeg' ? '.jpg' : ext}`;
  mkdirSync(path.dirname(path.join(PUB, rel)), { recursive: true }); copyFileSync(bf, path.join(PUB, rel));
  const bn: string[] = []; if (img.w / img.h > 0.8) bn.push(`задник ${img.w}×${img.h}: для 9:16 лучше вертикальный (2:3) — по бокам будет кадрирование`);
  if (manifest.floor === undefined) bn.push('линия пола не задана — 80 % высоты (уточните manifest.floor)');
  rep(bf, bn); report.at(-1)!.info = [`мир ${W}×${Hh}, линия пола персонажей y=${floorY} (${manifest.floor ?? 0.8} H), глубина задника ${manifest.backdropDepth ?? 0.35}`];
  const layers: unknown[] = [{ id: 'backdrop', depth: manifest.backdropDepth ?? 0.35, z: 0, kind: 'image', href: rel, x: 0, y: 0, w: W, h: Hh }];
  const furnFiles = listImgs(path.join(dir, 'furniture')).map((f) => f.replace(IMG_EXT, ''));
  const extra = Object.keys(manifest.furniture ?? {}).filter((k) => manifest.furniture![k]!.from && !furnFiles.includes(k));
  for (const fid of [...furnFiles, ...extra]) {
    const L = { ...(LAYOUT[fid] ?? { x: 0.5, height: 300, depth: 1, z: 10 }), ...(manifest.furniture?.[fid] ?? {}) };
    const srcId = L.from ?? fid; const ff = find(path.join(dir, 'furniture'), srcId); if (!ff) { rep(path.join(dir, 'furniture', fid), [`нет исходника ${srcId}`], true); continue; }
    let raw = load(ff); const notes: string[] = [];
    if (L.edits?.length) { raw = applyEdits(raw, L.edits); notes.push(`исправлено: ${L.note ?? `${L.edits.length} правок`}`); }
    if (L.crop) { const [x0, y0, x1, y1] = L.crop; const c: Raster = { w: x1 - x0 + 1, h: y1 - y0 + 1, data: new Uint8Array((x1 - x0 + 1) * (y1 - y0 + 1) * 4) }; for (let y = 0; y < c.h; y++) c.data.set(raw.data.subarray(((y + y0) * raw.w + x0) * 4, ((y + y0) * raw.w + x1 + 1) * 4), y * c.w * 4); raw = c; notes.push(`вырезка ${srcId} [${L.crop.join(',')}]${L.note && !L.edits ? ` — ${L.note}` : ''}`); }
    const sp = split(raw); const b = sp.figs.sort((x, y) => y.area - x.area)[0]; if (!b) { rep(ff, ['объект не найден'], true); continue; }
    // объединение всех фигур (детали на мебели — одно целое)
    const U: Box = { x0: Math.min(...sp.figs.map((q) => q.x0)), y0: Math.min(...sp.figs.map((q) => q.y0)), x1: Math.max(...sp.figs.map((q) => q.x1)), y1: Math.max(...sp.figs.map((q) => q.y1)), area: 0 };
    const out = cut(raw, sp.mask, U, 0); const rel2 = `${ASSETS}/env/${id}/furniture/${fid}.png`; save(out, path.join(PUB, rel2));
    const k = L.height / out.h; const w = r1(out.w * k);
    const bottom = L.bottom !== undefined ? Hh * L.bottom : L.lift ? Hh * L.lift : floorY;
    layers.push({ id: fid, depth: L.depth, z: L.z, kind: 'image', href: rel2, x: r1(W * L.x - w / 2), y: r1(bottom - L.height), w, h: r1(L.height), ...(L.blur ? { blur: L.blur } : {}) });
    rep(L.from ? path.join(dir, 'furniture', `${fid} (из ${srcId})`) : ff, [...(L.from ? [] : objectCheck(sp.mask, raw.w, raw.h, b)), ...notes]);
    report.at(-1)!.info = [`слой глубины ${L.depth}, z ${L.z}, высота ${L.height} px мира, низ y=${Math.round(bottom)}${L.blur ? `, размытие ${L.blur}` : ''}`];
    if (fid === srcId) save(canvasOf(out), path.join(DBG, `${id}-${fid}.png`));
  }
  environments[id] = { id, world: { w: W, h: Hh }, floorY, layers, seats: [] };
}

writeFileSync(path.join(OUT, 'universe.json'), JSON.stringify({ schema: 'cf-universe/1', id: UNI, publicDir: 'public', characters, environments, props }, null, 1));
writeFileSync(path.join(OUT, 'import-report.json'), JSON.stringify(report, null, 1));
rmSync(TMP, { recursive: true, force: true });
const fails = report.filter((r) => !r.ok).length; const warns = report.filter((r) => r.ok && r.notes.length).length;
console.log(`\nвселенная ${UNI}: персонажей ${characters.length}, окружений ${Object.keys(environments).length}, предметов ${Object.keys(props).length}; ошибок ${fails}, замечаний ${warns}`);
process.exit(fails ? 1 : 0);
