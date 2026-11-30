import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareWithReference, makeReference } from '../src/bot/compare.js';
import { tmpDir } from './helpers.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function clip(file: string, src: string, seconds: number) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `${src}=size=216x384:rate=30:duration=${seconds}`, '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', file]);
}

describe.skipIf(!hasFfmpeg)('сверка рендера с эталоном (ffmpeg)', () => {
  it('тот же ролик совпадает, другой — расхождение по кадрам и длительности', async () => {
    const dir = tmpDir();
    const a = path.join(dir, 'a.mp4');
    const b = path.join(dir, 'b.mp4');
    clip(a, 'testsrc2', 2);
    clip(b, 'smptebars', 3);
    const refDir = path.join(dir, 'ref');
    const ref = await makeReference({ video: a, episodeId: 't', scriptHash: 'h1', platform: 'youtube', concurrency: 1, dir: refDir, times: [0.5, 1.5] });
    expect(ref).toMatchObject({ width: 216, height: 384, fps: 30, frames: 60 });
    const same = await compareWithReference(a, refDir, path.join(dir, 'w1'), 'h1');
    expect(same.checks.filter((c) => !c.ok)).toEqual([]);
    expect(same.ok).toBe(true);
    expect(same.minSsim).toBeGreaterThan(0.99);
    const other = await compareWithReference(b, refDir, path.join(dir, 'w2'), 'h1');
    expect(other.ok).toBe(false);
    expect(other.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining(['кадров', 'длительность', 'кадры (SSIM)']));
    const wrongScript = await compareWithReference(a, refDir, path.join(dir, 'w3'), 'h2');
    expect(wrongScript.checks.find((c) => c.name === 'сценарий')!.ok).toBe(false);
  }, 60_000);
});
