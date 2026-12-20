import React from 'react';
import { Composition, registerRoot, getInputProps } from 'remotion';
import { MotionLayer } from '../mg/Layer.js';
import type { TextMeasurements } from './scene.js';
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
    const labels: TextMeasurements['labels'] = [];
    const wrapped: TextMeasurements['wrapped'] = [];
    for (const item of layer.items) {
      const root = document.querySelector<HTMLElement>('[data-id="' + item.id + '"]');
      if (!root || hits.has(item.id)) continue;
      if (item.kind === 'graphic' && item.visual.type === 'heading') {
        const lines = Array.from(root.querySelectorAll<SVGTextElement>('svg text'));
        const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
        const content = lines.map((line) => line.textContent).join(' ');
        if (lines.length > 1 && normalize(content) === normalize(item.visual.text)) {
          const boxes = lines.map((line) => line.getBBox());
          if (
            boxes.every(
              (box, i) =>
                box.width > 0 && box.height > 0 && (!i || boxes[i - 1]!.y + boxes[i - 1]!.height <= box.y),
            )
          )
            wrapped.push([
              item.id,
              Math.min(...lines.map((line) => parseFloat(getComputedStyle(line).fontSize))),
            ]);
        }
      }
      // Only plain left-aligned labels have no visible panel or extra adornments.
      if (
        item.kind === 'label' &&
        !item.fill &&
        !item.typing &&
        !item.detail &&
        item.state === 'idle' &&
        item.text
      ) {
        const panel = root.getBoundingClientRect();
        const text = root.firstElementChild?.firstElementChild?.getBoundingClientRect();
        if (text && text.width > 0 && text.height > 0 && panel.width > 0 && panel.height > 0) {
          // Keep the full line box plus a two-pixel guard in scene coordinates.
          labels.push([
            item.id,
            {
              right: Math.min(1, (text.right - panel.left) / panel.width + 2 / item.w),
              top: Math.max(0, (text.top - panel.top) / panel.height - 2 / item.h),
              bottom: Math.min(1, (text.bottom - panel.top) / panel.height + 2 / item.h),
            },
          ]);
        }
      }
      if (item.kind !== 'browser' || !item.navigation.length) continue;
      const address = document.querySelector<HTMLElement>('[data-id="' + item.id + '"] [data-address]')!;
      for (const nav of [item, ...item.navigation]) {
        address.textContent = '●\u2003' + nav.address;
        if (address.scrollWidth > address.clientWidth)
          hits.set(item.id, 'address ' + address.scrollWidth + ' / ' + address.clientWidth);
      }
    }
    console.log('R2-TEXT ' + JSON.stringify({ hits: [...hits], labels, wrapped }));
  }, []);
  return <MotionLayer layer={layer} time={layer.duration + 1} />;
}
registerRoot(() => (
  <Composition id="Text" component={TextFrame} durationInFrames={1} width={1080} height={1920} fps={30} />
));
