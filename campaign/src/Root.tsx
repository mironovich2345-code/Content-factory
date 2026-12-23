import React from 'react';
import { Composition } from 'remotion';
import { FPS, H, W, type Timeline } from './kit.js';
import { Reel, reelFrames, type ReelDef } from './Reel.js';
import { Cover } from './Cover.js';
// @ts-expect-error JSON через бандлер
import tl1 from '../data/r1.timeline.json';
// @ts-expect-error JSON через бандлер
import tl2 from '../data/r2.timeline.json';
// @ts-expect-error JSON через бандлер
import tl3 from '../data/r3.timeline.json';
// @ts-expect-error JSON через бандлер
import tl4 from '../data/r4.timeline.json';
// @ts-expect-error JSON через бандлер
import tl5 from '../data/r5.timeline.json';
// @ts-expect-error JSON через бандлер
import tl6 from '../data/r6.timeline.json';
// @ts-expect-error JSON через бандлер
import tl7 from '../data/r7.timeline.json';
// @ts-expect-error JSON через бандлер
import tl8 from '../data/r8.timeline.json';
// @ts-expect-error JSON через бандлер
import tl9 from '../data/r9.timeline.json';
import { R1 } from './reels/r1.js';
import { R2 } from './reels/r2.js';
import { R3 } from './reels/r3.js';
import { R4 } from './reels/r4.js';
import { R5 } from './reels/r5.js';
import { R6 } from './reels/r6.js';
import { R7 } from './reels/r7.js';
import { R8 } from './reels/r8.js';
import { R9 } from './reels/r9.js';

const REELS: [string, ReelDef, Timeline][] = [
  ['R1', R1, tl1 as Timeline],
  ['R2', R2, tl2 as Timeline],
  ['R3', R3, tl3 as Timeline],
  ['R4', R4, tl4 as Timeline],
  ['R5', R5, tl5 as Timeline],
  ['R6', R6, tl6 as Timeline],
  ['R7', R7, tl7 as Timeline],
  ['R8', R8, tl8 as Timeline],
  ['R9', R9, tl9 as Timeline],
];

export const CampaignRoot: React.FC = () => (
  <>
    {REELS.map(([id, def, tl]) => (
      <React.Fragment key={id}>
        <Composition id={id} component={() => <Reel def={def} tl={tl} />} fps={FPS} width={W} height={H} durationInFrames={reelFrames(tl)} />
        <Composition id={`${id}cover`} component={() => <Cover id={id} def={def} tl={tl} />} fps={FPS} width={W} height={H} durationInFrames={1} />
      </React.Fragment>
    ))}
  </>
);
