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
import { R1 } from './reels/r1.js';
import { R2 } from './reels/r2.js';
import { R3 } from './reels/r3.js';

const REELS: [string, ReelDef, Timeline][] = [
  ['R1', R1, tl1 as Timeline],
  ['R2', R2, tl2 as Timeline],
  ['R3', R3, tl3 as Timeline],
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
