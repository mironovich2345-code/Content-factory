import { before, contactTimes } from './timing.js';
import { z } from 'zod';
import { hex } from './graphics.js';
import type { Layer, Item } from './model.js';
import type { CSSProperties } from 'react';

const direction = z.enum(['left', 'right', 'up', 'down']).default('right');
const timing = {
  t: z.number().nonnegative(),
  dur: z.number().positive(),
  ease: z.enum(['linear', 'out', 'smooth']).default('smooth'),
};
const targets = z.array(z.string().min(1)).min(1).max(100);
const cut = z.strictObject({ ...timing, type: z.enum(['fade', 'slide', 'wipe', 'zoom', 'mask']), direction });
const common = { ...timing, targets };
const event = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('stagger'), gap: z.number().positive(), direction }),
  z.strictObject({ ...common, type: z.literal('reveal'), direction }),
  z.strictObject({ ...common, type: z.enum(['scale', 'pop']) }),
  z.strictObject({ ...common, type: z.enum(['highlight', 'flash']), color: hex.optional() }),
  z.strictObject({ ...common, type: z.literal('focus'), strength: z.number().min(0).max(1).default(0.7) }),
  z.strictObject({ ...common, type: z.literal('enlarge'), factor: z.number().min(1).max(2).default(1.08) }),
]);
export const MotionSchema = z.strictObject({
  scenes: z
    .array(z.strictObject({ items: targets, transition: cut.optional() }))
    .max(50)
    .default([]),
  events: z.array(event).max(200).default([]),
});
type Cut = z.infer<typeof cut>;
type Timing = Pick<Cut, 't' | 'dur' | 'ease'>;
export function fraction(t: number, e: Timing) {
  if (t <= e.t) return 0;
  if (!before(t, e.t + e.dur)) return 1;
  const k = (t - e.t) / e.dur;
  return e.ease === 'linear' ? k : e.ease === 'out' ? 1 - (1 - k) ** 3 : k * k * (3 - 2 * k);
}
const entrance = (type: string) => ['pop', 'scale', 'stagger', 'reveal'].includes(type);
function eventStart(e: z.infer<typeof event>, index: number) {
  return e.t + (e.type === 'stagger' ? index * e.gap : 0);
}
export function entranceTimes(l: Layer) {
  const starts = new Map<string, number>();
  for (const e of l.motion?.events ?? []) {
    if (entrance(e.type)) e.targets.forEach((id, i) => starts.set(id, eventStart(e, i)));
  }
  return starts;
}
export function validateMotion(l: Layer, fps = 30, phase = 0) {
  const m = l.motion;
  if (!m) return;
  const all = new Map(l.items.map((n) => [n.id, n]));
  const groups = new Map<string, [number, number]>();
  let last = 0;
  for (const [i, s] of m.scenes.entries()) {
    const c = s.transition;
    if ((i === 0 && c) || (i > 0 && !c) || (c && (before(c.t, last) || before(l.duration, c.t + c.dur))))
      throw Error('Invalid scene transition order');
    last = c ? c.t + c.dur : 0;
    const next = m.scenes[i + 1]?.transition;
    for (const id of s.items) {
      if (!all.has(id) || groups.has(id)) throw Error('Invalid scene member: ' + id);
      groups.set(id, [c?.t ?? 0, next ? next.t + next.dur : l.duration]);
    }
  }
  const entered = new Set<string>();
  for (const e of m.events) {
    if (new Set(e.targets).size !== e.targets.length) throw Error('Duplicate event target');
    for (const [i, id] of e.targets.entries()) {
      const n = all.get(id);
      const start = eventStart(e, i);
      const [a, b] = groups.get(id) ?? [0, l.duration];
      if (!n || before(start, Math.max(n.t, a)) || start + e.dur > Math.min(b, n.end ?? l.duration) + 1e-9)
        throw Error('Invalid event target or timing: ' + id);
      if (entrance(e.type)) {
        if (entered.has(id)) throw Error('Multiple preset entrances: ' + id);
        entered.add(id);
      }
    }
  }
  // Cursor positions are in screen space. Contacts must happen after
  // the element has settled, including its containing browser.
  for (const e of l.cursor?.events ?? []) {
    const n = l.items.find(
      (n) => n.id === e.target || (n.kind === 'browser' && n.children.some((child) => child.id === e.target)),
    );
    if (!n) throw Error('Unknown cursor target');
    const times = contactTimes(e, fps, phase);
    if (e.action === 'drag') {
      const source = l.items.find(
        (item) =>
          item.id === e.from ||
          (item.kind === 'browser' && item.children.some((child) => child.id === e.from)),
      );
      if (!source) throw Error('Invalid drag');
      const drop = times.at(-1)!;
      // Entrances are monotone. A full focus also has an interior zero
      // where eased progress reaches 1/2, possibly between video frames.
      for (const fx of m.events) {
        if (fx.type !== 'focus' || fx.strength !== 1 || fx.targets.includes(source.id)) continue;
        const peak = fx.t + fx.dur * (fx.ease === 'out' ? 1 - Math.cbrt(0.5) : 0.5);
        if (peak >= e.t && peak <= drop) throw Error('Invisible drag source: ' + e.from);
      }
      for (const t of [e.t, drop]) {
        if (Object.keys(sceneStyle(l, source.id, t)).length || !accents(l, source, t).opacity)
          throw Error('Invisible drag source: ' + e.from);
      }
    }
    for (const at of times) {
      const fx = accents(l, n, at);
      if (
        Object.keys(sceneStyle(l, n.id, at)).length ||
        !fx.opacity ||
        fx.scale !== 1 ||
        fx.dx ||
        fx.dy ||
        (fx.clipPath && fx.opacity < 1)
      )
        throw Error('Cursor contact during transition: ' + e.target);
    }
  }
}
const vectors = { right: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] } as const;
function wipeEdge(direction: Cut['direction'], incoming: boolean) {
  // Insets follow CSS top/right/bottom/left order.
  const edge = { up: 0, right: 1, down: 2, left: 3 }[direction];
  return incoming ? edge : (edge + 2) % 4;
}
function wipe(direction: Cut['direction'], k: number, incoming: boolean) {
  const inset = ['0%', '0%', '0%', '0%'];
  inset[wipeEdge(direction, incoming)] = 100 * (incoming ? 1 - k : k) + '%';
  return 'inset(' + inset.join(' ') + ')';
}
// At a zoom's halfway point both layers have zero opacity.
export function transitionBoundary(c: Cut, incoming: boolean) {
  if (c.type !== 'zoom') return incoming ? c.t : c.t + c.dur;
  return c.t + c.dur * (c.ease === 'out' ? 1 - Math.cbrt(0.5) : 0.5);
}
// Complementary masks cut the outgoing layer too, including when the host is transparent.
export function transitionStyle(c: Cut, t: number, incoming: boolean): CSSProperties {
  const k = fraction(t, c),
    p = incoming ? k : 1 - k;
  const [dx, dy] = vectors[c.direction];
  if (p === 0) return { opacity: 0 };
  if (p === 1) return {};
  switch (c.type) {
    case 'fade':
      return { opacity: p };
    case 'slide': {
      const shift = incoming ? k - 1 : k;
      return { transform: `translate(${dx * shift * 100}%,${dy * shift * 100}%)` };
    }
    case 'zoom': {
      // Two beats keep titles from being superimposed and stay inside the canvas.
      const visible = Math.max(0, 2 * p - 1);
      return {
        opacity: visible * visible * (3 - 2 * visible),
        transform: 'scale(' + (0.78 + 0.22 * visible) + ')',
        transformOrigin: `${50 - 50 * dx}% ${50 - 50 * dy}%`,
      };
    }
    case 'wipe':
      return { clipPath: wipe(c.direction, k, incoming) };
    case 'mask': {
      const x = 540 - 540 * dx,
        y = 960 - 960 * dy,
        r = k * Math.hypot(Math.max(x, 1080 - x), Math.max(y, 1920 - y));
      const outer = incoming ? '' : 'M0 0H1080V1920H0Z ';
      return {
        clipPath: `path(evenodd, "${outer}M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z")`,
      };
    }
  }
}
function activeCut(l: Layer, id: string, t: number) {
  const scenes = l.motion?.scenes;
  const i = scenes?.findIndex((s) => s.items.includes(id)) ?? -1;
  if (!scenes || i < 0) return;
  const start = scenes[i]!.transition,
    end = scenes[i + 1]?.transition;
  if (start && before(t, start.t + start.dur)) return { cut: start, incoming: true };
  if (end && !before(t, end.t)) return { cut: end, incoming: false };
}
export function sceneStyle(l: Layer, id: string, t: number): CSSProperties {
  const active = activeCut(l, id, t);
  return active ? transitionStyle(active.cut, t, active.incoming) : {};
}
export function accents(l: Layer, n: Item, t: number) {
  let opacity = 1,
    scale = 1,
    dx = 0,
    dy = 0;
  let reveal: { edge: number; amount: number } | undefined;
  let clipPath: string | undefined;
  const shadows: string[] = [];
  for (const e of l.motion?.events ?? []) {
    const i = e.targets.indexOf(n.id);
    if (i < 0 && e.type !== 'focus') continue;
    const k = fraction(t, { ...e, t: eventStart(e, i) });
    if (entrance(e.type)) opacity *= k;
    const pulse = k === 1 ? 0 : Math.sin(Math.PI * k) ** 2;
    switch (e.type) {
      case 'stagger': {
        const v = vectors[e.direction];
        dx = -v[0] * 44 * (1 - k);
        dy = -v[1] * 44 * (1 - k);
        break;
      }
      case 'scale':
        scale *= 0.55 + 0.45 * k;
        break;
      case 'pop':
        scale *= 1 + (k - 1) ** 2 * (2.5 * k - 0.55);
        break;
      case 'reveal':
        if (k < 1) {
          clipPath = wipe(e.direction, k, true);
          reveal = { edge: wipeEdge(e.direction, true), amount: 1 - k };
        }
        break;
      case 'focus':
        if (i < 0) opacity *= 1 - pulse * e.strength;
        break;
      case 'enlarge':
        scale *= 1 + pulse * (e.factor - 1);
        break;
      case 'highlight':
      case 'flash': {
        if (!pulse) break;
        const alpha = Math.round(255 * pulse * (e.type === 'flash' ? 0.34 : 1))
          .toString(16)
          .padStart(2, '0');
        shadows.push(
          'inset 0 0 0 ' +
            (e.type === 'flash' ? Math.max(n.w, n.h) : 7) +
            'px ' +
            (e.color ?? l.accent) +
            alpha,
        );
        break;
      }
    }
  }
  if (l.safe) {
    const safe = l.safe;
    scale = Math.min(
      scale,
      1 +
        2 *
          Math.min(
            (n.x - safe.x) / n.w,
            (1080 - safe.x - n.x - n.w) / n.w,
            (n.y - safe.top) / n.h,
            (1920 - safe.bottom - n.y - n.h) / n.h,
          ),
    );
  }
  return { opacity, scale, dx, dy, clipPath, shadows, reveal };
}

