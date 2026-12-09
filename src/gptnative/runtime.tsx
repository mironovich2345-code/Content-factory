import React from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import { ensureFonts } from '../video/style/fonts.js';
import { FONT_FAMILY, PALETTE as P } from '../video/style/tokens.js';
import { SUBTITLE_ANCHOR, SUBTITLE_STYLE, type SubtitlePos } from '../video/engine/safeZones.js';
import { phraseLines } from '../video/engine/phrases.js';
import { SceneProvider, type SceneInfo } from './kit.js';

/** CF-09: композиция из сцен GPT. Субтитры рисует наш рантайм по общему стандарту безопасных зон; позицию выбирает GPT. */
export interface RuntimeScene {
  id: string;
  startFrame: number;
  durationFrames: number;
  subtitlePos: SubtitlePos;
  info: SceneInfo;
  phrases: { text: string; start: number; end: number }[];
  Component: React.ComponentType;
}

function Subs({ phrases, pos }: { phrases: RuntimeScene['phrases']; pos: SubtitlePos }) {
  const frame = useCurrentFrame();
  const t = frame / 30;
  const ph = phrases.find((p) => t >= p.start && t < p.end);
  if (!ph) return null;
  const lines = phraseLines(ph.text);
  const fs = SUBTITLE_STYLE.fontSize;
  const h = fs * SUBTITLE_STYLE.firstBaseline + (lines.length - 1) * fs * SUBTITLE_STYLE.lineHeight + fs * SUBTITLE_STYLE.descent;
  const top = pos === 'bottom' ? SUBTITLE_ANCHOR.bottom - h - 10 : pos === 'top' ? SUBTITLE_ANCHOR.top : SUBTITLE_ANCHOR.middle - h / 2;
  const k = Math.min(1, (t - ph.start) / 0.1);
  return (
    <svg width={1080} height={1920} viewBox="0 0 1080 1920" style={{ position: 'absolute', left: 0, top: 0 }}>
      <g opacity={k}>
        {lines.map((l, i) => (
          <text key={i} x={540} y={top + fs * SUBTITLE_STYLE.firstBaseline + i * fs * SUBTITLE_STYLE.lineHeight} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight} stroke={P.ink} strokeWidth={SUBTITLE_STYLE.stroke} paintOrder="stroke" strokeLinejoin="round">
            {l}
          </text>
        ))}
      </g>
    </svg>
  );
}

export function GptNativeVideo({ scenes }: { scenes: RuntimeScene[] }): React.ReactElement {
  ensureFonts();
  return (
    <AbsoluteFill style={{ background: P.cream }}>
      {scenes.map((s) => (
        <Sequence key={s.id} from={s.startFrame} durationInFrames={s.durationFrames} layout="none">
          <SceneProvider value={s.info}>
            <AbsoluteFill>
              <s.Component />
              <Subs phrases={s.phrases} pos={s.subtitlePos} />
            </AbsoluteFill>
          </SceneProvider>
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
