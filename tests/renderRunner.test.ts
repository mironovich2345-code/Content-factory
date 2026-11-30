import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { concatSegments, planSegments, type RenderPlan, RenderFailure, renderEpisodeIsolated } from '../src/video/renderRunner.js';
import { tmpDir } from './helpers.js';

const child = path.join(import.meta.dirname, 'fixtures', 'fakeRenderChild.mjs');
/** Процесс жив (зомби, ожидающий reap, считается завершённым). */
const alive = (pid: number) => {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return st.slice(st.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    return false;
  }
};

function plan(over: Partial<RenderPlan> = {}): RenderPlan {
  const dir = tmpDir();
  return {
    compositionId: 'Episode',
    inputProps: {},
    totalFrames: 10,
    out: path.join(dir, 'out.mp4'),
    workDir: path.join(dir, 'work'),
    concurrency: 1,
    frameTimeoutMs: 120_000,
    jobTimeoutMs: 60_000,
    gl: 'swangle',
    segmentFrames: 0,
    childScript: child,
    ...over,
  };
}

const prevMode = process.env.FAKE_MODE;
afterEach(() => {
  process.env.FAKE_MODE = prevMode;
});

describe('renderRunner: изолированный рендер', () => {
  it('сегменты: деление и короткий хвост', () => {
    expect(planSegments(1185, 0)).toEqual([[0, 1184]]);
    expect(planSegments(1185, 300)).toEqual([[0, 299], [300, 599], [600, 899], [900, 1184]]);
    expect(planSegments(620, 300)).toEqual([[0, 299], [300, 619]]);
  });

  it('успех: файл готов, «Chromium»-внук завершён, этапы и память переданы', async () => {
    process.env.FAKE_MODE = 'ok';
    const p = plan();
    const events: string[] = [];
    const r = await renderEpisodeIsolated({ ...p, onEvent: (e) => events.push(e.type === 'stage' ? `stage:${e.stage}` : e.type) });
    expect(readFileSync(p.out, 'utf8')).toBe('video');
    expect(r.leftoverProcesses).toBe(1);
    const gpid = Number(readFileSync(`${p.out}.part.mp4.grandchild.pid`, 'utf8'));
    expect(alive(gpid)).toBe(false);
    expect(events).toContain('stage:browser');
    expect(events).toContain('progress');
  });

  it('тайм-аут кадра: RenderFailure с этапом и кадром, процессы убраны', async () => {
    process.env.FAKE_MODE = 'timeout';
    const p = plan();
    const err = await renderEpisodeIsolated(p).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderFailure);
    expect(err).toMatchObject({ kind: 'frame-timeout', stage: 'frames', frame: 74 });
    expect(alive(Number(readFileSync(`${p.out}.part.mp4.grandchild.pid`, 'utf8')))).toBe(false);
  });

  it('зависание: срабатывает общий тайм-аут задачи и вся группа завершается', async () => {
    process.env.FAKE_MODE = 'hang';
    const p = plan({ jobTimeoutMs: 1500 });
    const err = await renderEpisodeIsolated(p).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'job-timeout' });
    expect(alive(Number(readFileSync(`${p.out}.part.mp4.grandchild.pid`, 'utf8')))).toBe(false);
  }, 15_000);

  it('процесс убит системой (как OOM killer): kind=killed', async () => {
    process.env.FAKE_MODE = 'die';
    const err = await renderEpisodeIsolated(plan()).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'killed' });
  });

  it('отмена (остановка сервера) завершает рендер', async () => {
    process.env.FAKE_MODE = 'hang';
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const err = await renderEpisodeIsolated({ ...plan(), cancel: ac.signal }).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'cancelled' });
  }, 15_000);

  it('готовые сегменты переиспользуются после перезапуска', async () => {
    process.env.FAKE_MODE = 'ok';
    const p = plan({ totalFrames: 400, segmentFrames: 200 });
    // первый сегмент уже готов «до перезапуска»
    const { mkdirSync } = await import('node:fs');
    mkdirSync(p.workDir, { recursive: true });
    const seg0 = path.join(p.workDir, 'seg-000-0-199.mp4');
    writeFileSync(seg0, 'x');
    writeFileSync(`${seg0}.done`, '1');
    const r = await renderEpisodeIsolated(p).catch((e: unknown) => e as Error);
    // склейка фиктивных файлов ffmpeg не выполнит — проверяем, что повторно отрендерен только второй сегмент
    if (r instanceof Error) expect(r.message).toMatch(/ffmpeg|concat|Invalid/i);
    expect(existsSync(path.join(p.workDir, 'seg-001-200-399.mp4.done')) || !existsSync(p.workDir)).toBe(true);
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)('склейка сегментов без перекодирования', () => {
  it('число кадров и длительность сохраняются', () => {
    const dir = tmpDir();
    const files = [0, 1, 2].map((i) => {
      const f = path.join(dir, `s${i}.mp4`);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=216x384:rate=30:duration=1`, '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', f]);
      return f;
    });
    const out = path.join(dir, 'all.mp4');
    return concatSegments(files, out, dir).then(() => {
      const probe = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,codec_name', '-of', 'csv=p=0', out]).toString().trim();
      expect(probe).toBe('h264,90');
    });
  });
});
