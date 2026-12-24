import { localTime, sampleIndex, type FrameGrid } from '../mg/grid.js';
import React from 'react';
import { Composition, registerRoot, getInputProps } from 'remotion';
import { MotionLayer } from '../mg/Layer.js';
import type { TextMeasurements } from './scene.js';
import { leafText, terminalText, type Layer, type Item } from '../mg/model.js';
import { clippedText, svgTextErrors } from '../mg/text.js';

// Completed lines and reachable typing states share the actual DOM and fonts.
const { layer, grid } = getInputProps() as { layer: Layer; grid: FrameGrid };
layer.motion = undefined;
layer.cursor = undefined;
type Track = { id: string; row: number; start: number; end: number; text: (time: number) => string };
const tracks: Track[] = [];
function show(item: Item, parentEnd = layer.duration) {
  const end = Math.min(parentEnd, item.end ?? parentEnd);
  if (item.kind === 'browser') item.children.forEach((child) => show(child, end));
  else if (item.kind === 'terminal') {
    item.lines.forEach((v, row) => {
      if (v.typing)
        tracks.push({
          id: item.id,
          row,
          start: v.t,
          end: Math.min(end, v.t + v.typing),
          text: (t) => terminalText(v, t),
        });
    });
  } else if (item.kind !== 'graphic' && item.kind !== 'progress' && item.kind !== 'wave' && item.typing) {
    const e = item.typing;
    tracks.push({
      id: item.id,
      row: 0,
      start: e.t,
      end: Math.min(end, e.t + e.dur + 0.25),
      text: (t) => leafText(item, t),
    });
  }
  item.end = undefined;
  item.exit = 0;
}
layer.items.forEach((item) => show(item));
function measureTyping(hits: Map<string, string>) {
  const frames = new Map<string, number>();
  let remaining = 200000;
  for (const track of tracks) {
    if (hits.has(track.id)) continue;
    const el = document.querySelector<HTMLElement>(
      '[data-id="' + track.id + '"] [data-typing="' + track.row + '"]',
    );
    if (!el) throw Error('Missing typing element ' + track.id);
    const full = el.textContent;
    const stop = sampleIndex(grid, track.end);
    if (!Number.isSafeInteger(stop)) throw Error('Invalid typing grid');
    for (let frame = sampleIndex(grid, track.start); frame < stop;) {
      if (--remaining < 0) throw Error('Typing measurement budget exceeded');
      const value = track.text(localTime(grid, frame));
      el.textContent = value;
      if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
        frames.set(track.id, frame);
        hits.set(
          track.id,
          'typing frame ' + (grid.from + frame) + ' ' + el.scrollWidth + ' / ' + el.clientWidth,
        );
        break;
      }
      // The prefix grows monotonically. Skip repeats, not intermediate glyphs.
      let lo = frame + 1,
        hi = stop;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (track.text(localTime(grid, mid)) === value) lo = mid + 1;
        else hi = mid;
      }
      frame = lo;
    }
    el.textContent = full;
  }
  return frames;
}
function TextFrame() {
  React.useLayoutEffect(() => {
    const hits = new Map([...clippedText(), ...svgTextErrors(0)]);
    const frames = measureTyping(hits);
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
    console.log(
      'R2-TEXT ' +
        JSON.stringify({
          hits: [...hits].map(([id, detail]) =>
            frames.has(id) ? [id, detail, frames.get(id)] : [id, detail],
          ),
          labels,
          wrapped,
        }),
    );
  }, []);
  return <MotionLayer layer={layer} time={layer.duration + 1} />;
}
registerRoot(() => (
  <Composition
    id="Text"
    component={TextFrame}
    durationInFrames={1}
    width={1080}
    height={1920}
    fps={grid.fps}
  />
));
