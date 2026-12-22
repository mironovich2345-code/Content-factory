import { sequenceWindow } from '../mg/timing.js';
import { clippedText, svgTextErrors } from './text.js';
import React from 'react';
import { Composition, registerRoot, useCurrentFrame, useVideoConfig, getInputProps } from 'remotion';
import { MotionLayer } from './Layer.js';
import { parseLayer } from './model.js';
const { layer: raw, checkText } = getInputProps();
const layer = parseLayer(raw);
function Frame() {
  const frame = useCurrentFrame(),
    { fps } = useVideoConfig();
  React.useLayoutEffect(() => {
    const clipped = [...clippedText(), ...svgTextErrors(checkText ? 30 : 0)];
    if (clipped.length) throw Error('TEXT_CLIPPED at frame ' + frame + ': ' + JSON.stringify(clipped));
  }, [frame]);
  return <MotionLayer layer={layer} time={frame / fps} />;
}
registerRoot(() => (
  <Composition
    id="MotionUI"
    component={Frame}
    durationInFrames={sequenceWindow(0, layer.duration, 30).durationInFrames}
    width={1080}
    height={1920}
    fps={30}
  />
));
