import { CharacterSchema, DEFAULT_VISEMES, type Bone, type BoneId, type Character, type Part } from './schema.js';

/**
 * R1: автоматический риг из ЦЕЛЬНОГО изображения (без слоёв, без разметки, без дизайнера).
 * Ограничение (условие автоматизации): персонаж в полный рост, вид спереди, руки опущены вдоль тела, ноги раздельно,
 * однотонный или прозрачный фон. На входе — RGBA-растр; на выходе — cf-character/1, который анимирует тот же движок.
 *
 * Шаги: маска силуэта → профиль строк (голова/шея/плечи/пах) → руки и ноги по разрывам силуэта → скелет biped/1 →
 * слои как ОДНА исходная картинка, отсечённая многоугольниками вокруг костей (с перекрытием на суставах) →
 * поиск тёмных пятен лица (глаза, рот) → закраска цветом кожи и параметрическое лицо движка (моргание, виземы, эмоции).
 */
export interface Raster { w: number; h: number; data: Uint8ClampedArray | Uint8Array }
export interface AutorigReport { ok: boolean; steps: Record<string, string>; warnings: string[]; face: 'detected' | 'template'; armsSeparated: boolean; ms: number }

type Run = { a: number; b: number };
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function autorig(img: Raster, href: string, opts: { id: string; name: string; height: number; license?: string; ref?: string }): { character?: Character; report: AutorigReport } {
  const t0 = Date.now();
  const { w, h, data } = img; const warnings: string[] = []; const steps: Record<string, string> = {};
  const A = (x: number, y: number) => data[(y * w + x) * 4 + 3]!;
  // фон: прозрачность или цвет угла (заливка от краёв)
  const mask = new Uint8Array(w * h);
  const hasAlpha = A(0, 0) < 16 && A(w - 1, h - 1) < 16;
  if (hasAlpha) { for (let i = 0; i < w * h; i++) mask[i] = data[i * 4 + 3]! > 40 ? 1 : 0; steps.background = 'прозрачный фон'; }
  else {
    const bg = [data[0]!, data[1]!, data[2]!]; const near = (i: number) => Math.abs(data[i * 4]! - bg[0]!) + Math.abs(data[i * 4 + 1]! - bg[1]!) + Math.abs(data[i * 4 + 2]! - bg[2]!) < 40;
    mask.fill(1); const st: number[] = [];
    for (let x = 0; x < w; x++) { st.push(x, (h - 1) * w + x); } for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1);
    while (st.length) { const i = st.pop()!; if (!mask[i] || !near(i)) continue; mask[i] = 0; const x = i % w; const y = (i / w) | 0; if (x > 0) st.push(i - 1); if (x < w - 1) st.push(i + 1); if (y > 0) st.push(i - w); if (y < h - 1) st.push(i + w); }
    steps.background = `однотонный фон rgb(${bg.join(',')}) удалён заливкой`;
  }
  const runs = (y: number): Run[] => { const r: Run[] = []; let s = -1; for (let x = 0; x <= w; x++) { const m = x < w && mask[y * w + x]; if (m && s < 0) s = x; if (!m && s >= 0) { if (x - s >= 2) r.push({ a: s, b: x - 1 }); s = -1; } } return r; };
  let top = 0; while (top < h && !runs(top).length) top++;
  let bot = h - 1; while (bot > top && !runs(bot).length) bot--;
  const H = bot - top;
  if (H < 40) return { report: { ok: false, steps, warnings: ['силуэт не найден'], face: 'template', armsSeparated: false, ms: Date.now() - t0 } };
  const ext = (y: number) => { const r = runs(y); return r.length ? { a: r[0]!.a, b: r.at(-1)!.b } : undefined; };
  let minX = w; let maxX = 0; for (let y = top; y <= bot; y++) { const e = ext(y); if (e) { minX = Math.min(minX, e.a); maxX = Math.max(maxX, e.b); } }
  // ось: центр масс маски
  let sx = 0; let n = 0; for (let y = top; y <= bot; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sx += x; n++; }
  const cx = sx / n;
  const runAt = (y: number, x: number) => runs(y).find((r) => r.a <= x && x <= r.b);
  // пах: снизу вверх по оси — первый заполненный пиксель
  let crotch = bot; while (crotch > top && !mask[crotch * w + Math.round(cx)]) crotch--;
  if (bot - crotch < H * 0.15) warnings.push('ноги не разделены — пах оценён по шаблону');
  if (bot - crotch < H * 0.15) crotch = Math.round(top + H * 0.55);
  // шея: самая узкая строка центрального участка в верхних 40 % после максимума ширины головы
  let headMax = 0; let headMaxY = top; for (let y = top; y < top + H * 0.18; y++) { const r = runAt(y, cx); if (r && r.b - r.a > headMax) { headMax = r.b - r.a; headMaxY = y; } }
  let neck = headMaxY; let neckW = 1e9;
  for (let y = headMaxY; y < top + H * 0.42; y++) { const r = runAt(y, cx); const ww = r ? r.b - r.a : 1e9; if (ww < neckW) { neckW = ww; neck = y; } if (r && ww > headMax * 1.25) break; }
  steps.profile = `рост ${H}px, голова до ${neck - top}px (${((neck - top) / H * 100).toFixed(0)} %), пах ${((crotch - top) / H * 100).toFixed(0)} %`;
  // плечи: первая строка ниже шеи, где ширина ≥ 1.6 ширины шеи
  let shoulder = neck; for (let y = neck; y < crotch; y++) { const e = ext(y); if (e && e.b - e.a >= neckW * 1.6) { shoulder = y; break; } }
  // руки: в строках между плечами и пахом — боковые участки, отделённые от торса
  const armRows: { y: number; L?: Run; R?: Run; T?: Run }[] = [];
  for (let y = shoulder + Math.round(H * 0.06); y <= bot; y++) {
    const rr = runs(y); const T = rr.find((r) => r.a <= cx && cx <= r.b);
    const L = rr.filter((r) => r.b < cx && r !== T).at(-1); const R = rr.find((r) => r.a > cx && r !== T);
    armRows.push({ y, ...(L ? { L } : {}), ...(R ? { R } : {}), ...(T ? { T } : {}) });
  }
  const sideRows = armRows.filter((r) => r.y < crotch && r.L && r.R);
  const armsSeparated = sideRows.length > H * 0.08;
  // нижний край руки: последняя строка, где боковой участок ещё «рука» (выше пятки, вне ног)
  const legRun = (y: number) => runs(y).filter((r) => r.b - r.a > 1);
  let handBottomL = crotch; let handBottomR = crotch; let armXL = cx - (maxX - minX) * 0.35; let armXR = cx + (maxX - minX) * 0.35;
  if (armsSeparated) {
    const xsL = sideRows.map((r) => (r.L!.a + r.L!.b) / 2); const xsR = sideRows.map((r) => (r.R!.a + r.R!.b) / 2);
    armXL = xsL[Math.floor(xsL.length / 2)]!; armXR = xsR[Math.floor(xsR.length / 2)]!;
    // рука продолжается ниже паха, пока есть участок левее/правее ног
    const legsAt = (y: number) => { const r = legRun(y); return r; };
    handBottomL = sideRows.at(-1)!.y; handBottomR = handBottomL;
    for (let y = crotch; y < bot; y++) { const r = legsAt(y); if (r.length >= 3 && r[0]!.b < armXL + (maxX - minX) * 0.08) handBottomL = y; if (r.length >= 3 && r.at(-1)!.a > armXR - (maxX - minX) * 0.08) handBottomR = y; }
    steps.arms = `руки отделены от торса (${sideRows.length} строк), кисти до ${((handBottomL - top) / H * 100).toFixed(0)} %`;
  } else { warnings.push('руки не отделены от торса — суставы рук по шаблону'); steps.arms = 'шаблон'; }
  // ноги: центры двух участков ниже паха
  const legRows = []; for (let y = crotch + 2; y <= bot; y++) { const r = legRun(y).filter((q) => q.b >= armXL + 3 && q.a <= armXR - 3); if (r.length >= 2) legRows.push({ y, L: r[0]!, R: r.at(-1)! }); }
  if (legRows.length < H * 0.1) warnings.push('ноги не найдены');
  const mid = <T>(a: T[]) => a[Math.floor(a.length / 2)]!;
  const legL = legRows.length ? mid(legRows.map((r) => (r.L.a + r.L.b) / 2)) : cx - (maxX - minX) * 0.12;
  const legR = legRows.length ? mid(legRows.map((r) => (r.R.a + r.R.b) / 2)) : cx + (maxX - minX) * 0.12;
  const footH = H * 0.045;
  // --- скелет в координатах покоя
  const S = opts.height / H; const X = (x: number) => Math.round((x - cx) * S * 10) / 10; const Y = (y: number) => Math.round((y - bot) * S * 10) / 10;
  const v = (x: number, y: number) => ({ x: X(x), y: Y(y) });
  const headC = (top + neck) / 2;
  const torsoHalf = (() => { const r = runAt(Math.round((shoulder + crotch) / 2), cx); return r ? (r.b - r.a) / 2 : (maxX - minX) * 0.2; })();
  const shY = shoulder + (crotch - shoulder) * 0.06;
  const wristL = handBottomL - H * 0.05; const wristR = handBottomR - H * 0.05;
  const elL = (shY + wristL) / 2; const elR = (shY + wristR) / 2;
  const shXL = armsSeparated ? Math.min(armXL + (cx - armXL) * 0.25, cx - torsoHalf * 0.85) : cx - torsoHalf * 0.95;
  const shXR = armsSeparated ? Math.max(armXR - (armXR - cx) * 0.25, cx + torsoHalf * 0.85) : cx + torsoHalf * 0.95;
  const bones: Bone[] = [];
  const B = (id: BoneId, parent: BoneId | null, j: { x: number; y: number }, t: { x: number; y: number }, mn = -180, mx = 180) => bones.push({ id, parent, joint: j, tip: t, minDeg: mn, maxDeg: mx });
  const knee = (crotch + bot - footH) / 2;
  B('root', null, v(cx, crotch), v(cx, crotch));
  B('spine', 'root', v(cx, crotch), v(cx, neck), -35, 35);
  B('head', 'spine', v(cx, neck), v(cx, top), -40, 40);
  B('upperArmA', 'spine', v(shXL, shY), v(armXL, elL)); B('forearmA', 'upperArmA', v(armXL, elL), v(armXL, wristL)); B('handA', 'forearmA', v(armXL, wristL), v(armXL, handBottomL));
  B('upperArmB', 'spine', v(shXR, shY), v(armXR, elR)); B('forearmB', 'upperArmB', v(armXR, elR), v(armXR, wristR)); B('handB', 'forearmB', v(armXR, wristR), v(armXR, handBottomR));
  B('thighA', 'root', v(legL, crotch), v(legL, knee)); B('shinA', 'thighA', v(legL, knee), v(legL, bot - footH)); B('footA', 'shinA', v(legL, bot - footH), v(legL - H * 0.04, bot));
  B('thighB', 'root', v(legR, crotch), v(legR, knee)); B('shinB', 'thighB', v(legR, knee), v(legR, bot - footH)); B('footB', 'shinB', v(legR, bot - footH), v(legR + H * 0.04, bot));
  steps.skeleton = `biped/1: 15 костей, плечи ${X(shXL)}/${X(shXR)}, руки ${X(armXL)}/${X(armXR)}, ноги ${X(legL)}/${X(legR)}`;
  // --- слои: одна картинка, отсечённая вокруг костей (перекрытие pad на суставах)
  const pad = H * 0.035; const img0 = { x: X(0), y: Y(0), w: w * S, h: h * S };
  const rect = (x0: number, y0: number, x1: number, y1: number) => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
  const parts: Part[] = [];
  const P = (id: string, bone: BoneId, z: number, clip: { x: number; y: number }[]) => parts.push({ id, bone, z, kind: 'image', href, x: img0.x, y: img0.y, w: img0.w, h: img0.h, clip });
  const armInL = armsSeparated ? Math.max(...sideRows.map((r) => r.L!.b)) + 1 : cx - torsoHalf * 0.7;
  const armInR = armsSeparated ? Math.min(...sideRows.map((r) => r.R!.a)) - 1 : cx + torsoHalf * 0.7;
  // контур по строкам: [y, a, b] → многоугольник (левый край вниз, правый вверх)
  const poly = (rows: { y: number; a: number; b: number }[]) => {
    const rs = rows.filter((_, i) => i % 2 === 0 || i === rows.length - 1);
    return rs.length < 2 ? rect(0, 0, 1, 1) : [...rs.map((r) => v(r.a - 1.5, r.y)), ...rs.slice().reverse().map((r) => v(r.b + 1.5, r.y))];
  };
  const span = (y0: number, y1: number, f: (y: number) => { a: number; b: number } | undefined) => { const o: { y: number; a: number; b: number }[] = []; for (let y = Math.max(top, Math.round(y0)); y <= Math.min(bot, Math.round(y1)); y++) { const q = f(y); if (q) o.push({ y, ...q }); } return o; };
  // нога: участки ниже паха без кистей (по оси руки), выше паха — полоса торса
  const legSpan = (left: boolean) => (y: number) => {
    if (y < crotch) return left ? { a: armInL, b: cx } : { a: cx, b: armInR };
    const r = legRun(y).filter((q) => q.b >= armXL + 3 && q.a <= armXR - 3 && (left ? q.a < cx : q.b > cx));
    if (!r.length) return undefined;
    return left ? { a: Math.min(...r.map((q) => q.a)), b: Math.min(cx, Math.max(...r.map((q) => q.b))) } : { a: Math.max(cx, Math.min(...r.map((q) => q.a))), b: Math.max(...r.map((q) => q.b)) };
  };
  P('legA-thigh', 'thighA', 10, poly(span(crotch - pad, knee + pad, legSpan(true))));
  P('legA-shin', 'shinA', 11, poly(span(knee - pad, bot + 2, legSpan(true))));
  P('legB-thigh', 'thighB', 10, poly(span(crotch - pad, knee + pad, legSpan(false))));
  P('legB-shin', 'shinB', 11, poly(span(knee - pad, bot + 2, legSpan(false))));
  P('torso', 'spine', 20, rect(armInL, neck - pad, armInR, crotch + pad * 0.6));
  P('head', 'head', 42, rect(minX - 2, top - 2, maxX + 2, neck + pad * 0.5));
  if (armsSeparated) {
    // рука: крайний участок строки (до внутренней границы руки); у плеча — полоса до торса
    const armSpan = (left: boolean) => (y: number) => {
      if (y < shoulder + H * 0.06) return left ? { a: minX, b: armInL + 1 } : { a: armInR - 1, b: maxX };
      const rr = runs(y); const q = left ? rr[0] : rr.at(-1);
      if (!q || (left ? q.a >= armInL : q.b <= armInR)) return undefined;
      return left ? { a: q.a, b: Math.min(q.b, armInL + 1) } : { a: Math.max(q.a, armInR - 1), b: q.b };
    };
    P('armA-upper', 'upperArmA', 30, poly(span(shoulder - pad, elL + pad, armSpan(true))));
    P('armA-fore', 'forearmA', 31, poly(span(elL - pad, handBottomL + 2, armSpan(true))));
    P('armB-upper', 'upperArmB', 30, poly(span(shoulder - pad, elR + pad, armSpan(false))));
    P('armB-fore', 'forearmB', 31, poly(span(elR - pad, handBottomR + 2, armSpan(false))));
  }
  steps.layers = `${parts.length} слоёв из одной картинки (отсечение по костям, перекрытие ${pad.toFixed(1)}px)`;
  // --- лицо: тёмные пятна в нижних 2/3 головы
  const face = detectFace(img, mask, { top, neck, cx, minX, maxX });
  let faceMode: 'detected' | 'template' = 'template';
  const hw = headMax / 2;
  let eyes = { dx: hw * 0.35, y: top + (neck - top) * 0.55, rx: hw * 0.1, ry: hw * 0.13, color: '#2a1a12' };
  let mouth = { y: top + (neck - top) * 0.78, w: hw * 0.4, color: '#6a2a2a' };
  const cover: { cx: number; cy: number; rx: number; ry: number; fill: string }[] = [];
  if (face) {
    faceMode = 'detected';
    eyes = { dx: Math.abs(face.eyeR.x - face.eyeL.x) / 2, y: (face.eyeL.y + face.eyeR.y) / 2, rx: Math.max(face.eyeL.w, face.eyeR.w) / 2, ry: Math.max(face.eyeL.h, face.eyeR.h) / 2, color: face.eyeColor };
    for (const e of [face.eyeL, face.eyeR]) cover.push({ cx: X(e.x), cy: Y(e.y), rx: (e.w / 2 + 1.5) * S, ry: (e.h / 2 + 1.5) * S, fill: face.skin });
    if (face.mouth) { mouth = { y: face.mouth.y, w: Math.max(face.mouth.w, hw * 0.3), color: face.mouthColor }; cover.push({ cx: X(face.mouth.x), cy: Y(face.mouth.y), rx: (face.mouth.w / 2 + 2) * S, ry: (face.mouth.h / 2 + 2) * S, fill: face.skin }); }
    steps.face = `найдены глаза${face.mouth ? ' и рот' : ''}; кожа ${face.skin}`;
  } else { warnings.push('черты лица не найдены — лицо по шаблону'); steps.face = 'шаблон'; }
  const ex = { rx: Math.max(eyes.rx * S * 1.25, 3.5), ry: Math.max(eyes.ry * S * 1.25, 4.5) };
  const c: Character = {
    schema: 'cf-character/1', id: opts.id, version: 1, name: opts.name, skeleton: 'biped/1',
    source: { kind: 'autorig', ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.license ? { license: opts.license } : {}) },
    style: { outline: '#2a2a2a', outlineWidth: 2, palette: { skin: face?.skin ?? '#f0c8a0' } },
    proportions: { height: opts.height, head: (neck - top) / H, torso: (crotch - neck) / H, legs: (bot - crotch) / H, arms: (handBottomL - shY) / H, shoulders: (shXR - shXL) / H, hips: (legR - legL) / H },
    bones, parts,
    face: {
      overlay: 'full', center: { x: 0, y: Y(headC) }, turnShift: 0.12,
      ...(cover.length ? { cover } : {}),
      eyes: { style: 'dot', dx: Math.round(eyes.dx * S * 10) / 10, y: Y(eyes.y), rx: ex.rx, ry: ex.ry, iris: eyes.color, pupil: eyes.color, sclera: '#ffffff', lid: face?.skin ?? '#f0c8a0', irisScale: 0.9 },
      mouth: { y: Y(mouth.y), w: Math.max(mouth.w * S, 10), h: Math.max(hw * 0.35 * S, 8), lip: mouth.color, inside: '#5a1a22', teeth: '#ffffff', tongue: '#e06070' },
    },
    visemes: DEFAULT_VISEMES,
    attachments: { handA: v(armXL, handBottomL), handB: v(armXR, handBottomR), headTop: v(cx, top) },
    abilities: { walk: legRows.length > H * 0.1, sit: legRows.length > H * 0.1, grab: armsSeparated, talk: true, tail: false },
    motion: { stride: 0.45, bounce: 0.025, tailSway: 0, armSwing: armsSeparated ? 0.2 : 0 },
  };
  const parsed = CharacterSchema.safeParse(c);
  if (!parsed.success) return { report: { ok: false, steps, warnings: [...warnings, parsed.error.message.slice(0, 200)], face: faceMode, armsSeparated, ms: Date.now() - t0 } };
  return { character: parsed.data, report: { ok: true, steps, warnings, face: faceMode, armsSeparated, ms: Date.now() - t0 } };
}

