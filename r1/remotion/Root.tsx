import React from 'react';
import { AbsoluteFill, Composition, useCurrentFrame, useVideoConfig } from 'remotion';
import { CharacterSchema, type Character } from '../engine/schema.js';
import { ActionsSchema, Performance, Rig, type Actions, type Prop } from '../engine/motion.js';
import { CharacterView, PropShape } from '../engine/render.js';
import { SceneView, type SceneViewProps } from './Scene.js';

/** R1: сцена-стенд. Все персонажи рисуются ОДНИМ движком; различаются только данные (cf-character/1 + cf-actions/1). */
export interface CastItem { character: Character; actions: Actions; scale?: number; label?: string }
export interface SceneProps { cast: CastItem[]; props: Prop[]; seats: { x: number; y: number }[]; durationSec: number; title?: string; floorY?: number; bg?: string; [k: string]: unknown }

const W = 1280; const H = 720;

const Stage: React.FC<SceneProps> = ({ cast, props, seats, title, floorY = 640, bg = '#f4efe6' }) => {
  const frame = useCurrentFrame(); const { fps } = useVideoConfig(); const t = frame / fps;
  const perfs = React.useMemo(() => cast.map((c) => { const ch = CharacterSchema.parse(c.character); const rig = new Rig(ch); return { rig, perf: new Performance(rig, ActionsSchema.parse(c.actions), props), scale: c.scale ?? 1, label: c.label }; }), [cast, props]);
  return (
    <AbsoluteFill style={{ background: bg }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <rect x={0} y={floorY} width={W} height={H - floorY} fill="#d9cbb3" />
        <line x1={0} x2={W} y1={floorY} y2={floorY} stroke="#b8a487" strokeWidth={3} />
        <rect x={60} y={90} width={220} height={150} rx={8} fill="#cfe3f2" stroke="#8fa9bd" strokeWidth={4} />
        {seats.map((s, i) => (
          <g key={`s${i}`} transform={`translate(${s.x} ${floorY})`}>
            <rect x={-60} y={s.y - 14} width={120} height={16} rx={5} fill="#8b5e3c" stroke="#4a3020" strokeWidth={3} />
            <rect x={-54} y={s.y} width={10} height={-s.y} fill="#6b4529" /><rect x={44} y={s.y} width={10} height={-s.y} fill="#6b4529" />
            <rect x={-60} y={s.y - 110} width={14} height={100} rx={4} fill="#8b5e3c" stroke="#4a3020" strokeWidth={3} />
          </g>
        ))}
        {props.map((p) => (perfs.some((q) => q.perf.isHeld(t, p.id)) ? null : (
          <g key={p.id}>
            <rect x={p.x - 70} y={floorY - p.y * -1 - 0} width={0} height={0} />
            <g transform={`translate(0 ${floorY})`}><rect x={p.x - 60} y={p.y} width={120} height={12} rx={4} fill="#a0784f" stroke="#4a3020" strokeWidth={3} /><rect x={p.x - 6} y={p.y + 12} width={12} height={-p.y - 12} fill="#7a5636" /><PropShape p={{ ...p, y: p.y }} /></g>
          </g>
        )))}
        {perfs.map((q, i) => {
          const f = q.perf.frame(t);
          return (
            <g key={i} transform={`translate(${f.x} ${floorY}) scale(${f.dir * q.scale} ${q.scale})`}>
              <ellipse cx={0} cy={2} rx={q.rig.c.proportions.height * 0.16} ry={8} fill="#000" opacity={0.12} />
              <CharacterView rig={q.rig} frame={f} uid={`c${i}`} />
            </g>
          );
        })}
        {title ? <text x={W / 2} y={48} textAnchor="middle" fontFamily="DejaVu Sans, sans-serif" fontSize={28} fill="#333">{title}</text> : null}
        {perfs.map((q, i) => (q.label ? <text key={`l${i}`} x={q.perf.frame(t).x} y={floorY + 50} textAnchor="middle" fontFamily="DejaVu Sans, sans-serif" fontSize={20} fill="#555">{q.label}</text> : null))}
      </svg>
    </AbsoluteFill>
  );
};

export const Root: React.FC = () => (
  <>
  <Composition id="R1Scene" component={Stage as unknown as React.FC<Record<string, unknown>>} width={W} height={H} fps={30} durationInFrames={300}
    defaultProps={{ cast: [], props: [], seats: [], durationSec: 10 } as unknown as Record<string, unknown>}
    calculateMetadata={({ props }) => ({ durationInFrames: Math.round(((props as unknown as SceneProps).durationSec) * 30) })} />

    <Composition id="R1Scene916" component={SceneView as unknown as React.FC<Record<string, unknown>>} width={1080} height={1920} fps={30} durationInFrames={300}
      defaultProps={{ scene: {}, characters: {} } as unknown as Record<string, unknown>}
      calculateMetadata={({ props }) => {
        const scene = props.scene as {duration:number;format?:{fps:number}};
        const fps = scene.format?.fps ?? 30;
        return {fps,durationInFrames:Math.round(scene.duration*fps)};
      }} />
  </>
);
