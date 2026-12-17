import { z } from 'zod';

export const themes = {
  editorial: {
    paper: '#f6f1e8',
    ink: '#242522',
    accent: '#ad4227',
    muted: '#6e625a',
    panel: '#eae2d6',
    font: 'Liberation Serif',
    radius: 10,
  },
  technology: {
    paper: '#091424',
    ink: '#f2f7ff',
    accent: '#59e5cf',
    muted: '#a2b4d2',
    panel: '#142842',
    font: 'Noto Sans',
    radius: 28,
  },
  education: {
    paper: '#fff3d8',
    ink: '#25234d',
    accent: '#643acc',
    muted: '#5b5678',
    panel: '#ffffff',
    font: 'DejaVu Sans',
    radius: 52,
  },
} as const;
export const hex = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const label = z.string().trim().min(1).max(180);
const number = z.number().min(-1e9).max(1e9);
const icon = z.enum(['cup', 'ticket', 'check', 'sun', 'moon', 'clock', 'spark']);
const point = z.strictObject({ label, value: number.nonnegative(), color: hex.optional() });
const caption = z.strictObject({ title: label, detail: label.optional(), icon: icon.optional() });
const unit = z.string().max(16).default('');
const align = z.enum(['left', 'center', 'right']).default('left');
export const visual = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('heading'),
    text: label,
    highlight: z.array(z.int().min(0)).max(80).default([]),
    align,
  }),
  z.strictObject({
    type: z.literal('counter'),
    from: number.default(0),
    to: number,
    decimals: z.int().min(0).max(3).default(0),
    unit,
    align,
  }),
  z.strictObject({
    type: z.literal('chart'),
    mode: z.enum(['bar', 'line', 'comparison']),
    points: z.array(point).min(2).max(8),
    unit,
  }),
  z.strictObject({
    type: z.literal('sequence'),
    mode: z.enum(['timeline', 'process', 'checklist']),
    steps: z.array(caption).min(1).max(8),
  }),
  z.strictObject({
    type: z.literal('compare'),
    before: caption,
    after: caption,
    labels: z.tuple([label, label]).default(['До', 'После']),
  }),
  z.strictObject({
    type: z.literal('icon'),
    name: icon,
    phase: z.number().min(0).max(1).default(0.5),
    fromPhase: z.number().min(0).max(1).optional(),
  }),
  z.strictObject({
    type: z.literal('connection'),
    direction: z.enum(['right', 'down', 'left', 'up']).default('right'),
    arrow: z.boolean().default(true),
    dashed: z.boolean().default(false),
  }),
  z.strictObject({ type: z.literal('info'), ...caption.shape }),
  z.strictObject({
    type: z.literal('image'),
    src: z
      .string()
      .max(1000000)
      .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
    alt: label.regex(/\S/),
    fit: z.enum(['cover', 'contain']).default('cover'),
    zoom: z.number().min(1).max(2).default(1),
  }),
]);
export const themeName = z.enum(['editorial', 'technology', 'education']);
export const safe = z.strictObject({
  x: z.number().min(0).max(539),
  top: z.number().min(0).max(950),
  bottom: z.number().min(0).max(950),
});
export const effect = z.enum(['fade', 'slide', 'zoom']);
