import { z } from 'zod';
import { hex } from './graphics.js';
import type { Layer } from './model.js';

const unit = z.number().min(0).max(1);
const offset = z.number().min(-400).max(400);
const clock = { period: z.number().min(0.25).max(3600).default(8), phase: unit.default(0) };
const opacity = unit.default(1);
const plane = { ...clock, opacity, parallax: z.strictObject({ x: offset, y: offset }).optional() };
const center = {
  x: z.number().min(-1080).max(2160),
  y: z.number().min(-1920).max(3840),
  radius: z.number().min(1).max(1600),
  color: hex,
};
const seed = z.int().min(1).max(2147483647).default(1);
const target = z.string().min(1).max(64);
export const EffectsSchema = z
  .array(
    z.discriminatedUnion('type', [
      z.strictObject({
        ...plane,
        type: z.literal('gradient'),
        colors: z.array(hex).min(2).max(6),
        angle: z.number().min(-360).max(360).default(0),
      }),
      z.strictObject({
        ...plane,
        ...center,
        type: z.literal('glow'),
        core: unit.default(0),
        pulse: unit.default(0.2),
      }),
      z.strictObject({
        ...plane,
        ...center,
        type: z.literal('flare'),
        angle: z.number().min(-360).max(360).default(0),
      }),
      z.strictObject({
        ...plane,
        type: z.literal('particles'),
        color: hex,
        seed,
        count: z.int().min(1).max(128).default(60),
        size: z.number().min(1).max(24).default(4),
      }),
      z.strictObject({
        ...plane,
        type: z.literal('grid'),
        color: hex,
        spacing: z.number().min(12).max(540).default(80),
        dots: z.boolean().default(false),
      }),
      z.strictObject({
        ...plane,
        type: z.literal('ridge'),
        color: hex,
        seed,
        y: z.number().min(0).max(1920),
        height: z.number().min(1).max(900),
      }),
      z.strictObject({
        ...plane,
        ...center,
        type: z.literal('radial'),
        count: z.int().min(8).max(180).default(90),
      }),
      z.strictObject({
        type: z.literal('glass'),
        target,
        color: hex,
        opacity: unit.default(0.15),
        blur: z.number().min(0).max(48).default(12),
      }),
      z.strictObject({
        ...clock,
        type: z.literal('outline'),
        target,
        color: hex,
        opacity,
        width: z.number().min(1).max(12).default(3),
        span: unit.positive().default(0.3),
      }),
    ]),
  )
  .max(16);
export type Effect = z.infer<typeof EffectsSchema>[number];
export function validateEffects(l: Layer) {
  const seen = new Set<string>();
  for (const e of l.effects ?? []) {
    if (!('target' in e)) continue;
    const item = l.items.find((n) => n.id === e.target);
    const key = e.type + ':' + e.target;
    if (!item || seen.has(key)) throw Error('Invalid effect target ' + key);
    if (e.type === 'outline' && Math.min(item.w, item.h) <= 2 * e.width)
      throw Error('Outline too wide ' + key);
    if (e.type === 'glass' && (item.fill || item.kind === 'terminal' || item.kind === 'browser'))
      throw Error('Glass needs a clear surface ' + key);
    seen.add(key);
  }
}
export function cycle(e: { period: number; phase: number }, time: number) {
  return (time / e.period + e.phase) % 1;
}
// Reset per plane on every seek.
export function sequence(seed: number) {
  let state = seed;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
}
