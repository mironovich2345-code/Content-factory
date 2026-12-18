import React from 'react';
import { AbsoluteFill } from 'remotion';
import { ensureFonts } from '../../src/video/style/fonts.js';
import { Grain, TL, type Timeline } from './kit.js';
import type { ReelDef } from './Reel.js';

/** Обложка: кадр ролика + крупный заголовок в верхней безопасной зоне. */
export function Cover({ def, tl }: { id: string; def: ReelDef; tl: Timeline }) {
  ensureFonts();
  const shots = def.shots(tl);
  const now = def.cover.at;
  let i = 0;
  for (let k = 0; k < shots.length; k++) if (shots[k]!.at <= now) i = k;
  const s = shots[i]!;
  const d = (shots[i + 1]?.at ?? tl.duration) - s.at;
  return (
    <TL.Provider value={tl}>
      <AbsoluteFill style={{ background: '#000' }}>
        <AbsoluteFill>{s.render(now - s.at, d, now)}</AbsoluteFill>
        <AbsoluteFill style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.65) 0%, rgba(0,0,0,0) 38%)' }} />
        <div style={{ position: 'absolute', top: 250, left: 50, right: 50, textAlign: 'center' }}>
          {def.cover.title.map((l, k) => (
            <div key={k} style={{ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 118, lineHeight: 1.02, color: k === def.cover.title.length - 1 ? '#FFD23F' : '#fff', WebkitTextStroke: '14px #111', paintOrder: 'stroke fill', textShadow: '0 10px 30px rgba(0,0,0,0.6)', textTransform: 'uppercase' }}>
              {l}
            </div>
          ))}
        </div>
        <Grain o={0.05} />
      </AbsoluteFill>
    </TL.Provider>
  );
}
