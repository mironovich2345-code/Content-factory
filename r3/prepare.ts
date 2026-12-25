import { prepareSequence } from '../r2/mg/preflight.js';
import { type Scene } from '../r1/engine/scene.js';
import type { Prepared } from './overlays.js';

export function prepareOverlays(s: Scene): Prepared[] {
  const ids = new Set<string>();
  const { fps, w, h } = s.format;
  if (!s.overlays.length) return [];
  if (w !== 1080 || h !== 1920 || ![24, 30, 60].includes(fps) || s.duration > 3600)
    throw Error('Unsupported overlay format');
  return s.overlays.map(({ id, t, dur, anchor, layer: raw }) => {
    try {
      if (ids.has(id)) throw Error('Duplicate overlay');
      ids.add(id);
      if (t + dur > s.duration + 1e-9) throw Error('Outside scene');
      const { grid, layer } = prepareSequence(raw, { t, dur, fps });
      if (grid.from + grid.durationInFrames > Math.round(s.duration * fps))
        throw Error('Outside rendered frames');
      if (anchor.mode === 'screen') {
        if (!layer.transparent || layer.effects?.some((e) => !['glass', 'outline'].includes(e.type)))
          throw Error('Screen requires transparency without background effects');
      } else {
        const props = s.props.filter((p) => p.id === anchor.prop);
        const p = props[0];
        if (!p || props.length !== 1 || !p.visible) throw Error('Missing or ambiguous device');
        // Stable event order matches propState. Apply every update before testing
        // the sample, including multiple state changes between two frames.
        const states = [...p.states].sort((a, b) => a.t - b.t);
        let state = p.state;
        let next = 0;
        for (let i = 0; i < grid.durationInFrames; i++) {
          const now = (grid.from + i) / fps;
          while (next < states.length && states[next]!.t <= now) state = states[next++]!.state;
          if (state !== anchor.state) throw Error('Inactive device state');
        }
        const [, , width, height] = anchor.rect;
        const bottom = (1080 * height) / width;
        if (
          bottom > 1920.001 ||
          layer.items.some((n) => n.y + n.h > bottom + 0.001 || n.y < 0 || n.x < 0 || n.x + n.w > 1080)
        )
          throw Error('Outside device viewport');
      }
      return { id, layer, anchor, grid };
    } catch (e) {
      throw Error(id + ': ' + String(e).slice(0, 512), { cause: e });
    }
  });
}