// Coordinates after local pose and accents, before the scene wrapper.
export type Bounds = { left: number; top: number; right: number; bottom: number };
export function crop(b: Bounds, edge: number, amount: number) {
  const w = b.right - b.left,
    h = b.bottom - b.top;
  if (edge === 0) b.top += h * amount;
  if (edge === 1) b.right -= w * amount;
  if (edge === 2) b.bottom -= h * amount;
  if (edge === 3) b.left += w * amount;
}
export function intersectsScene(l: Layer, id: string, t: number, b: Bounds) {
  const safe = l.motion && l.safe;
  const screen = {
    left: safe?.x ?? 0,
    top: safe?.top ?? 0,
    right: 1080 - (safe?.x ?? 0),
    bottom: 1920 - (safe?.bottom ?? 0),
  };
  const active = activeCut(l, id, t);
  if (active) {
    const { cut, incoming } = active;
    const k = fraction(t, cut),
      p = incoming ? k : 1 - k;
    if (!p) return false;
    const [dx, dy] = vectors[cut.direction];
    if (cut.type === 'wipe') {
      const mask = { left: 0, top: 0, right: 1080, bottom: 1920 };
      crop(mask, wipeEdge(cut.direction, incoming), 1 - p);
      b.left = Math.max(mask.left, b.left);
      b.right = Math.min(mask.right, b.right);
      b.top = Math.max(mask.top, b.top);
      b.bottom = Math.min(mask.bottom, b.bottom);
    }
    if (cut.type === 'slide' || cut.type === 'zoom') {
      const zoom = cut.type === 'zoom';
      if (zoom && p <= 0.5) return false;
      const scale = zoom ? 0.78 + 0.22 * (2 * p - 1) : 1;
      const shift = incoming ? k - 1 : k;
      const x = zoom ? (540 - 540 * dx) * (1 - scale) : 1080 * dx * shift;
      const y = zoom ? (960 - 960 * dy) * (1 - scale) : 1920 * dy * shift;
      b.left = b.left * scale + x;
      b.right = b.right * scale + x;
      b.top = b.top * scale + y;
      b.bottom = b.bottom * scale + y;
    }
  }
  const x0 = Math.max(screen.left, b.left),
    x1 = Math.min(screen.right, b.right);
  const y0 = Math.max(screen.top, b.top),
    y1 = Math.min(screen.bottom, b.bottom);
  if (x1 <= x0 || y1 <= y0) return false;
  if (active?.cut.type === 'mask') {
    const { cut, incoming } = active;
    const [dx, dy] = vectors[cut.direction];
    const x = 540 - 540 * dx,
      y = 960 - 960 * dy;
    const r = fraction(t, cut) * Math.hypot(Math.max(x, 1080 - x), Math.max(y, 1920 - y));
    return incoming
      ? Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1)) < r
      : Math.hypot(Math.max(x - x0, x1 - x), Math.max(y - y0, y1 - y)) > r;
  }
  return true;
}
