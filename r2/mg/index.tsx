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
    if (!checkText) return;
    for (const text of document.querySelectorAll('svg text')) {
      if (!(text instanceof SVGTextElement)) continue;
      const box = text.getBBox();
      const view = text.ownerSVGElement!.viewBox.baseVal;
      const id = text.closest('[data-id]')?.getAttribute('data-id');
      if (
        box.x < -2 ||
        box.y < -2 ||
        box.x + box.width > view.width + 2 ||
        box.y + box.height > view.height + 2 ||
        parseFloat(getComputedStyle(text).fontSize) < 30
      )
        throw Error(
          'SVG text outside bounds or below 30px: ' + id + ' at frame ' + frame + ' ' + JSON.stringify(box),
        );
    }
  }, [frame]);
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
