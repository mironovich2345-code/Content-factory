import { z } from 'zod';
import type { Layer } from '../r2/mg/model.js';
import type { FrameGrid } from '../r2/mg/grid.js';
const unit = z.number().positive().max(4096);
export const Overlay = z.strictObject({
  id: z.string().regex(/^[A-Za-z][\w-]{0,63}$/),
  provider: z.literal('r2'),
  t: z.number().nonnegative(),
  dur: z.number().positive(),
  layer: z.record(z.string(), z.unknown()),
  anchor: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('screen') }),
    z.strictObject({
      mode: z.literal('prop'),
      prop: z.string(),
      state: z.string(),
      rect: z.tuple([z.number().min(-4096).max(4096), z.number().min(-4096).max(4096), unit, unit]),
    }),
  ]),
});
export type Prepared = {
  id: string;
  grid: FrameGrid;
  layer: Layer;
  anchor: z.infer<typeof Overlay>['anchor'];
};
