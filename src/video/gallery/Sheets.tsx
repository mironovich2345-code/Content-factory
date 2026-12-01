import type React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { Character, type MotionState, STILL } from '../characters/Character.js';
import { CHARACTER_IDS, CHARACTERS, GENNADY_LOOKS, type LookId } from '../characters/specs.js';
import { LookSheet, LooksOverview } from './LookSheets.js';
import { GagSheet } from './GagSheet.js';
import { Location, LOCATION_LABEL_RU, LOCATIONS } from '../locations/Locations.js';
import { Prop, PROP_LABEL_RU, PROP_TYPES } from '../props/Props.js';
import { EMOTION_LABEL_RU, EMOTION_PARAMS, EMOTIONS } from '../rig/emotions.js';
import { POSE_HANDS, POSE_LABEL_RU, POSE_PARAMS, POSES } from '../rig/poses.js';
import { blinkAt } from '../engine/sample.js';
import { ensureFonts } from '../style/fonts.js';
import { FONT_FAMILY, PALETTE as P } from '../style/tokens.js';

/** Листы для Character Gallery (визуальная приёмка). Все — из тех же компонентов, что и мультфильм. */

export type SheetMode = 'emotions' | 'poses' | 'cast' | 'locations' | 'props' | 'motions' | 'look' | 'looks' | 'gags';

export interface SheetProps {
  mode: SheetMode;
  character?: string;
  [key: string]: unknown;
}

