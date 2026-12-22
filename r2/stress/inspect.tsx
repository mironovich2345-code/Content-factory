import { sequenceWindow } from '../mg/timing.js';
import React from 'react';
import { Composition, getInputProps, registerRoot, useCurrentFrame } from 'remotion';
import { MotionLayer } from '../mg/Layer.js';
import { parseLayer } from '../mg/model.js';
const layer = parseLayer(getInputProps().layer);
function Inspect() {
  const frame = useCurrentFrame();
  React.useLayoutEffect(() => {
    const clipped = [];
    for (const el of document.querySelectorAll<HTMLElement>('[data-id] div, [data-id] span')) {
      const id = el.closest('[data-id]')?.getAttribute('data-id');
      if (
        el.textContent &&
        getComputedStyle(el).textOverflow === 'ellipsis' &&
        el.scrollWidth > el.clientWidth + 1
      )
        clipped.push({ id, width: el.clientWidth, needed: el.scrollWidth, text: el.textContent });
    }
    const svg = [];
    for (const el of document.querySelectorAll<SVGTextElement>('svg text')) {
      const box = el.getBBox(),
        view = el.ownerSVGElement!.viewBox.baseVal;
      if (
        box.x < -2 ||
        box.y < -2 ||
        box.x + box.width > view.width + 2 ||
        box.y + box.height > view.height + 2
      )
        svg.push(el.closest('[data-id]')?.getAttribute('data-id'));
    }
    console.log('R2-DOM ' + JSON.stringify({ frame, clipped, svg }));
  }, [frame]);
  return <MotionLayer layer={layer} time={frame / 30} />;
}
registerRoot(() => (
  <Composition
    id="Inspect"
    width={1080}
    height={1920}
    durationInFrames={sequenceWindow(0, layer.duration, 30).durationInFrames}
    fps={30}
    component={Inspect}
  />
));
