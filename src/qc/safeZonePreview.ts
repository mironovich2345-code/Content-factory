import { execFileSync } from 'node:child_process';
import type { EpisodeT } from '../video/engine/schema.js';
import { SAFE_BOX } from '../video/engine/safeZones.js';
import { measureSubtitles } from './geometryCheck.js';

/**
 * Бесплатный предпросмотр безопасных зон (CF-07.3.2): ffmpeg drawbox поверх контрольного кадра, без платных вызовов.
 * Зелёная рамка — безопасная зона, жёлтая (или красная при нарушении) — реальные границы субтитра.
 */
export function overlayFilter(episode: EpisodeT, t: number, scale: number): string {
  const px = (v: number) => Math.round(v * scale);
  const box = (b: { x: number; y: number; w: number; h: number }, color: string) => `drawbox=x=${px(b.x)}:y=${px(b.y)}:w=${px(b.w)}:h=${px(b.h)}:color=${color}:t=2`;
  const parts = [box(SAFE_BOX, 'lime@0.9')];
  for (const m of measureSubtitles(episode, [t])) parts.push(box(m.ink, m.inside ? 'yellow@0.9' : 'red@0.95'));
  return parts.join(',');
}

export function drawSafeZones(episode: EpisodeT, t: number, scale: number, input: string, output: string): void {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vf', overlayFilter(episode, t, scale), '-frames:v', '1', output]);
}