function Grid({ title, cells, cols, cellH, render }: { title: string; cells: string[]; cols: number; cellH: number; render: (i: number, cx: number, cy: number, w: number) => React.ReactNode }) {
  const w = 1080 / cols;
  return (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%">
      <rect width={1080} height={1920} fill={P.cream} />
      <text x={540} y={120} textAnchor="middle" fontSize={56} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
        {title}
      </text>
      <rect x={440} y={146} width={200} height={10} rx={5} fill={P.red} />
      {cells.map((label, i) => {
        const cx = (i % cols) * w + w / 2;
        const cy = 220 + Math.floor(i / cols) * cellH;
        return (
          <g key={i}>
            <rect x={cx - w / 2 + 10} y={cy} width={w - 20} height={cellH - 20} rx={16} fill={P.creamLight} stroke={P.grey200} strokeWidth={4} />
            {render(i, cx, cy, w)}
            <text x={cx} y={cy + cellH - 44} textAnchor="middle" fontSize={32} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function Sheet({ mode, character = 'gennady', ...rest }: SheetProps) {
  ensureFonts();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const spec = CHARACTERS[character] ?? CHARACTERS.gennady!;
  if (mode === 'look') return <LookSheet look={(GENNADY_LOOKS as readonly string[]).includes(String(rest.look)) ? (rest.look as LookId) : 'classic'} t={t} />;
  if (mode === 'looks') return <LooksOverview t={t} />;
  if (mode === 'gags') return <GagSheet t={t} look={rest.look as LookId | undefined} />;
  if (mode === 'emotions') {
    return (
      <Grid
        title={`${spec.name}: эмоции`}
        cells={EMOTIONS.map((e) => EMOTION_LABEL_RU[e])}
        cols={2}
        cellH={336}
        render={(i, cx, cy, w) => (
          <g>
            <defs>
              <clipPath id={`emo${i}`}>
                <rect x={cx - w / 2 + 14} y={cy + 4} width={w - 28} height={256} rx={14} />
              </clipPath>
            </defs>
            {/* крупный план: голова и плечи */}
            <g clipPath={`url(#emo${i})`}>
              <g transform={`translate(${cx} ${cy + 136}) scale(${spec.species === 'rabbit' ? 0.62 : 0.72}) translate(0 ${spec.species === 'rabbit' ? 900 : 860})`}>
                <Character spec={spec} face={EMOTION_PARAMS[EMOTIONS[i]!]} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={{ ...STILL, t }} uid={`e${i}`} />
              </g>
            </g>
          </g>
        )}
      />
    );
  }
  if (mode === 'poses') {
    return (
      <Grid
        title={`${spec.name}: позы`}
        cells={POSES.map((p) => POSE_LABEL_RU[p])}
        cols={2}
        cellH={420}
        render={(i, cx, cy) => (
          <g transform={`translate(${cx} ${cy + 360}) scale(0.32)`}>
            <Character spec={spec} face={EMOTION_PARAMS.neutral} pose={POSE_PARAMS[POSES[i]!]} hands={POSE_HANDS[POSES[i]!]} motion={{ ...STILL, t: 0.3 }} uid={`p${i}`} />
          </g>
        )}
      />
    );
  }
  if (mode === 'cast') {
    return (
      <Grid
        title="Персонажи"
        cells={CHARACTER_IDS.map((id) => CHARACTERS[id]!.name)}
        cols={2}
        cellH={560}
        render={(i, cx, cy) => {
          const s = CHARACTERS[CHARACTER_IDS[i]!]!;
          return (
            <g transform={`translate(${cx} ${cy + 470}) scale(${s.species === 'rabbit' ? 0.36 : 0.4})`}>
              <Character spec={s} face={EMOTION_PARAMS[i === 0 ? 'confident' : 'neutral']} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={{ ...STILL, t }} uid={`c${i}`} />
            </g>
          );
        }}
      />
    );
  }
  if (mode === 'locations') {
    return (
      <Grid
        title="Локации"
        cells={LOCATIONS.map((l) => LOCATION_LABEL_RU[l])}
        cols={2}
        cellH={560}
        render={(i, cx, cy, w) => (
          <g>
            <defs>
              <clipPath id={`loc${i}`}>
                <rect x={cx - w / 2 + 24} y={cy + 14} width={w - 48} height={460} rx={10} />
              </clipPath>
            </defs>
            <g clipPath={`url(#loc${i})`}>
              <g transform={`translate(${cx - w / 2 + 24} ${cy + 14}) scale(${(w - 48) / 1080}) translate(0 ${-560})`}>
                <Location id={LOCATIONS[i]!} t={t} />
              </g>
            </g>
          </g>
        )}
      />
    );
  }
  if (mode === 'props') {
    return (
      <Grid
        title="Реквизит"
        cells={PROP_TYPES.map((p) => PROP_LABEL_RU[p])}
        cols={3}
        cellH={420}
        render={(i, cx, cy) => {
          const type = PROP_TYPES[i]!;
          const big = type === 'desk' || type === 'whiteboard' || type === 'chair' || type === 'crm';
          return (
            <g transform={`translate(${cx} ${cy + 330}) scale(${big ? 0.42 : 0.62})`}>
              <Prop type={type} t={t} progress={1} />
            </g>
          );
        }}
      />
    );
  }
  // motions: анимированная демонстрация движений
  const motions: Array<{ label: string; m: (t: number) => Partial<MotionState>; pose?: keyof typeof POSE_PARAMS; emo?: keyof typeof EMOTION_PARAMS }> = [
    { label: 'моргание', m: (tt) => ({ blink: blinkAt('demo', tt * 2.2) }) },
    { label: 'дыхание', m: () => ({}) },
    { label: 'поворот головы', m: (tt) => ({ headTurn: Math.sin(tt * 1.4) }) },
    { label: 'брови', m: (tt) => ({ browBounce: Math.max(0, Math.sin(tt * 3)) * 2 }), emo: 'surprised' },
    { label: 'глаза', m: (tt) => ({ lookX: Math.sin(tt * 1.7), lookY: Math.cos(tt * 1.3) * 0.6 }) },
    { label: 'жестикуляция', m: () => ({}), pose: 'explain' },
    { label: 'ходьба', m: (tt) => ({ walk: tt * 1.7 }) },
    { label: 'рот при речи', m: (tt) => ({ talk: Math.max(0, Math.sin(tt * 2 * Math.PI * 4.2)) * 0.9 }) },
  ];
  return (
    <AbsoluteFill>
      <Grid
        title="Геннадий: движения"
        cells={motions.map((x) => x.label)}
        cols={2}
        cellH={420}
        render={(i, cx, cy) => {
          const d = motions[i]!;
          return (
            <g transform={`translate(${cx} ${cy + 360}) scale(0.32)`}>
              <Character
                spec={spec}
                face={EMOTION_PARAMS[d.emo ?? 'neutral']}
                pose={POSE_PARAMS[d.pose ?? 'stand']}
                hands={POSE_HANDS[d.pose ?? 'stand']}
                motion={{ ...STILL, t, ...d.m(t) }}
                uid={`m${i}`}
              />
            </g>
          );
        }}
      />
    </AbsoluteFill>
  );
}
