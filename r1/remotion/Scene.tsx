import {Device, Screen} from '../../r3/OverlayView.js';
import type {Prepared} from '../../r3/overlays.js';
import {inspectFrame} from '../../r3/frame.js';
// Исполнитель cf-scene/1: окружение с параллаксом, персонажи (общий движок R1), предметы с состояниями,
// камера по планам, переходы, свет, моушн-графика и подписи. Один компонент на все сцены и профили.
import React from 'react';
import { cancelRender,continueRender,delayRender,AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { CharacterSchema, type Character } from '../engine/schema.js';
import { Performance, Rig, type Prop as MotionProp } from '../engine/motion.js';
import { CharacterView } from '../engine/render.js';
import { SceneSchema, animK, cameraAt, propState, type Scene, type Subject } from '../engine/scene.js';
import { src } from '../engine/href.js';
import { LAYER_ASSETS, PROP_ASSETS, PROP_GRIP, SharedDefs } from '../engine/assets.js';
import { Captions, GraphicView } from '../engine/mg.js';

export interface SceneViewProps { layers?: Prepared[]; scene: unknown; characters: Record<string, unknown>; [k: string]: unknown }

const r2 = (v: number) => Math.round(v * 100) / 100;

export const SceneView: React.FC<SceneViewProps> = ({ scene: raw, characters, layers=[] }) => {
  const frame = useCurrentFrame(); const { fps } = useVideoConfig(); const t = frame / fps;
  const s: Scene = React.useMemo(() => SceneSchema.parse(raw), [raw]);
  if(s.overlays.length!==layers.length) throw Error('Unprepared R2 overlays');
  // SVG <image> is not a Remotion Img. Wait for new sprites before capturing.
  const root=React.useRef<SVGSVGElement>(null);
  const decoded=React.useRef(new Map<string,Promise<void>>());
  React.useLayoutEffect(()=>{
    const urls=new Set(Array.from(root.current!.querySelectorAll('image'),el=>el.getAttribute('href')).filter((url):url is string=>!!url));
    const pending=[];
    for(const url of urls){
      let ready=decoded.current.get(url);
      if(!ready){
        const img=new Image();
        img.src=url;
        ready=img.decode();
        decoded.current.set(url,ready);
      }
      pending.push(ready);
    }
    const handle=delayRender('R1 sprite decode');
    Promise.all(pending).then(()=>{
      if(layers.length)inspectFrame(frame,layers);
      continueRender(handle);
    }).catch(cancelRender);
  },[frame,layers]);
  const env = s.environment; const floor = env.floorY; const vw = s.format.w; const vh = s.format.h;
  // персонажи: движок работает в единицах персонажа, поэтому мировые координаты делим на масштаб
  const cast = React.useMemo(() => s.cast.map((c) => {
    const ch: Character = CharacterSchema.parse(characters[c.character]); const rig = new Rig(ch); const k = c.scale;
    // все предметы видны движку (касание reach — любого, взять pickUp — только pickable); размер и хват — по картинке состояния
    const mprops: MotionProp[] = s.props.map((p) => { const im = p.images?.[p.state] ?? p.images?.default ?? (p.images ? Object.values(p.images)[0] : undefined); const q = p.scale / k;
      return { id: p.id, x: p.x / k, y: p.y / k, w: (im?.w ?? 0) * q, h: (im?.h ?? 0) * q, draw: 'cup' as const, ...(im ? { grip: { x: im.grip.x * q, y: im.grip.y * q } } : {}) }; });
    const acts = c.actions.map((a) => (a.do === 'walk' ? { ...a, to: a.to / k } : a.do === 'sit' ? { ...a, seat: { x: a.seat.x / k, y: a.seat.y / k } } : a));
    return { c, rig, k, perf: new Performance(rig, { schema: 'cf-actions/1', start: { x: c.start.x / k, dir: c.start.dir }, actions: acts }, mprops) };
  }), [s, characters]);
  const frames = cast.map((q) => q.perf.frame(t));
  const subjects: Record<string, Subject> = {};
  cast.forEach((q, i) => { subjects[`cast:${q.c.id}`] = { x: frames[i]!.x * q.k, floor, height: q.rig.c.proportions.height * q.k }; });
  for (const p of s.props) subjects[`prop:${p.id}`] = { x: p.x, floor: floor + p.y, height: 260 * p.scale };
  const cam = cameraAt(s, t, subjects);
  const shot = s.shots[cam.shot]!;
  // переходы между планами
  let trBlur = 0; let iris = 1; let whip = 0;
  if (cam.shot > 0 && cam.sinceCut < 0.4) {
    const k = cam.sinceCut / 0.4;
    if (shot.transition === 'blur') trBlur = (1 - k) * 22;
    if (shot.transition === 'iris') iris = Math.min(1, k * 1.1);
    if (shot.transition === 'whip') whip = (1 - k) * (1 - k) * 260;
  }
  const W = env.world.w; const H = env.world.h; const base = Math.max(vw / W, vh / H);
  // экранное преобразование слоя глубины d (параллакс): d=0 неподвижен, d=1 — плоскость персонажей
  const tf = (d: number) => { const sc = base * (1 + (cam.zoom - 1) * d); const cx = W / 2 + (cam.cx - W / 2) * d; const cy = H / 2 + (cam.cy - H / 2) * d; return `translate(${r2(vw / 2 - cx * sc + whip * d)} ${r2(vh / 2 - cy * sc)}) scale(${r2(sc)})`; };
  const held = new Set<string>(); cast.forEach((q) => s.props.forEach((p) => { if (q.perf.isHeld(t, p.id)) held.add(p.id); }));
  const propImg = (p: Scene['props'][number]) => { const im = p.images?.[propState(p, t)] ?? p.images?.default ?? (p.images ? Object.values(p.images)[0] : undefined); return im; };
  const device = (id:string) => layers.length ? <Device layers={layers} id={id}/> : null;
  const propNode = (id: string, k: number) => {
    const p = s.props.find((x) => x.id === id); if (!p) return null; const im = propImg(p);
    if (im) return <g transform={`scale(${p.scale / k}) translate(${-im.grip.x} ${-im.grip.y})`}><image href={src(im.href)} x={-im.w / 2} y={-im.h} width={im.w} height={im.h} />{device(id)}</g>;
    const A = PROP_ASSETS[p.asset ?? '']; const gr = PROP_GRIP[p.asset ?? ''] ?? { x: 0, y: 0 }; return <g transform={`scale(${p.scale / k}) translate(${-gr.x} ${-gr.y})`}>{A ? A({ state: propState(p, t), t, w: 0, h: 0 }) : null}{device(id)}</g>;
  };
  type Item = { z: number; d: number; blur: number; el: React.ReactNode; key: string };
  const items: Item[] = [];
  for (const L of env.layers) {
    const A = L.asset ? LAYER_ASSETS[L.asset] : undefined;
    items.push({ z: L.z, d: L.depth, blur: L.blur, key: `L-${L.id}`, el: L.kind === 'image' && L.href ? <image href={src(L.href)} x={L.x} y={L.y} width={L.w ?? W} height={L.h ?? H} /> : A ? A({ state: '', t, w: W, h: H }) : null });
  }
  for (const p of s.props) {
    if (!p.visible || held.has(p.id)) continue;
    const a = animK(t, p.enter, p.exit); if (a.o <= 0) continue;
    const A = p.asset ? PROP_ASSETS[p.asset] : undefined;
    const im = propImg(p); const body = im ? <image href={src(im.href)} x={-im.w / 2} y={-im.h} width={im.w} height={im.h} /> : p.kind === 'image' && p.href ? <image href={src(p.href)} x={-100} y={-200} width={200} height={200} /> : A ? A({ state: propState(p, t), t, w: 0, h: 0 }) : null;
    items.push({ z: p.z, d: 1, blur: 0, key: `P-${p.id}`, el: <g opacity={a.o} transform={`translate(${p.x + a.dx} ${floor + p.y + a.dy}) rotate(${p.rotation}) scale(${p.scale * a.s})`}>{body}{device(p.id)}</g> });
  }
  cast.forEach((q, i) => {
    const f = frames[i]!;
    items.push({ z: q.c.z, d: 1, blur: 0, key: `C-${q.c.id}`, el: (
      <g transform={`translate(${r2(f.x * q.k)} ${floor}) scale(${f.dir * q.k} ${q.k})`}>
        <ellipse cx={0} cy={4} rx={q.rig.c.proportions.height * 0.17} ry={12} fill="#000" opacity={0.22} />
        <CharacterView rig={q.rig} frame={f} uid={`c${i}`} renderHeld={(id) => propNode(id, q.k)} />
      </g>) });
  });
  for (const gl of s.lighting.glows) {
    if (gl.when) { const [pid, st] = gl.when.replace('prop:', '').split('='); const p = s.props.find((x) => x.id === pid); if (!p || propState(p, t) !== st) continue; }
    items.push({ z: 90, d: 1, blur: 0, key: `G-${gl.x}-${gl.y}`, el: <circle cx={gl.x} cy={gl.y} r={gl.r} fill={`url(#glow-${gl.color.replace('#', '')})`} opacity={gl.opacity} style={{ mixBlendMode: 'screen' }} /> });
  }
  items.sort((a, b) => a.z - b.z);
  // размытие камеры — только для слоёв за плоскостью персонажей (глубина резкости); персонажи и предметы в фокусе
  const blurOf = (it: Item) => Math.round((it.blur + cam.blur * Math.max(0, Math.min(1, (1 - it.d) / 0.4)) + trBlur) * 2) / 2;
  const blurs = [...new Set(items.map(blurOf).filter((b) => b > 0))];
  const words = s.narration?.words ?? [];
  return (
    <AbsoluteFill style={{ background: '#111' }}>
      <svg ref={root} width={vw} height={vh} viewBox={`0 0 ${vw} ${vh}`} style={{ position: 'absolute', clipPath: iris < 1 ? `circle(${iris * 120}% at 50% 45%)` : undefined }}>
        <SharedDefs />
        <defs>
          {blurs.map((b) => <filter key={b} id={`bl${String(b).replace('.', '_')}`} x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation={b} /></filter>)}
          {[...new Set(s.lighting.glows.map((g) => g.color))].map((c) => <radialGradient key={c} id={`glow-${c.replace('#', '')}`}><stop offset="0" stopColor={c} stopOpacity="1" /><stop offset="1" stopColor={c} stopOpacity="0" /></radialGradient>)}
        </defs>
        {items.map((it) => { const b = blurOf(it); return <g key={it.key} transform={tf(it.d)} filter={b > 0 ? `url(#bl${String(b).replace('.', '_')})` : undefined}>{it.el}</g>; })}
        {s.lighting.tintOpacity > 0 ? <rect width={vw} height={vh} fill={s.lighting.tint ?? '#000'} opacity={s.lighting.tintOpacity} /> : null}
        <rect width={vw} height={vh} fill="url(#vignette)" opacity={s.lighting.vignette} />
      </svg>
      {s.graphics.map((g) => <GraphicView key={g.id} g={g} t={t} />)}
      <Screen layers={layers}/>
      {s.captions.style !== 'none' ? <Captions plate={s.captions.plate} words={words} t={t} y={s.captions.y} accent={s.captions.accent} /> : null}
    </AbsoluteFill>
  );
};
