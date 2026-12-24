import { placementGrid, type FrameGrid, type Placement } from './grid.js';
import { firstFrame } from './timing.js';
import { spawnSync } from 'node:child_process';
import { parseLayer, type Layer } from './model.js';
import { raster, RasterError } from './raster.js';

// FFmpeg counts padded strides. Bound its allocation separately from visible pixels.
function decodeImages(layer: Layer) {
  let remaining = 16_000_000;
  for (const n of layer.items) {
    if (n.kind !== 'graphic' || n.visual.type !== 'image') continue;
    const { bytes, codec } = raster(n.visual.src, n.id);
    if (remaining <= 0) throw new RasterError(n.id);
    const result = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-xerror',
        '-protocol_whitelist',
        'pipe',
        '-f',
        'image2pipe',
        '-c:v',
        codec,
        '-max_pixels',
        String(8 * 1024 * 1024),
        '-i',
        'pipe:0',
        '-frames:v',
        '1',
        '-f',
        'framecrc',
        'pipe:1',
      ],
      { input: Buffer.from(bytes, 'latin1'), timeout: 10000, maxBuffer: 65536, encoding: 'utf8' },
    );
    const size = result.stdout?.match(/^#dimensions 0: (\d+)x(\d+)/m);
    if (result.status !== 0 || result.stderr || !size || !/^0,/m.test(result.stdout))
      throw new RasterError(n.id);
    const pixels = Number(size[1]) * Number(size[2]);
    if (!pixels || pixels > Math.min(8_000_000, remaining)) throw new RasterError(n.id);
    remaining -= pixels;
  }
}

export function preflight(raw: unknown, fps = 30, phase = 0) {
  const layer = parseLayer(raw, fps, phase);
  decodeImages(layer);
  return layer;
}

// R2-only adapter. Keep parseLayer and preflight callable by standalone clients.
export function prepareSequence(raw: unknown, placement: Placement) {
  const grid = placementGrid(placement);
  const layer = preflightOnGrid(raw, grid);
  if (layer.duration !== placement.dur) throw Error('Layer duration differs from placement');
  return { grid, layer };
}
export function preflightOnGrid(raw: unknown, grid: FrameGrid) {
  const layer = preflight(raw, grid.fps, grid.phase);
  if (firstFrame(layer.duration - grid.phase, grid.fps) !== grid.durationInFrames)
    throw Error('Layer does not match Sequence window');
  return layer;
}