export interface Blob { x: number; y: number; w: number; h: number; n: number; color: string }
export function detectFace(img: Raster, mask: Uint8Array, g: { top: number; neck: number; cx: number; minX: number; maxX: number }): { eyeL: Blob; eyeR: Blob; mouth?: Blob; skin: string; eyeColor: string; mouthColor: string } | undefined {
  const { w, data } = img; const y0 = Math.round(g.top + (g.neck - g.top) * 0.3); const y1 = g.neck;
  // кожа — самый частый светлый цвет лица в центре головы
  const hist = new Map<string, number>();
  for (let y = y0; y < y1; y++) for (let x = Math.round(g.cx - (g.neck - g.top) * 0.25); x < g.cx + (g.neck - g.top) * 0.25; x++) { const i = (y * w + x) * 4; if (!mask[y * w + x]) continue; const k = `${data[i]! >> 3},${data[i + 1]! >> 3},${data[i + 2]! >> 3}`; hist.set(k, (hist.get(k) ?? 0) + 1); }
  const skinK = [...hist.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; if (!skinK) return undefined;
  const [sr, sg, sb] = skinK.split(',').map((q) => Number(q) * 8 + 4) as [number, number, number];
  const skinL = lum(sr, sg, sb);
  const dark = new Uint8Array(w * img.h);
  for (let y = y0; y < y1; y++) for (let x = Math.max(0, Math.round(g.cx - (g.neck - g.top) * 0.45)); x < Math.min(w, g.cx + (g.neck - g.top) * 0.45); x++) { const i = (y * w + x) * 4; if (mask[y * w + x] && lum(data[i]!, data[i + 1]!, data[i + 2]!) < skinL * 0.55) dark[y * w + x] = 1; }
  const blobs: Blob[] = []; const seen = new Uint8Array(w * img.h);
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i] || seen[i]) continue;
    const st = [i]; seen[i] = 1; let n = 0; let ax = 1e9; let bx = -1; let ay = 1e9; let by = -1; let r = 0; let gg = 0; let b = 0;
    while (st.length) { const j = st.pop()!; n++; const x = j % w; const y = (j / w) | 0; ax = Math.min(ax, x); bx = Math.max(bx, x); ay = Math.min(ay, y); by = Math.max(by, y); r += data[j * 4]!; gg += data[j * 4 + 1]!; b += data[j * 4 + 2]!; for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < dark.length && dark[k] && !seen[k]) { seen[k] = 1; st.push(k); } }
    if (n >= 3) blobs.push({ x: (ax + bx) / 2, y: (ay + by) / 2, w: bx - ax + 1, h: by - ay + 1, n, color: `#${[r, gg, b].map((q) => Math.round(q / n).toString(16).padStart(2, '0')).join('')}` });
  }
  // пара глаз: два пятна одного размера на одной высоте по разные стороны оси
  let best: { l: Blob; r: Blob; s: number } | undefined;
  for (const l of blobs) for (const r of blobs) {
    if (l.x >= g.cx || r.x <= g.cx) continue;
    const dy = Math.abs(l.y - r.y); const sym = Math.abs((g.cx - l.x) - (r.x - g.cx)); const size = Math.abs(l.n - r.n) / Math.max(l.n, r.n);
    const s = dy * 2 + sym + size * 10;
    if (dy < (g.neck - g.top) * 0.1 && size < 0.6 && (!best || s < best.s)) best = { l, r, s };
  }
  if (!best) return undefined;
  const ey = (best.l.y + best.r.y) / 2;
  const mouth = blobs.filter((q) => q.y > ey + (g.neck - g.top) * 0.12 && Math.abs(q.x - g.cx) < (g.neck - g.top) * 0.2).sort((a, b) => b.n - a.n)[0];
  const hex = (q: number) => Math.min(255, q).toString(16).padStart(2, '0');
  return { eyeL: best.l, eyeR: best.r, ...(mouth ? { mouth } : {}), skin: `#${hex(sr)}${hex(sg)}${hex(sb)}`, eyeColor: best.l.color, mouthColor: mouth?.color ?? '#6a2a2a' };
}
