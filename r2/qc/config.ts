import { z } from 'zod';

const seconds = z.number().nonnegative();
const limits = z.tuple([seconds, seconds]).refine(([warn, fail]) => warn <= fail, 'Expected warning <= failure');
export const Config = z.strictObject({
  decorations: z.array(z.string()).default([]),
  sceneThreshold: z.number().min(0).max(1).default(0.35),
  width: z.int().positive().default(1080),
  height: z.int().positive().default(1920),
  fps: z.number().positive().default(30),
  codec: z.string().default('h264'),
  duration: seconds.positive().optional(),
  requireAudio: z.boolean().default(false),
  fpsTolerance: seconds.default(0.01),
  frameTolerance: z.int().nonnegative().default(1),
  blackLevel: z.number().min(0).max(255).default(12),
  uniformStd: seconds.default(1.5),
  stillDelta: seconds.default(0.28),
  black: limits.default([0.16, 0.6]),
  blank: limits.default([0.5, 1.5]),
  freeze: limits.default([2.5, 5]),
  silence: limits.default([1.5, 4]),
  silentDb: z.number().negative().default(-50),
  clipLevel: z.number().positive().max(1).default(0.999),
  clipRatio: z.number().positive().max(1).default(0.005),
  clipping: limits.default([0.05, 0.25]),
  dcOffset: seconds.default(0.12),
  audioDrift: seconds.default(0.25),
  minFont: seconds.default(28),
  overlap: z.number().min(0).max(1).default(0.15),
  allow: z
    .array(
      z
        .strictObject({
          type: z.enum(['black', 'blank', 'freeze', 'silence']),
          start: seconds,
          end: seconds,
          reason: z.string().min(1),
        })
        .refine((v) => v.start < v.end),
    )
    .default([]),
});
export type Settings = z.infer<typeof Config>;
export type Finding = {
  code: string;
  severity: 'FAIL' | 'WARNING';
  start: number;
  end: number;
  id?: string;
  description: string;
  fix: string;
};
export function issue(
  code: string,
  description: string,
  fix: string,
  start = 0,
  end = start,
  severity: Finding['severity'] = 'FAIL',
  id?: string,
): Finding {
  return { code, severity, start, end, id, description, fix };
}
export const status = (issues: Finding[]) =>
  issues.some((i) => i.severity === 'FAIL') ? 'FAIL' : issues.length ? 'WARNING' : 'PASS';
export const chromium = [
  'Точные размеры шрифта и глифов после загрузки шрифтов',
  'Переносы, обрезка и многоточия в DOM, SVG getBBox',
  'Маски, фильтры, реальная видимость, контраст и наложения при анимации',
];
