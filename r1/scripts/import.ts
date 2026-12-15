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
import { anchors, components, figures, gridOrder, headBox, mouthSpot, objectCheck, sheetCheck, silhouette, type Box, type Raster } from '../engine/importer.js';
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
const manifest = (existsSync(path.join(IN, 'manifest.json')) ? JSON.parse(readFileSync(path.join(IN, 'manifest.json'), 'utf8')) : {}) as {
  floor?: number; worldW?: number; props?: Record<string, { height?: number; grip?: { x: number; y: number }; pickable?: boolean }>;
  furniture?: Record<string, { x?: number; height?: number; depth?: number; z?: number; lift?: number }>; characters?: Record<string, { name?: string; height?: number }>;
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
function sheetItems(dir: string, sheet: string, names: string[]): { name: string; img: Raster; mask: Uint8Array; box: Box }[] {
  const out: { name: string; img: Raster; mask: Uint8Array; box: Box }[] = [];
  const sf = find(dir, sheet);
  if (sf) {
    const img = load(sf); const s = split(img); const notes = [`фон: ${s.mode === 'alpha' ? 'прозрачный' : 'однотонный, удалён заливкой'}`, ...sheetCheck(s.figs, names.length)];
    const dbg = canvasOf(img); s.figs.forEach((b, i) => rect(dbg, b, Math.max(2, img.w / 400), PALETTE[i % PALETTE.length]!));
    save(dbg, path.join(DBG, `${path.basename(dir)}-${sheet}-split.png`));
    s.figs.slice(0, names.length).forEach((b, i) => out.push({ name: names[i]!, img, mask: maskIn(s.mask, img.w, b), box: b }));
    rep(sf, notes.slice(1), s.figs.length < names.length);
  } else if (existsSync(path.join(dir, sheet))) {
    for (const f of listImgs(path.join(dir, sheet))) {
      const name = f.replace(IMG_EXT, ''); if (!names.includes(name)) { rep(path.join(dir, sheet, f), [`неизвестное имя «${name}», ожидается одно из ${names.join(', ')}`]); continue; }
      const img = load(path.join(dir, sheet, f)); const s = split(img); const b = s.figs.sort((a, c) => c.area - a.area)[0];
      if (!b) { rep(path.join(dir, sheet, f), ['объект не найден'], true); continue; }
      out.push({ name, img, mask: maskIn(s.mask, img.w, b), box: b }); rep(path.join(dir, sheet, f), objectCheck(s.mask, img.w, img.h, b));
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
  let ch: Character; let S: number; let toC: (x: number, y: number) => { x: number; y: number }; let info: string[];
  if (seg.ok) {
    const face = findFace(cutout, seg); const boxes: Record<number, Box> = {};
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
  const baseHead = { x0: toC(hb.x0, 0).x, x1: toC(hb.x1, 0).x, top: toC(0, hb.top).y, neck: toC(0, hb.neck).y };
  rep(baseF, notes); report.at(-1)!.info = info;

  const sprites: NonNullable<Character['sprites']> = { mode: 'parametric' };
  // C3: головы-эмоции → спрайты головы в координатах персонажа (ширина нейтральной = ширина головы базы, низ — у шеи)
  const heads = sheetItems(dir, 'expressions', EMOTIONS);
  if (heads.length) {
    const neutral = heads.find((x) => x.name === 'neutral') ?? heads[0]!;
    const k = (baseHead.x1 - baseHead.x0) / (neutral.box.x1 - neutral.box.x0 + 1); const overlap = H * 0.015;
    sprites.heads = {};
    for (const h of heads) {
      const img = cut(h.img, h.mask, h.box, 0); save(img, path.join(PUB, A, 'heads', `${h.name}.png`));
      const w = img.w * k; const hh = img.h * k;
      sprites.heads[h.name] = { href: `${A}/heads/${h.name}.png`, x: r1((baseHead.x0 + baseHead.x1) / 2 - w / 2), y: r1(baseHead.neck + overlap - hh), w: r1(w), h: r1(hh) };
    }
    const hd = sprites.heads[neutral.name]!;
    const spot = mouthSpot(neutral.img, neutral.mask, { x0: neutral.box.x0, x1: neutral.box.x1, top: neutral.box.y0, neck: neutral.box.y1 });
    const mx = spot ? hd.x + (spot.x - neutral.box.x0) * k : hd.x + hd.w / 2; const my = spot ? hd.y + (spot.y - neutral.box.y0) * k : hd.y + hd.h * 0.72;
    sprites.mouth = { x: r1(mx), y: r1(my), w: r1(hd.w * 0.3) };
    if (!spot) report.at(-1)?.notes.push('рот на нейтральной голове не найден — положение по шаблону (72 % высоты головы)');
    sprites.mode = 'sprites';
  }
  // C4: рты-виземы (вырезки; размер задаёт sprites.mouth.w, высота — по пропорции)
  const mouths = sheetItems(dir, 'mouths', VISEMES);
  if (mouths.length) {
    sprites.mouths = {};
    for (const m of mouths) { const img = cut(m.img, m.mask, m.box, 0); save(img, path.join(PUB, A, 'mouths', `${m.name}.png`)); sprites.mouths[m.name] = { href: `${A}/mouths/${m.name}.png`, aspect: r1(img.w / img.h * 100) / 100 }; }
    if (!heads.length) report.push({ file: path.relative(IN, dir), ok: true, notes: ['рты без голов-эмоций (C3) не используются: нужен лист expressions'] });
  }
  // C5: позы — масштаб как у базы (одинаковая высота кадра), ноги на линии y=0, голова для замены эмоцией
  for (const f of listImgs(path.join(dir, 'poses'))) {
    const name = f.replace(IMG_EXT, ''); const pf = path.join(dir, 'poses', f);
    const img = load(pf); const ps = split(img); const b = ps.figs.sort((a, c) => c.area - a.area)[0];
    if (!b) { rep(pf, ['силуэт не найден'], true); continue; }
    const pm = maskIn(ps.mask, img.w, b); const kp = S * full.h / img.h; const out = cut(img, pm, b, 0); save(out, path.join(PUB, A, 'poses', `${name}.png`));
    const an = anchors(pm, img.w, b); const ox = an.grip.x; // ось — центр масс силуэта
    const P = (x: number, y: number) => ({ x: (x - ox) * kp, y: (y - b.y1) * kp });
    const pn = objectCheck(ps.mask, img.w, img.h, b); const ph = (b.y1 - b.y0) * kp;
    if (name !== 'sit' && Math.abs(ph - H) > H * 0.12) pn.push(`рост в позе ${Math.round(ph)} против ${Math.round(H)} у базы — масштаб кадра отличается`);
    const entry: NonNullable<NonNullable<Character['sprites']>['poses']>[string] = { href: `${A}/poses/${name}.png`, ...P(b.x0, b.y0), w: r1(out.w * kp), h: r1(out.h * kp) };
    entry.x = r1(entry.x); entry.y = r1(entry.y);
    const n = sprites.heads?.neutral;
    if (n) {
      const ph2 = headBox(pm, img.w, b); const top = P(0, ph2.top).y; const neck = P(0, ph2.neck).y; const hw = (ph2.x1 - ph2.x0) * kp;
      const kk = hw / (baseHead.x1 - baseHead.x0); const w = n.w * kk; const hh = n.h * kk; const cx = P((ph2.x0 + ph2.x1) / 2, 0).x;
      if (Math.abs((neck - top) - (baseHead.neck - baseHead.top) * kk) > (baseHead.neck - baseHead.top) * 0.35) pn.push('голова в позе не похожа по размеру на базу — замена эмоцией может съехать (проверьте debug)');
      entry.head = { x: r1(cx - w / 2), y: r1(neck + H * 0.015 * kk - hh), w: r1(w), h: r1(hh) };
    }
    (sprites.poses ??= {})[name] = entry; rep(pf, pn);
  }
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
  for (const f of listImgs(path.join(propsDir, id))) { const st = f.replace(IMG_EXT, ''); const a = imageAsset(path.join(propsDir, id, f), `${ASSETS}/props/${id}/${st}.png`, wh); if (a) images[st] = { ...a, ...(m?.grip ? { grip: m.grip } : {}) }; }
  if (!Object.keys(images).length) continue;
  const states = Object.keys(images); const state = states.includes('default') ? 'default' : states.includes('off') ? 'off' : states.includes('closed') ? 'closed' : states[0]!;
  props[id] = { id, kind: 'image', x: 0, y: 0, z: 25, pickable: m?.pickable ?? PICKABLE.has(id), state, images };
}

// ---------- окружение: задник на весь мир (глубина 0.35), мебель — слои по раскладке комнаты
const LAYOUT: Record<string, { x: number; height: number; depth: number; z: number; lift?: number }> = {
  sofa: { x: 0.26, height: 330, depth: 0.85, z: 6 }, shelf: { x: 0.82, height: 160, depth: 0.7, z: 4, lift: 0.42 },
  desk: { x: 0.64, height: 340, depth: 1, z: 20 }, plant: { x: 0.08, height: 520, depth: 1.15, z: 60 }, chair: { x: 0.5, height: 380, depth: 1, z: 18 },
};
const environments: Record<string, unknown> = {};
const envDir = path.join(IN, 'environment');
for (const id of existsSync(envDir) ? readdirSync(envDir).sort() : []) {
  const dir = path.join(envDir, id); const bf = find(dir, 'backdrop'); if (!bf) { rep(dir, ['нет backdrop (E1)'], true); continue; }
  const img = load(bf); const W = manifest.worldW ?? 1440; const Hh = Math.round(W * img.h / img.w); const floorY = Math.round(Hh * (manifest.floor ?? 0.8));
  const ext = path.extname(bf).toLowerCase(); const rel = `${ASSETS}/env/${id}/backdrop${ext === '.jpeg' ? '.jpg' : ext}`;
  mkdirSync(path.dirname(path.join(PUB, rel)), { recursive: true }); copyFileSync(bf, path.join(PUB, rel));
  const bn: string[] = []; if (img.w / img.h > 0.8) bn.push(`задник ${img.w}×${img.h}: для 9:16 лучше вертикальный (2:3) — по бокам будет кадрирование`);
  if (manifest.floor === undefined) bn.push('линия пола не задана — 80 % высоты (уточните manifest.floor)');
  rep(bf, bn);
  const layers: unknown[] = [{ id: 'backdrop', depth: 0.35, z: 0, kind: 'image', href: rel, x: 0, y: 0, w: W, h: Hh }];
  for (const f of listImgs(path.join(dir, 'furniture'))) {
    const fid = f.replace(IMG_EXT, ''); const L = { ...(LAYOUT[fid] ?? { x: 0.5, height: 300, depth: 1, z: 10 }), ...(manifest.furniture?.[fid] ?? {}) };
    const a = imageAsset(path.join(dir, 'furniture', f), `${ASSETS}/env/${id}/furniture/${fid}.png`, L.height); if (!a) continue;
    const bottom = L.lift ? Hh * L.lift : floorY;
    layers.push({ id: fid, depth: L.depth, z: L.z, kind: 'image', href: a.href, x: r1(W * L.x - a.w / 2), y: r1(bottom - a.h), w: a.w, h: a.h });
  }
  environments[id] = { id, world: { w: W, h: Hh }, floorY, layers, seats: [] };
}

writeFileSync(path.join(OUT, 'universe.json'), JSON.stringify({ schema: 'cf-universe/1', id: UNI, publicDir: 'public', characters, environments, props }, null, 1));
writeFileSync(path.join(OUT, 'import-report.json'), JSON.stringify(report, null, 1));
rmSync(TMP, { recursive: true, force: true });
const fails = report.filter((r) => !r.ok).length; const warns = report.filter((r) => r.ok && r.notes.length).length;
console.log(`\nвселенная ${UNI}: персонажей ${characters.length}, окружений ${Object.keys(environments).length}, предметов ${Object.keys(props).length}; ошибок ${fails}, замечаний ${warns}`);
process.exit(fails ? 1 : 0);
