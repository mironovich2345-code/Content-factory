import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { storageReport } from '../src/ops/storage.js';
import { tmpDir } from './helpers.js';

const put = (dir: string, rel: string, mb: number) => {
  const f = path.join(dir, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, Buffer.alloc(Math.round(mb * 1048576), 1));
  return f;
};

describe('CF-06.8: аудит диска (только чтение)', () => {
  it('категории не считаются дважды, средний ролик и запас до остановки считаются по факту', () => {
    const d = tmpDir();
    const v1 = put(d, 'bot/videos/a.mp4', 4);
    put(d, 'bot/videos/b.mp4', 6);
    put(d, 'cache/voiced/x.wav', 2);
    put(d, 'cache/other.json', 1);
    put(d, 'bot/state.json', 1);
    const r = storageReport({ dataDir: d, usage: { totalMb: 1024, freeMb: 400, usedPercent: 61 }, minFreeMb: 250 });
    const get = (id: string) => r.categories.find((c) => c.id === id)!;
    expect(get('videos')).toMatchObject({ files: 2, reclaim: 'keep' });
    expect(get('voiced').bytes).toBe(2 * 1048576);
    expect(get('cache').bytes).toBe(1048576); // без вложенной озвучки
    expect(get('bot').bytes).toBe(1048576); // без videos
    expect(r.avgVideoMb).toBe(5);
    expect(r.videosUntilStop).toBe(Math.floor((400 - 250) / 5));
    expect(r.daysUntilStopAt4).toBe(7);
    expect(r.daysUntilStopAt10).toBe(3);
    expect(r.verdict).toBe('warn');
    expect(existsSync(v1)).toBe(true); // отчёт ничего не удаляет
  });

  it('ниже порога — stop; без измерений используется оценка, пустой диск не падает', () => {
    const d = tmpDir();
    const stop = storageReport({ dataDir: d, usage: { totalMb: 1024, freeMb: 100, usedPercent: 90 }, minFreeMb: 250, assumeVideoMb: 8 });
    expect(stop.verdict).toBe('stop');
    expect(stop.videosUntilStop).toBe(0);
    const est = storageReport({ dataDir: d, usage: { totalMb: 1024, freeMb: 850, usedPercent: 17 }, minFreeMb: 250, assumeVideoMb: 8 });
    expect(est.avgVideoMb).toBeUndefined();
    expect(est.videosUntilStop).toBe(75);
    expect(est.verdict).toBe('ok');
    expect(storageReport({ dataDir: d, minFreeMb: 250 }).verdict).toBe('warn');
    expect(est.policy.join(' ')).toMatch(/по отдельному согласованию/);
  });
});
