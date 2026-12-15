import React from 'react';
import type { Character, Part } from './schema.js';
import { src } from './href.js';
import { boneMatrices, type Frame, type Prop, type Rig } from './motion.js';

type M = { a: number; b: number; c: number; d: number; e: number; f: number };
const mstr = (m: M) => `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`;
const ap = (m: M, p: { x: number; y: number }) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Рисует персонажа (любой cf-character/1) в позе кадра. Координаты персонажа: пол y = 0. */
export const CharacterView: React.FC<{ rig: Rig; frame: Frame; uid: string; props?: Prop[]; renderHeld?: (id: string) => React.ReactNode }> = ({ rig, frame, uid, renderHeld }) => {
  const c = rig.c; const mats = boneMatrices(rig, frame);
  const ol = c.style.outline; const ow = c.style.outlineWidth;
  const faceZ = 45;
  const turnPx = frame.face.turn * c.face.eyes.dx * 2.2 * c.face.turnShift;
  const items: { z: number; el: React.ReactNode }[] = [];
  const sp = c.sprites; const spriteFace = sp?.mode === 'sprites';
  // поза-спрайт (путь R): весь персонаж — картинка позы; голова и рот меняются поверх, лёгкое дыхание
  const pose = frame.pose && sp?.poses?.[frame.pose.name];
  if (pose && frame.pose) {
    const breathe = 1 + Math.sin(frame.pose.since * 2.4) * 0.008; const pop = 0.94 + 0.06 * frame.pose.k;
    const head = pose.head; const hs = headSprite(c, frame);
    const ms = mouthSprite(c, frame);
    return (
      <g transform={`scale(${pop} ${pop * breathe})`}>
        <image href={src(pose.href)} x={pose.x} y={pose.y} width={pose.w} height={pose.h} preserveAspectRatio="none" />
        {head && hs && sp?.heads?.neutral ? (() => { const n = sp.heads.neutral; const k = head.w / n.w; return <g transform={`translate(${head.x - n.x * k} ${head.y - n.y * k}) scale(${k})`}><image href={src(hs.href)} x={hs.x} y={hs.y} width={hs.w} height={hs.h} preserveAspectRatio="none" />{ms}</g>; })() : null}
      </g>
    );
  }
  c.parts.forEach((p, i) => {
    if (p.showWhenTurn && (frame.face.turn < p.showWhenTurn.min || frame.face.turn > p.showWhenTurn.max)) return;
    if (sp?.heads && p.id === 'head') return; // голова заменяется спрайтом эмоции
    items.push({ z: p.z, el: <PartView key={`${p.id}${i}`} p={p} m={mats[p.bone]!} mats={mats} rig={rig} shift={(p.parallax ?? 0) * turnPx} uid={`${uid}-${i}`} ol={ol} ow={ow} /> });
  });
  if (sp?.heads) { const hs = headSprite(c, frame); if (hs) items.push({ z: 42, el: <g key="head-sprite" transform={mstr(mats['head']!)}><image href={src(hs.href)} x={hs.x} y={hs.y} width={hs.w} height={hs.h} preserveAspectRatio="none" />{mouthSprite(c, frame)}</g> }); }
  if (!spriteFace) items.push({ z: faceZ, el: <g key="face" transform={mstr(mats['head']!)}><Face c={c} f={frame} uid={uid} shift={turnPx} /></g> });
  if (frame.held && renderHeld) {
    // предмет в кисти: центр кисти (середина кости), под слоем самой кисти — пальцы поверх предмета
    const hb = rig.bone[`hand${frame.held.hand}`]; const hm = mats[`hand${frame.held.hand}`];
    const at = hb && hm ? ap(hm, { x: (hb.joint.x + hb.tip.x) / 2, y: (hb.joint.y + hb.tip.y) / 2 }) : frame.held.at;
    const handZ = Math.min(...c.parts.filter((p) => p.bone === `hand${frame.held!.hand}`).map((p) => p.z), 60);
    items.push({ z: handZ - 0.01, el: <g key="held" transform={`translate(${r1(at.x)} ${r1(at.y)})`}>{renderHeld(frame.held.prop)}</g> });
  }
  items.sort((a, b) => a.z - b.z);
  return (
    <g>
      {items.map((x) => x.el)}
      {frame.held && !renderHeld ? <PropShape p={{ id: frame.held.prop, x: frame.held.at.x, y: frame.held.at.y, w: 0, h: 0, draw: 'cup' }} held /> : null}
    </g>
  );
};

