import type { Item } from './model.js';

// Only absorb floating-point noise at shared boundaries, in seconds.
export const epsilon = 1e-9;
export const before = (a: number, b: number) => a < b - epsilon;
export const firstFrame = (seconds: number, fps: number) => Math.ceil((seconds - epsilon) * fps);
export function sequenceWindow(start: number, duration: number, fps: number) {
  if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(fps) || duration <= 0 || fps <= 0)
    throw Error('Invalid sequence timing');
  const from = firstFrame(start, fps);
  const durationInFrames = firstFrame(start + duration, fps) - from;
  if (durationInFrames <= 0) throw Error('Empty sequence');
  const phase = from / fps - start;
  return { from, durationInFrames, phase: Math.abs(phase) <= epsilon ? 0 : phase };
}
// Only actual samples in [start, end) count. An entrance may start at opacity zero.
export function hasFrame(start: number, end: number, fps: number, phase: number, visible: (t: number) => boolean) {
  const stop = firstFrame(end - phase, fps);
  if (!Number.isSafeInteger(stop)) throw Error('Invalid frame grid');
  for (let i = Math.max(0, firstFrame(start - phase, fps)); i < stop; i++) {
    if (visible(phase + i / fps)) return true;
  }
  return false;
}
export function contactTimes(e: { t: number; dur: number }, fps: number, phase: number) {
  const at = e.t + e.dur;
  const frame = phase + firstFrame(at - phase, fps) / fps;
  return at === frame ? [at] : [at, frame];
}

export function timingErrors(n: Item, duration: number, parent?: Item) {
  const start = Math.max(n.t, parent?.t ?? 0);
  const end = Math.min(duration, parent?.end ?? duration, n.end ?? duration);
  const errors: string[] = [];
  if (start >= end || (n.end ?? duration) > duration) errors.push('Элемент вне интервала показа');
  function check(t: number, dur = 0) {
    if (before(t, start) || t >= end || before(end, t + dur)) errors.push('Событие выходит за интервал элемента');
  }
  if (n.kind === 'browser') {
    for (const v of n.navigation) check(v.t);
    for (const v of n.scroll) check(v.t, v.dur);
  } else if (n.kind === 'terminal') {
    for (const row of n.lines) {
      check(row.t, row.typing);
      if (row.progress) check(row.progress.t, row.progress.dur);
    }
  } else if (n.kind !== 'graphic') {
    if (n.typing) check(n.typing.t, n.typing.dur);
    if (n.progress) check(n.progress.t, n.progress.dur);
  }
  return errors;
}
