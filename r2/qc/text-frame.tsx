import React from 'react';
import { Composition, registerRoot, getInputProps } from 'remotion';
import { MotionLayer } from '../mg/Layer.js';
import type { Layer, Item } from '../mg/model.js';
import { clippedText, svgTextErrors } from '../mg/text.js';

// One layout pass, with completed text even on short-lived/initially hidden items.
// Transforms, scroll and transitions do not change intrinsic line widths.
const layer = getInputProps().layer as Layer;
layer.motion = undefined;
layer.cursor = undefined;
function show(item: Item) {
  item.end = undefined;
  item.exit = 0;
  if (item.kind === 'browser') item.children.forEach(show);
}
layer.items.forEach(show);
function TextFrame() {
  React.useLayoutEffect(() => {
    const hits = new Map([...clippedText(), ...svgTextErrors(0)]);
    for (const item of layer.items) {
      if (item.kind !== 'browser' || !item.navigation.length) continue;
      const address = document.querySelector<HTMLElement>('[data-id="' + item.id + '"] [data-address]')!;
      for (const nav of [item, ...item.navigation]) {
        address.textContent = '●\u2003' + nav.address;
        if (address.scrollWidth > address.clientWidth)
          hits.set(item.id, 'address ' + address.scrollWidth + ' / ' + address.clientWidth);
      }
    }
    console.log('R2-TEXT ' + JSON.stringify([...hits]));
  }, []);
  return <MotionLayer layer={layer} time={layer.duration + 1} />;
}
registerRoot(() => (
  <Composition id="Text" component={TextFrame} durationInFrames={1} width={1080} height={1920} fps={30} />
));
