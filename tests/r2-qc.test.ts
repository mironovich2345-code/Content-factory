import { execFileSync } from 'node:child_process';
import { it, expect, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Config, status } from '../r2/qc/config.js';
import { inspectMedia, spans } from '../r2/qc/media.js';
import { inspectScene } from '../r2/qc/scene.js';
import { check } from '../r2/qc/report.js';
import { fixtureConfig } from '../r2/qc/fixtures.js';

const dir = mkdtempSync(join(tmpdir(), 'r2-qc-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fixture = (name: string) => 'r2/qc/examples/fixtures/' + name + '.mp4';
const cfg = Config.parse(fixtureConfig);
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const item = { id: 'a', kind: 'button', text: 'Тест', x: 100, y: 200, w: 800, h: 130 };
const pre = (items: unknown[], extra = {}) => inspectScene({ duration: 3, items, ...extra }, cfg).issues;
it('keeps the checked-in thresholds in sync', () =>
  expect(Config.parse(json('r2/qc/default.json'))).toEqual(Config.parse({})));
it.each(['signal', 'cafe', 'latency', 'luna', 'podcast', 'energy', 'workshop'])(
  'accepts MG regression %s',
  (name) => {
    const c = Config.parse(name === 'signal' ? json('r2/qc/signal.json') : {});
    const s = inspectScene(json('r2/examples/' + name + '.json'), c);
    expect(s.issues).toEqual([]);
    const r = inspectMedia('r2/artifacts/' + name + '.mp4', { ...c, duration: s.duration });
    expect(r.issues).toEqual([]);
    expect(r.metrics.frames).toEqual(s.duration! * 30);
  },
  30000,
);
it.each([
  ['resolution', 'RESOLUTION'],
  ['empty', 'VIDEO_EMPTY'],
  ['freeze', 'FREEZE'],
  ['black', 'BLACK'],
  ['blank', 'BLANK'],
  ['short', 'DURATION'],
  ['missing', 'AUDIO_MISSING'],
  ['silent', 'SILENCE'],
  ['clipped', 'CLIPPING'],
  ['truncated', 'DECODE'],
])('detects %s in real MP4', (name, code) => {
  const issues = inspectMedia(fixture(name), { ...cfg, requireAudio: name === 'missing' }).issues;
  expect(status(issues)).toBe('FAIL');
  expect(issues.some((i) => i.code === code && i.severity === 'FAIL')).toBe(true);
  for (const i of issues) {
    expect(i.end).toBeGreaterThanOrEqual(i.start);
    expect(i.fix.length).toBeGreaterThan(0);
    expect(i.description).toBeTruthy();
  }
});
it('checks decoded frame count, FPS, codec and premature end independently', () => {
  const r = inspectMedia(fixture('short'), { ...cfg, fps: 24, codec: 'hevc' });
  expect(r.issues.map((i) => i.code)).toEqual(
    expect.arrayContaining(['FPS', 'CODEC', 'FRAME_COUNT', 'TRUNCATED']),
  );
});
it('does not require audio by default', () => expect(inspectMedia(fixture('missing'), cfg).issues).toEqual([]));
it.each([
  ['black', 'black'],
  ['freeze', 'freeze'],
  ['silent', 'silence'],
])('accepts declared %s', (file, type) => {
  const c = Config.parse({ ...fixtureConfig, allow: [{ type, start: 0, end: 2.1, reason: 'По сценарию' }] });
  expect(inspectMedia(fixture(file), c).issues).toEqual([]);
});
it('subtracts only allowed seconds from the matching type', () => {
  const c = Config.parse({ allow: [{ type: 'black', start: 0.2, end: 1, reason: 'Вступление' }] });
  expect(spans(c, 'black', 0, 2).map((i) => [i.start, i.end, i.severity])).toEqual([
    [0, 0.2, 'WARNING'],
    [1, 2, 'FAIL'],
  ]);
  expect(spans(c, 'freeze', 0, 6)).toHaveLength(1);
});
it('checks invalid thresholds and ranges', () => {
  expect(() => Config.parse({ freeze: [2, 1] })).toThrow();
  expect(() => Config.parse({ allow: [{ type: 'black', start: 1, end: 0, reason: 'bad' }] })).toThrow();
});
it.each([
  ['good', 'PASS'],
  ['black', 'FAIL'],
  ['warning', 'WARNING'],
])('creates both reports and a real PNG for %s', (name, want) => {
  const out = join(dir, name);
  const r = check({ video: fixture(name), out, config: fixtureConfig });
  expect(r.status).toBe(want);
  expect(json(join(out, 'report.json')).status).toBe(want);
  expect(readFileSync(join(out, 'report.md'), 'utf8')).toContain(want);
  expect(readFileSync(join(out, 'contact-1.png')).subarray(1, 4).toString()).toBe('PNG');
  const frames = r.sheets.flatMap((s) => s.frames.map((f) => f.frame));
  expect(frames.at(0)).toBe(0);
  expect(frames.at(-1)).toBe(59);
  if (name === 'black') expect(frames).toEqual(expect.arrayContaining([15, 30, 45]));
});
it('reports missing files and malformed JSON', () => {
  const scene = join(dir, 'bad.json');
  writeFileSync(scene, '{');
  expect(check({ scene, video: join(dir, 'no.mp4'), out: dir }).issues.map((i) => i.code)).toEqual([
    'SCENE_READ',
    'PROBE',
  ]);
});
it('flags unknown components, duplicate IDs, bad time and out-of-safe boxes', () => {
  expect(pre([{ ...item, kind: 'unknown' }])[0]?.code).toBe('SCHEMA');
  expect(pre([item, item]).map((i) => i.code)).toContain('DUPLICATE_ID');
  expect(pre([{ ...item, end: 5 }]).map((i) => i.code)).toContain('TIMING');
  expect(pre([item], { safe: { x: 160, top: 0, bottom: 0 } })[0]).toMatchObject({ code: 'SAFE_ZONE', id: 'a' });
});
it('finds broken motion references and cursor targets', () => {
  expect(
    pre([item], { motion: { events: [{ type: 'pop', targets: ['missing'], t: 1, dur: 1 }] } })[0],
  ).toMatchObject({ code: 'REFERENCE', id: 'missing' });
  expect(pre([item], { cursor: { x: 0, y: 0, events: [{ target: 'bad', t: 0, dur: 1 }] } })[0]?.code).toBe(
    'REFERENCE',
  );
});
it('checks image bytes and accepts a real embedded PNG', () => {
  const overlay = json('r2/examples/overlay.json');
  expect(pre([overlay.items[1]])).toEqual([]);
  expect(
    pre([
      {
        id: 'broken',
        x: 0,
        y: 0,
        w: 30,
        h: 30,
        kind: 'graphic',
        visual: { type: 'image', src: 'data:image/png;base64,AAAA', alt: 'Фото' },
      },
    ])[0]?.code,
  ).toBe('ASSET');
});
it('keeps typography and overlap estimates advisory', () => {
  const issues = pre([
    { ...item, text: 'Сложная строка '.repeat(10), w: 120, size: 20 },
    { ...item, id: 'b' },
  ]);
  expect(status(issues)).toBe('WARNING');
  expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(['TEXT_OVERFLOW', 'SMALL_FONT', 'OVERLAP']));
  expect(
    pre([
      { ...item, end: 1 },
      { ...item, id: 'b', t: 1 },
    ]),
  ).toEqual([]);
});
it('marks cursor movement and both transition boundaries', () => {
  const marks = inspectScene(json('r2/examples/workshop.json'), cfg).marks;
  expect(marks.map((m) => m.label)).toEqual(
    expect.arrayContaining(['click pay', 'Начало движения → pay', 'fade начало', 'fade конец']),
  );
});

it('checks the container from the actual media rather than its extension', () => {
  const video = join(dir, 'wrong-container.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-i', fixture('missing'), '-c', 'copy', '-f', 'matroska', video]);
  expect(inspectMedia(video, cfg).issues.map((i) => i.code)).toContain('CONTAINER');
});
it('reports nested schema failures against the containing visual', () => {
  const issues = pre([
    {
      id: 'remote',
      x: 0,
      y: 0,
      w: 80,
      h: 80,
      kind: 'graphic',
      visual: { type: 'image', alt: 'test', src: 'https://example.org/image.png' },
    },
  ]);
  expect(issues[0]).toMatchObject({ id: 'remote', code: 'SCHEMA' });
});
it('identifies a late start or early end of audio as a risk', () => {
  const video = join(dir, 'audio-gap.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    fixture('missing'),
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=600:duration=1',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    video,
  ]);
  const issues = inspectMedia(video, cfg).issues;
  expect(issues).toContainEqual(expect.objectContaining({ code: 'AUDIO_SYNC', severity: 'WARNING' }));
});