/** Голова по текущей эмоции; при моргании — голова с закрытыми глазами. */
function headSprite(c: Character, f: Frame) {
  const H = c.sprites?.heads; if (!H) return undefined;
  if (f.face.blink > 0.5 && H.blink) return H.blink;
  return H[f.face.emotion] ?? H.neutral;
}
/** Рот-визема поверх головы — только во время речи (в покое рот нарисован в самой голове). */
function mouthSprite(c: Character, f: Frame): React.ReactNode {
  const sp = c.sprites; if (!sp?.mouths || !sp.mouth || f.face.viseme === 'X') return null;
  const m = sp.mouths[f.face.viseme] ?? sp.mouths.X; if (!m) return null;
  const w = sp.mouth.w; const h = w / m.aspect;
  return <image href={src(m.href)} x={sp.mouth.x - w / 2} y={sp.mouth.y - h / 2} width={w} height={h} preserveAspectRatio="none" />;
}

const PartView: React.FC<{ p: Part; m: M; mats: Record<string, M>; rig: Rig; shift: number; uid: string; ol: string; ow: number }> = ({ p, m, mats, rig, shift, uid, ol, ow }) => {
  const clipId = `clip-${uid}`;
  const clip = p.clip ? <clipPath id={clipId}><polygon points={p.clip.map((q) => `${q.x},${q.y}`).join(' ')} /></clipPath> : null;
  if (p.kind === 'limb') {
    const U = rig.bone[p.upper]!; const L = rig.bone[p.lower]!;
    const a = ap(mats[p.upper]!, U.joint); const b = ap(mats[p.lower]!, L.joint); const e = ap(mats[p.lower]!, L.tip);
    const sw = p.strokeWidth ?? ow; const st = p.stroke ?? ol;
    const seg = (x: { x: number; y: number }, y: { x: number; y: number }, w: number, col: string, extra = 0) => <line x1={r1(x.x)} y1={r1(x.y)} x2={r1(y.x)} y2={r1(y.y)} stroke={col} strokeWidth={w + extra} strokeLinecap="round" />;
    return (
      <g opacity={p.opacity ?? 1}>
        {sw > 0 ? <>{seg(a, b, p.widths[0], st, sw * 2)}{seg(b, e, p.widths[1], st, sw * 2)}</> : null}
        {seg(a, b, p.widths[0], p.fill)}{seg(b, e, p.widths[1], p.fill)}
        <circle cx={r1(b.x)} cy={r1(b.y)} r={Math.min(p.widths[0], p.widths[1]) / 2} fill={p.fill} />
      </g>
    );
  }
  const inner = p.kind === 'path'
    ? <path d={p.d} fill={p.fill} stroke={p.stroke ?? 'none'} strokeWidth={p.strokeWidth ?? 0} strokeLinejoin="round" strokeLinecap="round" />
    : <image href={src(p.href)} x={p.x} y={p.y} width={p.w} height={p.h} preserveAspectRatio="none" />;
  return (
    <g transform={mstr(m)} opacity={p.opacity ?? 1}>
      {clip}
      <g transform={shift ? `translate(${r1(shift)} 0)` : undefined} clipPath={clip ? `url(#${clipId})` : undefined}>{inner}</g>
    </g>
  );
};

