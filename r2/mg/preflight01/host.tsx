import React from 'react';
import { AbsoluteFill, Composition, getInputProps, registerRoot } from 'remotion';
import { SequenceLayer } from '../SequenceLayer.js';

// Test host for the R2 adapter. No R1 composition registration.
const props = getInputProps() as React.ComponentProps<typeof SequenceLayer>;
const { grid } = props;
function Host() {
  return (
    <AbsoluteFill style={{ background: '#151827' }}>
      <SequenceLayer {...props} />
    </AbsoluteFill>
  );
}
registerRoot(() => (
  <Composition
    id="TimingHost"
    component={Host}
    width={1080}
    height={1920}
    fps={grid.fps}
    durationInFrames={grid.from + grid.durationInFrames + 1}
  />
));
