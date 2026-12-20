import { afterAll, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Config } from '../r2/qc/config.js';
import { inspectMedia, run } from '../r2/qc/media.js';
import { check } from '../r2/qc/report.js';

const dir = mkdtempSync(join(tmpdir(), 'qc02-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string) => 'r2/stress/scenes/' + name + '.json';
const load = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));
const qc = (raw: unknown) => {
  const scene = join(dir, 'scene.json');
  writeFileSync(scene, JSON.stringify(raw));
  const result = check({ scene, out: dir });
  expect(result.textMeasured).toBe(true);
  return result;
};
it.each(['03-sun', '04-library', '06-shadow', '16-rain'])(
  'recognizes slow local movement in %s',
  (name) => {
    const result = inspectMedia('r2/stress/results/' + name + '/clip.mp4', Config.parse({}));
    expect(result.metrics.frames).toBe(450);
    expect(result.issues).toEqual([]);
  },
  30000,
);
it('preserves a real freeze after a moving segment', () => {
  const clip = join(dir, 'stuck.mp4');
  const moving = join(dir, 'moving.mp4');
  run('ffmpeg', [
    '-ss',
    '4',
    '-i',
    'r2/stress/results/03-sun/clip.mp4',
    '-vf',
    'scale=180:320',
    '-frames:v',
    '60',
    '-an',
    moving,
  ]);
  run('ffmpeg', ['-i', moving, '-vf', 'tpad=stop_mode=clone:stop_duration=6', '-an', clip]);
  const result = inspectMedia(clip, Config.parse({ width: 180, height: 320, duration: 8 }));
  expect(result.metrics.frames).toBe(240);
  expect(result.issues).toContainEqual(expect.objectContaining({ code: 'FREEZE', severity: 'FAIL' }));
}, 30000);
it('accepts a heading wrapped by Chromium', () => {
  expect(qc(load('08-syntax')).status).toBe('PASS');
}, 70000);
it('keeps overflow on a heading forced into unreadably small lines', () => {
  const scene = load('08-syntax');
  const rule = scene.items.find((i: { id: string }) => i.id === 'rule');
  rule.h = 110;
  const result = qc(scene);
  expect(result.issues).toContainEqual(expect.objectContaining({ code: 'TEXT_OVERFLOW', id: 'rule' }));
}, 70000);
it('ignores intersecting frames of separated labels and counters', () => {
  expect(qc(load('18-recycle')).status).toBe('PASS');
}, 70000);
it('keeps actual collisions and filled panels even when other pairs fit', () => {
  const scene = load('18-recycle');
  const item = (id: string) => scene.items.find((i: { id: string }) => i.id === id);
  item('v0').x = 110;
  item('row1').fill = '#112233';
  const ids = qc(scene)
    .issues.filter((i) => i.code === 'OVERLAP')
    .map((i) => i.id);
  expect(ids).toContain('v0');
  expect(ids).toContain('v1');
  expect(ids).not.toContain('v2');
}, 70000);
it('checks both axes and retains the original overlap threshold on actual text', () => {
  const a = { id: 'top', kind: 'label', x: 120, y: 200, w: 800, h: 260, text: 'Подпись', size: 48, enter: 0 };
  const b = { ...a, id: 'bottom', y: 340 };
  const c = { ...a, id: 'crossing', y: 220 };
  const overlaps = qc({ duration: 3, items: [a, b, c] }).issues.filter((i) => i.code === 'OVERLAP');
  expect(overlaps.map((i) => i.id)).toEqual(['crossing']);
}, 70000);
it('does not split a freeze on one local flash', () => {
  const clip = join(dir, 'flash.mp4');
  run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    "color=gray:size=96x160:rate=30:d=6,drawbox=x=0:y=0:w=48:h=160:color=black:t=fill,drawbox=x=12:y=12:w=4:h=4:color=white:t=fill:enable='eq(n,90)'",
    '-c:v',
    'libx264',
    '-crf',
    '0',
    clip,
  ]);
  const result = inspectMedia(clip, Config.parse({ width: 96, height: 160, duration: 6 }));
  expect(result.metrics.frames).toBe(180);
  expect(result.issues).toContainEqual(
    expect.objectContaining({ code: 'FREEZE', severity: 'FAIL', start: 0, end: 6 }),
  );
}, 30000);
