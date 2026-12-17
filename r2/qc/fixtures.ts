import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './media.js';

export const fixtureConfig = { width: 180, height: 320, duration: 2, freeze: [0.45, 1], silence: [0.4, 1] };
export function generate(dir: string) {
  mkdirSync(dir, { recursive: true });
  const pattern = 'testsrc2=size=180x320:rate=30';
  const video = (name: string, src = pattern, duration = 2, audio?: string) => {
    run('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      src,
      ...(audio ? ['-f', 'lavfi', '-i', audio, '-c:a', name === 'clipped' ? 'alac' : 'aac'] : []),
      '-t',
      String(duration),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      join(dir, name + '.mp4'),
    ]);
  };
  video('good', pattern, 2, 'sine=frequency=600:sample_rate=48000');
  video('resolution', 'testsrc2=size=320x180:rate=30');
  run('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-t',
    '2',
    '-c:a',
    'aac',
    join(dir, 'empty.mp4'),
  ]);
  video('freeze', pattern + ',trim=end_frame=1,tpad=stop_mode=clone:stop_duration=2');
  video('black', pattern + ",drawbox=color=black:t=fill:enable='between(t,0.5,1.49)'");
  video('warning', pattern + ",drawbox=color=black:t=fill:enable='between(t,0.5,0.79)'");
  video('blank', 'color=white:s=180x320:r=30');
  video('missing');
  video('short', pattern, 1);
  video('silent', pattern, 2, 'anullsrc=r=48000:cl=stereo');
  video('clipped', pattern, 2, 'sine=frequency=440:sample_rate=48000,volume=16,aformat=sample_fmts=s16');
  const file = readFileSync(join(dir, 'good.mp4'));
  writeFileSync(join(dir, 'truncated.mp4'), file.subarray(0, Math.floor(file.length * 0.7)));
}
