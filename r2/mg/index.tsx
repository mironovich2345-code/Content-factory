import React from 'react';
import { Composition, registerRoot, useCurrentFrame, useVideoConfig, getInputProps } from 'remotion';
import { MotionLayer } from './Layer.js';
import { parseLayer } from './model.js';
const layer = parseLayer(getInputProps().layer);
function Frame() {
  const frame = useCurrentFrame(),
    { fps } = useVideoConfig();
  return <MotionLayer layer={layer} time={frame / fps} />;
}
registerRoot(() => (
  <Composition
    id="MotionUI"
    component={Frame}
    durationInFrames={Math.ceil(layer.duration * 30)}
    width={1080}
    height={1920}
    fps={30}
  />
));
