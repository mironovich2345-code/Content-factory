import { firstFrame, sequenceWindow } from './timing.js';

// Resolved by the host. Neither the placement nor the derived grid is layer JSON.
export type Placement = Readonly<{ t: number; dur: number; fps: number }>;
export type FrameGrid = Readonly<ReturnType<typeof sequenceWindow> & { fps: number }>;

export function placementGrid({ t, dur, fps }: Placement): FrameGrid {
  if (t < 0 || !Number.isSafeInteger(fps) || fps < 1) throw Error('Invalid host timing');
  const window = sequenceWindow(t, dur, fps);
  // parseLayer samples [0, duration) using phase. Never silently accept a
  // different count if the absolute timeline has lost floating-point precision.
  if (
    !Number.isSafeInteger(window.from + window.durationInFrames) ||
    window.phase < 0 ||
    window.phase >= 1 / fps ||
    firstFrame(dur - window.phase, fps) !== window.durationInFrames
  )
    throw Error('Inconsistent Sequence grid');
  // Math.ceil(-epsilon) yields -0. Keep the in-memory and JSON clocks identical.
  return Object.freeze({ fps, ...window, from: Math.max(0, window.from) });
}
export function localTime(grid: FrameGrid, frame: number) {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= grid.durationInFrames)
    throw Error('Frame outside Sequence');
  return grid.phase + frame / grid.fps;
}
// Half-open bound, so an event after the last sample is not shifted backwards.
export function sampleIndex(grid: FrameGrid, time: number) {
  return Math.max(0, Math.min(grid.durationInFrames, firstFrame(time - grid.phase, grid.fps)));
}
