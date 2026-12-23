import { EffectsSchema, validateEffects } from './effects.js';
import { before, contactTimes, timingErrors, epsilon, hasFrame } from './timing.js';
import { raster, RasterError } from './raster.js';
import {
  MotionSchema,
  validateMotion,
  fraction,
  entranceTimes,
  intersectsScene,
  crop,
  accents,
  transitionBoundary,
} from './presets.js';
export { fraction } from './presets.js';
import { z } from 'zod';
import { visual, themeName, safe, effect, hex as color, themes } from './graphics.js';

const time = z.number().min(0).max(3600);
const size = z.number().positive().max(5000);

const id = z.string().regex(/^[a-zA-Z][\w-]{0,63}$/);
const text = z.string().max(256);
const ease = z.enum(['linear', 'smooth', 'out']).default('smooth');
const transition = { t: time, dur: time.positive(), ease };
const style = {
  color: color.optional(),
  fill: color.optional(),
  font: z
    .enum(['Liberation Serif', 'Noto Sans', 'DejaVu Sans', 'Liberation Sans', 'DejaVu Sans Mono'])
    .optional(),
  size: size.optional(),
  radius: size.optional(),
};
const box = {
  id,
  x: z.number().min(-5000).max(5000),
  y: z.number().min(-5000).max(5000),
  w: size,
  h: size,
  ...style,
  z: z.int().min(-999).max(999).default(0),
  entrance: effect.default('slide'),
  departure: effect.default('slide'),
  easing: z.enum(['linear', 'smooth', 'out']).optional(),
  t: time.default(0),
  end: time.optional(),
  enter: time.default(0.35),
  exit: time.default(0.25),
};
const state = z.enum(['idle', 'loading', 'success', 'error']).default('idle');
const progress = z.strictObject(transition);
const leaf = z.strictObject({
  ...box,
  kind: z.enum(['label', 'input', 'button', 'card', 'notice', 'progress', 'wave']),
  text: text.default(''),
  detail: text.default(''),
  typing: progress.optional(),
  progress: progress.optional(),
  state,
  seed: z.int().min(1).max(999).default(1),
});
const windowLimit = 100;
const sceneLimit = 1000;
const browser = z.strictObject({
  ...box,
  kind: z.literal('browser'),
  navigation: z
    .array(z.strictObject({ t: time, active: z.int().nonnegative(), address: text }))
    .max(100)
    .default([]),
  address: text,
  tabs: z.array(text).min(1).max(4),
  active: z.int().nonnegative().default(0),
  scroll: z
    .array(z.strictObject({ ...transition, to: z.number().nonnegative().max(10000) }))
    .max(windowLimit)
    .default([]),
  children: z.array(leaf).max(100),
});
const terminal = z.strictObject({
  ...box,
  kind: z.literal('terminal'),
  title: text,
  gap: size.default(88),
  lines: z
    .array(z.strictObject({ t: time, text, typing: time.default(0), state, progress: progress.optional() }))
    .min(1)
    .max(50),
});
const cursor = z.strictObject({
  end: time.optional(),
  x: z.number(),
  y: z.number(),
  size: size.default(66),
  events: z
    .array(
      z.strictObject({
        ...transition,
        target: id,
        action: z.enum(['hover', 'click', 'drag']).default('hover'),
        from: id.optional(),
        u: z.number().min(0).max(1).default(0.5),
        v: z.number().min(0).max(1).default(0.5),
      }),
    )
    .max(200),
});
const graphic = z.strictObject({
  ...box,
  kind: z.literal('graphic'),
  visual,
  animate: time.positive().default(1),
  accent: color.optional(),
  weight: z.enum(['400', '700']).default('700'),
});
const layerShape = z.strictObject({
  duration: time.positive(),
  theme: themeName.optional(),
  effects: EffectsSchema.optional(),
  motion: MotionSchema.optional(),
  safe: safe.optional(),
  transparent: z.boolean().default(false),
  background: color.optional(),
  accent: color.default('#c2ff5b'),
  ink: color.default('#151524'),
  success: color.default('#75ffba'),
  error: color.default('#ff705e'),
  font: style.font.default('Noto Sans'),
  size: size.default(40),
  radius: size.default(32),
  items: z
    .array(z.discriminatedUnion('kind', [leaf, browser, terminal, graphic]))
    .min(1)
    .max(100),
  cursor: cursor.optional(),
});
// Check lengths before Zod walks or clones any scroll event.
export const LayerSchema = z.preprocess((raw, ctx) => {
  if (!raw || typeof raw !== 'object' || !('items' in raw) || !Array.isArray(raw.items)) return raw;
  let count = 0;
  for (const [index, item] of raw.items.entries()) {
    if (item?.kind !== 'browser' || !Array.isArray(item.scroll)) continue;
    count += item.scroll.length;
    if (item.scroll.length > windowLimit || count > sceneLimit) {
      ctx.addIssue({
        code: 'custom',
        path: ['items', index, 'scroll'],
        message: 'Scroll limit exceeded (100 per browser, 1000 per scene)',
      });
      return z.NEVER;
    }
  }
  return raw;
}, layerShape);
export type Layer = z.infer<typeof LayerSchema>;
export type Item = Layer['items'][number];
export type Leaf = z.infer<typeof leaf>;
export const chromeHeight = 168;
export function parseLayer(raw: unknown, fps = 30, phase = 0) {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(phase) || phase < 0 || phase >= 1 / fps)
    throw Error('Invalid fps');
  let remainingBytes = 8_000_000;
  const source = LayerSchema.parse(raw);
  const l = source.theme
    ? LayerSchema.parse({
        ink: themes[source.theme].ink,
        accent: themes[source.theme].accent,
        font: themes[source.theme].font,
        radius: themes[source.theme].radius,
        background: themes[source.theme].paper,
        ...(raw as object),
      })
    : source;
  if (l.motion && !l.motion.events.length && !l.motion.scenes.length) delete l.motion;
  if (l.transparent) delete l.background;
  const ids = new Map<string, Item>();
  const parents = new Map<string, Item>();
  function add(n: Item, parent?: Item) {
    if (parent) parents.set(n.id, parent);
    if (ids.has(n.id) || timingErrors(n, l.duration, parent).length)
      throw Error('Invalid id or interval: ' + n.id);
    ids.set(n.id, n);
  }
  for (const n of l.items) {
    add(n);
    if (
      l.safe &&
      (n.x < l.safe.x || n.y < l.safe.top || n.x + n.w > 1080 - l.safe.x || n.y + n.h > 1920 - l.safe.bottom)
    )
      throw Error('Outside safe area: ' + n.id);
    if (n.kind === 'graphic') {
      const v = n.visual;
      if (v.type === 'image') {
        remainingBytes -= raster(v.src, n.id).bytes.length;
        if (remainingBytes < 0) throw new RasterError(n.id);
      }
      if (v.type === 'chart' && v.mode === 'comparison' && v.points.length !== 2)
        throw Error('Comparison needs two values');
      if (v.type === 'heading' && v.highlight.some((i) => i >= v.text.split(/\s+/).length))
        throw Error('Unknown word');
    }
    if (n.kind === 'browser') {
      if (
        n.navigation.some((v, i) => v.active >= n.tabs.length || (i > 0 && v.t < n.navigation[i - 1]!.t)) ||
        n.active >= n.tabs.length ||
        n.h <= chromeHeight
      )
        throw Error('Invalid browser');
      let last = 0;
      let start = 0;
      for (const e of n.scroll) {
        if (e.t < start || before(e.t, last)) throw Error('Overlapping scroll');
        start = e.t;
        last = e.t + e.dur;
      }
      for (const c of n.children) add(c, n);
    }
    if (n.kind === 'terminal' && n.lines.some((line, i) => i > 0 && line.t < n.lines[i - 1]!.t))
      throw Error('Unordered terminal');
  }
  let last = 0;
  let previous: NonNullable<Layer['cursor']>['events'][number] | undefined;
  for (const e of l.cursor?.events ?? []) {
    const target = ids.get(e.target);
    if (
      !target ||
      before(e.t, last) ||
      e.t + e.dur >= Math.min(l.duration, l.cursor?.end ?? Infinity) ||
      before(e.t + e.dur, target.t) ||
      e.t + e.dur >= (target.end ?? Infinity)
    )
      throw Error('Invalid cursor target or timing: ' + e.target);
    const at = e.t + e.dur;
    const parent = parents.get(e.target);
    const times = contactTimes(e, fps, phase);
    if (e.action === 'drag') {
      const source = e.from && ids.get(e.from);
      const drop = times.at(-1)!;
      if (
        !source ||
        source.kind === 'browser' ||
        source.id === target.id ||
        previous?.target !== source.id ||
        previous.u !== 0.5 ||
        previous.v !== 0.5 ||
        parents.get(source.id) !== parent ||
        !pose(source, e.t).opacity ||
        !pose(source, drop).opacity ||
        (parent && (!pose(parent, e.t).opacity || !pose(parent, drop).opacity))
      )
        throw Error('Invalid drag');
    }
    // Check both the continuous endpoint and its first sampled frame.
    for (const time of times) {
      const { p, rects, click } = layout(l, time);
      if (
        time >= Math.min(l.duration, l.cursor?.end ?? Infinity) ||
        (e.action === 'click' && (Math.abs(click - (time - at)) > epsilon || click >= 0.36))
      )
        throw Error('No visible contact frame: ' + e.target);
      if (pose(target, time).scale !== 1 || (parent && pose(parent, time).scale !== 1))
        throw Error('Cursor contact during zoom: ' + e.target);
      if (parent) {
        const r = rects.get(parent.id)!;
        if (
          !pose(parent, time).opacity ||
          p.x < r.x ||
          p.x > r.x + r.w ||
          p.y < r.y + chromeHeight ||
          p.y > r.y + r.h
        )
          throw Error('Target outside browser: ' + e.target);
      }
      if (!pose(target, time).opacity || p.x < 0 || p.x > 1080 || p.y < 0 || p.y > 1920)
        throw Error('Invisible target: ' + e.target);
    }
    previous = e;
    last = at;
  }
  validateEffects(l);
  validateMotion(l, fps, phase);
  // Layout only needs cursor participants for the sampled trajectory. Keep the
  // original object identities for effects, and all previous drag offsets.
  const participants = new Set(l.cursor?.events.flatMap((e) => [e.from, e.target]));
  const track = {
    ...l,
    items: l.items.map((n) =>
      n.kind === 'browser' ? { ...n, children: n.children.filter((c) => participants.has(c.id)) } : n,
    ),
  };
  let remainingSamples = 2_000_000;
  function sample() {
    if (--remainingSamples < 0) throw Error('Visibility sample budget exceeded');
  }
  for (const e of l.cursor?.events ?? []) {
    if (e.action !== 'drag') continue;
    const source = ids.get(e.from!)!;
    const parent = parents.get(source.id);
    const owner = parent ?? source;
    const invalid = hasFrame(e.t, e.t + e.dur, fps, phase, (t) => {
      sample();
      const { p, rects } = layout(track, t);
      const fx = accents(l, owner, t);
      const safe = l.motion && l.safe;
      if (
        !pose(source, t).opacity ||
        !pose(owner, t).opacity ||
        !fx.opacity ||
        p.x < (safe?.x ?? 0) ||
        p.x >= 1080 - (safe?.x ?? 0) ||
        p.y < (safe?.top ?? 0) ||
        p.y >= 1920 - (safe?.bottom ?? 0)
      )
        return true;
      const r = rects.get(owner.id)!;
      // Invert the panel transform to test the actual hotspot in local space.
      const scale = pose(owner, t).scale * fx.scale;
      const x = r.x + r.w / 2 + (p.x - r.x - r.w / 2 - fx.dx) / scale;
      const y = r.y + r.h / 2 + (p.y - r.y - r.h / 2 - fx.dy) / scale;
      const bounds = { left: r.x, right: r.x + r.w, top: r.y, bottom: r.y + r.h };
      if (fx.reveal) crop(bounds, fx.reveal.edge, fx.reveal.amount);
      if (parent) bounds.top = Math.max(bounds.top, r.y + chromeHeight);
      const s = rects.get(source.id)!;
      return (
        x < bounds.left ||
        x >= bounds.right ||
        y < bounds.top ||
        y >= bounds.bottom ||
        (parent !== undefined &&
          (Math.abs(x - p.x) >= (s.w * pose(source, t).scale) / 2 ||
            Math.abs(y - p.y) >= (s.h * pose(source, t).scale) / 2))
      );
    });
    if (invalid) throw Error('Invisible drag source: ' + source.id);
  }
  const starts = entranceTimes(l);
  // Skip whole invisible scene ranges, especially for large nested windows.
  const ranges = new Map<string, [number, number]>();
  const scenes = l.motion?.scenes ?? [];
  for (const [index, scene] of scenes.entries()) {
    const cut = scene.transition;
    const next = scenes[index + 1]?.transition;
    const start = cut ? transitionBoundary(cut, true) : 0;
    const end = next ? transitionBoundary(next, false) : l.duration;
    for (const id of scene.items) ranges.set(id, [start, end]);
  }
  for (const n of ids.values()) {
    const parent = parents.get(n.id);
    const owner = parent ?? n;
    const range = ranges.get(owner.id);
    const start = Math.max(n.t, owner.t, starts.get(owner.id) ?? 0, range?.[0] ?? 0);
    const end = Math.min(n.end ?? l.duration, owner.end ?? l.duration, range?.[1] ?? l.duration);
    const visible = hasFrame(start, end, fps, phase, (t) => {
      sample();
      const local = pose(n, t),
        panel = parent ? pose(owner, t) : local;
      if (!local.opacity || !panel.opacity) return false;
      const fx = accents(l, owner, t);
      if (!fx.opacity) return false;
      // Standalone scrolling content may intentionally be outside the viewport
      // (BROWSER_CLIP). Inside a cut it must survive both clipping stages.
      if (parent && !range) return true;
      const offsets = participants.has(n.id) ? layout(track, t).offsets.get(n.id) : undefined;
      const scale = panel.scale * fx.scale;
      const left = owner.x + fx.dx + (parent ? 0 : (offsets?.x ?? 0)) + (owner.w * (1 - scale)) / 2;
      const top = owner.y + panel.dy + fx.dy + (parent ? 0 : (offsets?.y ?? 0)) + (owner.h * (1 - scale)) / 2;
      const bounds = { left, top, right: left + owner.w * scale, bottom: top + owner.h * scale };
      if (fx.reveal) crop(bounds, fx.reveal.edge, fx.reveal.amount);
      if (parent?.kind === 'browser') {
        const x = left + scale * (n.x + (offsets?.x ?? 0) + (n.w * (1 - local.scale)) / 2);
        const y =
          top +
          scale *
            (chromeHeight -
              scrollAt(parent, t) +
              n.y +
              local.dy +
              (offsets?.y ?? 0) +
              (n.h * (1 - local.scale)) / 2);
        bounds.left = Math.max(bounds.left, x);
        bounds.top = Math.max(bounds.top, top + scale * chromeHeight, y);
        bounds.right = Math.min(bounds.right, x + n.w * scale * local.scale);
        bounds.bottom = Math.min(bounds.bottom, y + n.h * scale * local.scale);
      }
      return intersectsScene(l, owner.id, t, bounds);
    });
    if (!visible) throw Error('No visible frame: ' + n.id);
  }
  return l;
}
export function typed(text: string, t: number, e?: z.infer<typeof progress>) {
  const chars = Array.from(text);
  return e ? chars.slice(0, Math.floor(chars.length * fraction(t, e))).join('') : text;
}
export function leafText(n: Leaf, t: number) {
  const e = n.typing;
  const caret = e && t >= e.t && t < e.t + e.dur + 0.25 && (!n.progress || fraction(t, n.progress) < 1);
  return typed(n.text, t, e) + (caret ? '│' : '');
}
export function terminalText(row: z.infer<typeof terminal>['lines'][number], t: number) {
  return (
    typed(row.text, t, row.typing ? { t: row.t, dur: row.typing, ease: 'linear' } : undefined) +
    (t < row.t + row.typing ? '▌' : '')
  );
}
export function pose(n: Item, t: number) {
  const a = n.enter ? fraction(t, { t: n.t, dur: n.enter, ease: n.easing ?? 'out' }) : 1;
  const b =
    n.end !== undefined && n.exit
      ? fraction(t, { t: n.end - n.exit, dur: n.exit, ease: n.easing ?? 'smooth' })
      : 0;
  return {
    opacity: t < n.t || t >= (n.end ?? Infinity) ? 0 : a * (1 - b),
    dy: (n.entrance === 'slide' ? 72 * (1 - a) : 0) - (n.departure === 'slide' ? 90 * b : 0),
    scale: 1 - (n.entrance === 'zoom' ? 0.16 * (1 - a) : 0) - (n.departure === 'zoom' ? 0.16 * b : 0),
  };
}
export function scrollAt(n: z.infer<typeof browser>, t: number) {
  // At an exact start the preceding event still determines the position.
  let lo = 0,
    hi = n.scroll.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (n.scroll[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return 0;
  const event = n.scroll[lo - 1]!;
  const from = n.scroll[lo - 2]?.to ?? 0;
  return from + (event.to - from) * fraction(t, event);
}
// One geometry pass drives both DOM placement and cursor hit points.
export function layout(l: Layer, t: number) {
  const scrolls = new Map<string, number>();
  const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
  const offsets = new Map<string, { x: number; y: number }>();
  for (const n of l.items) {
    const y = n.y + pose(n, t).dy;
    rects.set(n.id, { x: n.x, y, w: n.w, h: n.h });
    if (n.kind === 'browser') {
      const scroll = scrollAt(n, t);
      scrolls.set(n.id, scroll);
      for (const c of n.children)
        rects.set(c.id, {
          x: n.x + c.x,
          y: y + chromeHeight - scroll + c.y + pose(c, t).dy,
          w: c.w,
          h: c.h,
        });
    }
  }
  function point(id: string, u = 0.5, v = 0.5) {
    const r = rects.get(id)!;
    return { x: r.x + r.w * u, y: r.y + r.h * v };
  }
  let p = { x: l.cursor?.x ?? 0, y: l.cursor?.y ?? 0 },
    hover = '',
    click = -1,
    drag = '';
  for (const e of l.cursor?.events ?? []) {
    // Keep the contact on a shared boundary before the next movement.
    if (before(t, e.t) || (Math.abs(t - e.t) <= epsilon && click === 0)) break;
    const k = fraction(t, e),
      dest = point(e.target, e.u, e.v);
    hover = '';
    click = -1;
    drag = '';
    if (e.action === 'drag') {
      const start = point(e.from!);
      const delta = { x: (dest.x - start.x) * k, y: (dest.y - start.y) * k };
      const prior = offsets.get(e.from!);
      offsets.set(e.from!, { x: delta.x + (prior?.x ?? 0), y: delta.y + (prior?.y ?? 0) });
      const r = rects.get(e.from!)!;
      r.x += delta.x;
      r.y += delta.y;
      p = point(e.from!);
      if (k < 1) drag = e.from!;
    } else p = { x: p.x + (dest.x - p.x) * k, y: p.y + (dest.y - p.y) * k };
    if (k === 1) {
      hover = e.target;
      if (e.action === 'click') click = before(e.t + e.dur, t) ? t - (e.t + e.dur) : 0;
    }
  }
  return { p, hover, click, drag, offsets, rects, scrolls };
}