/** Лицо: глаза (взгляд, веки, моргание), брови, рот (виземы + эмоция), нос, румянец — параметрически, для любого персонажа. */
const Face: React.FC<{ c: Character; f: Frame; uid: string; shift: number }> = ({ c, f, uid, shift }) => {
  const F = c.face; const E = F.eyes; const e = f.face.expr; const t = f.face.turn;
  const cover = F.cover?.map((k, i) => <ellipse key={`cv${i}`} cx={k.cx} cy={k.cy} rx={k.rx} ry={k.ry} fill={k.fill} />);
  const eyes = [-1, 1].map((k) => {
    const far = (k < 0 && t > 0) || (k > 0 && t < 0);
    const sx = 1 - (far ? Math.abs(t) * 0.3 : 0);
    const cx = k * E.dx * (1 - Math.abs(t) * 0.12) + shift; const cy = E.y; const rx = E.rx * sx; const ry = E.ry;
    const lid = Math.max(0, Math.min(1, e.lidTop + f.face.blink * 1.05));
    const open = Math.max(0, Math.min(1, 1 - lid - Math.max(0, e.lidBottom) * 0.35));
    const ir = Math.min(rx, ry) * E.irisScale * (E.style === 'sclera' ? 1 : 1);
    const px = cx + f.face.gazeX * (rx - ir) * 0.85; const py = cy + f.face.gazeY * (ry - ir) * 0.7;
    const id = `eye-${uid}-${k}`;
    const topY = cy - ry * (1 + Math.min(0, e.lidTop) * 0.5); const lidY = cy - ry + 2 * ry * (1 - open);
    return (
      <g key={k}>
        <clipPath id={id}><ellipse cx={cx} cy={cy} rx={rx} ry={ry * (1 - Math.min(0, e.lidTop) * 0.4)} /></clipPath>
        {E.style === 'sclera' ? <ellipse cx={cx} cy={cy} rx={rx} ry={ry * (1 - Math.min(0, e.lidTop) * 0.4)} fill={E.sclera} /> : null}
        <g clipPath={`url(#${id})`}>
          {E.style === 'glow'
            ? <><ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={E.iris} /><ellipse cx={px} cy={py} rx={ir * 0.55 * e.pupil} ry={ir * 0.7 * e.pupil} fill={E.sclera} /></>
            : E.style === 'dot'
              ? <><ellipse cx={px} cy={py} rx={rx * 0.85 * e.pupil} ry={ry * 0.92} fill={E.pupil} /><circle cx={px + rx * 0.25} cy={py - ry * 0.35} r={rx * 0.22} fill="#ffffff" /></>
              : <><circle cx={px} cy={py} r={ir} fill={E.iris} /><circle cx={px} cy={py} r={ir * 0.5 * e.pupil} fill={E.pupil} /><circle cx={px + ir * 0.35} cy={py - ir * 0.4} r={ir * 0.25} fill="#ffffff" /></>}
          {/* верхнее веко */}
          <rect x={cx - rx * 1.2} y={topY - ry * 2} width={rx * 2.4} height={Math.max(0, lidY - (topY - ry * 2))} fill={E.lid} />
          {e.lidBottom > 0 ? <ellipse cx={cx} cy={cy + ry * (1.55 - e.lidBottom * 0.5)} rx={rx * 1.3} ry={ry * 0.8} fill={E.lid} /> : null}
        </g>
        {E.outline && E.style !== 'glow' ? <ellipse cx={cx} cy={cy} rx={rx} ry={ry * (1 - Math.min(0, e.lidTop) * 0.4)} fill="none" stroke={E.outline} strokeWidth={Math.max(1, c.style.outlineWidth * 0.6)} /> : null}
        {open < 0.97 ? <line x1={cx - rx} x2={cx + rx} y1={Math.min(lidY, cy + ry)} y2={Math.min(lidY, cy + ry)} stroke={E.outline ?? '#222'} strokeWidth={Math.max(1.2, c.style.outlineWidth * 0.7)} strokeLinecap="round" /> : null}
      </g>
    );
  });
  const brows = F.brows ? [-1, 1].map((k) => {
    const B = F.brows!; const cx = k * B.dx * (1 - Math.abs(t) * 0.12) + shift; const y = B.y + e.browY * E.ry * 1.4;
    const inner = { x: cx - k * B.len / 2, y: y + e.browTilt * E.ry * 0.45 }; const outer = { x: cx + k * B.len / 2, y: y - e.browTilt * E.ry * 0.15 };
    return <path key={`b${k}`} d={`M${inner.x} ${inner.y}Q${cx} ${y - E.ry * 0.25} ${outer.x} ${outer.y}`} stroke={B.color} strokeWidth={B.width} fill="none" strokeLinecap="round" />;
  }) : null;
  const mo = F.mouth; const ms = f.face.mouth;
  const W = mo.w * ms.wide * (1 - ms.round * 0.45) * (1 - Math.abs(t) * 0.15); const O = mo.h * ms.open; const cv = e.mouthCurve;
  const mx = shift * 1.05; const my = mo.y; const cy = my - cv * mo.h * 0.22;
  const mid = `mouth-${uid}`;
  const mouth = O < 1.2
    ? <path d={`M${mx - W / 2} ${cy}Q${mx} ${my + cv * mo.h * 0.38} ${mx + W / 2} ${cy}`} stroke={mo.lip} strokeWidth={Math.max(2, c.style.outlineWidth)} fill="none" strokeLinecap="round" />
    : (() => {
      const d = `M${mx - W / 2} ${cy}C${mx - W * 0.3} ${my - O * 0.45 - ms.round * O * 0.3} ${mx + W * 0.3} ${my - O * 0.45 - ms.round * O * 0.3} ${mx + W / 2} ${cy}C${mx + W * (0.35 - ms.round * 0.05)} ${my + O + cv * mo.h * 0.2} ${mx - W * (0.35 - ms.round * 0.05)} ${my + O + cv * mo.h * 0.2} ${mx - W / 2} ${cy}Z`;
      return (
        <g>
          <clipPath id={mid}><path d={d} /></clipPath>
          <path d={d} fill={mo.inside} />
          <g clipPath={`url(#${mid})`}>
            {ms.teeth ? <rect x={mx - W / 2} y={my - O * 0.6 - mo.h} width={W} height={mo.h + O * 0.45} fill={mo.teeth} /> : null}
            {ms.tongue ? <ellipse cx={mx} cy={my + O * 0.95} rx={W * 0.32} ry={O * 0.45} fill={mo.tongue} /> : null}
          </g>
          <path d={d} fill="none" stroke={mo.lip} strokeWidth={Math.max(2, c.style.outlineWidth)} strokeLinejoin="round" />
        </g>
      );
    })();
  const nose = F.nose ? <path d={F.nose.d} transform={`translate(${shift * 1.15} 0)`} fill={F.nose.fill} stroke={F.nose.stroke ?? 'none'} strokeWidth={Math.max(1.5, c.style.outlineWidth * 0.8)} strokeLinecap="round" /> : null;
  const blush = F.blush && e.blush > 0.02 ? [-1, 1].map((k) => <ellipse key={`bl${k}`} cx={k * E.dx * 1.15 + shift} cy={E.y + E.ry * 1.6} rx={E.rx * 0.9} ry={E.ry * 0.45} fill={F.blush} opacity={e.blush * 0.55} />) : null;
  if (F.overlay === 'minimal') {
    // бережное лицо: исходные глаза и рот картинки; поверх — только веки при моргании и открытый рот при речи
    const lid = Math.max(0, Math.min(1, e.lidTop + f.face.blink * 1.05));
    const lids = lid > 0.45 ? [-1, 1].map((k) => { const cx = k * E.dx; return (
      <g key={`lid${k}`}><ellipse cx={cx} cy={E.y} rx={E.rx * 1.08} ry={E.ry * 1.08} fill={E.lid} />
        <path d={`M${cx - E.rx * 0.85} ${E.y + E.ry * 0.1}Q${cx} ${E.y + E.ry * 0.55} ${cx + E.rx * 0.85} ${E.y + E.ry * 0.1}`} stroke={E.outline ?? '#222'} strokeWidth={Math.max(2, c.style.outlineWidth * 1.4)} fill="none" strokeLinecap="round" /></g>); }) : null;
    const open = O >= 1.2;
    return <g>{lids}{open && mo.patch ? <ellipse cx={mx} cy={my + O * 0.3} rx={mo.w * 0.62} ry={mo.h * 0.42 + O * 0.55} fill={mo.patch} /> : null}{open ? mouth : null}</g>;
  }
  return <g>{cover}{blush}{eyes}{brows}{nose}{mouth}</g>;
};

/** Простые предметы (бесплатно, векторно). */
export const PropShape: React.FC<{ p: Prop; held?: boolean }> = ({ p }) => (
  <g transform={`translate(${p.x} ${p.y})`}>
    <path d="M-16 -34 L16 -34 L13 0 L-13 0 Z" fill="#e8f1ff" stroke="#24324a" strokeWidth={3} strokeLinejoin="round" />
    <path d="M16 -26 Q30 -24 28 -14 Q26 -6 14 -8" fill="none" stroke="#24324a" strokeWidth={3} />
    <path d="M-12 -30 L12 -30 L11 -22 L-11 -22 Z" fill="#8a5a3b" />
    <path d="M-4 -44 q4 -6 0 -12 M5 -44 q4 -6 0 -12" stroke="#9aa6b2" strokeWidth={2.5} fill="none" strokeLinecap="round" />
  </g>
);
