import React from 'react';
import { Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import { MotionLayer } from './Layer.js';
import { localTime, type FrameGrid } from './grid.js';
import type { Layer } from './model.js';

type Props = { layer: Layer; grid: FrameGrid };
function LocalLayer({ layer, grid }: Props) {
  const frame = useCurrentFrame();
  return <MotionLayer layer={layer} time={localTime(grid, frame)} />;
}

// Mount at the root timeline. Sequence already subtracts "from".
export function SequenceLayer({ layer, grid }: Props) {
  const { fps, durationInFrames } = useVideoConfig();
  if (fps !== grid.fps || grid.from + grid.durationInFrames > durationInFrames)
    throw Error('Host does not match Sequence grid');
  return (
    <Sequence from={grid.from} durationInFrames={grid.durationInFrames}>
      <LocalLayer layer={layer} grid={grid} />
    </Sequence>
  );
}
