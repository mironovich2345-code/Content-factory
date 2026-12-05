import { execFile, fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { cgroupMemory, cgroupOomKills, processGroupRss } from '../core/sysmon.js';
import type { ChildMessage, GlMode, RenderSpec, RenderStage } from './renderJob.js';

const run = promisify(execFile);

/**
 * Управляемый рендер в дочернем процессе (CF-03.1.1).
 *
 * Почему не в процессе сервера: на Railway сервер, Telegram-бот, webpack и Chromium делили 1 vCPU и 2 ГБ.
 * Дочерний процесс:
 *  - запускается в отдельной группе процессов с пониженным приоритетом (nice) — HTTP и бот остаются отзывчивыми;
 *  - после завершения/ошибки/тайм-аута вся группа (Node, Chromium, кодировщик) принудительно завершается,
 *    память гарантированно освобождается, «зависшие» Chromium не накапливаются между попытками;
 *  - временные файлы — в отдельном TMPDIR, удаляются после задачи;
 *  - рендер по сегментам (frameRange) с последующей склейкой FFmpeg без перекодирования: каждый сегмент — новый
 *    процесс (память не растёт по ходу ролика), готовые сегменты переживают перезапуск контейнера.
 */

export interface RenderEvent {
  type: 'stage' | 'progress' | 'mem' | 'log';
  stage?: RenderStage;
  detail?: string;
  /** Кадры всего ролика. */
  rendered?: number;
  encoded?: number;
  total?: number;
  segment?: { index: number; count: number };
  groupRss?: number;
  cgroupUsage?: number;
  cgroupWorkingSet?: number;
  message?: string;
}

export interface RenderPlan {
  compositionId: string;
  inputProps: Record<string, unknown>;
  totalFrames: number;
  out: string;
  /** Рабочий каталог задачи (сегменты, списки). Лучше на Volume — сегменты переживут перезапуск. */
  workDir: string;
  concurrency: number;
  frameTimeoutMs: number;
  /** Ограничение общего времени задачи. */
  jobTimeoutMs: number;
  gl: GlMode;
  /** Кадров в сегменте; 0 — весь ролик одним процессом. */
  segmentFrames: number;
  /** Рендерить только первые totalFrames кадров композиции (замеры производительности). */
  partial?: boolean;
  bundleDir?: string;
  browserExecutable?: string;
  /** Приоритет дочернего процесса (nice), по умолчанию 10. */
  nice?: number;
  onEvent?: (e: RenderEvent) => void;
  /** Для тестов: другой скрипт дочернего процесса. */
  childScript?: string;
  cancel?: AbortSignal;
}

export interface RenderOutcome {
  file: string;
  ms: number;
  frames: number;
  segments: number;
  reusedSegments: number;
  peakGroupRss: number;
  peakCgroupUsage: number;
  peakCgroupWorkingSet: number;
  /** Процессы группы, которые пришлось завершить принудительно после окончания (должно быть 0). */
  leftoverProcesses: number;
  oomKills?: number;
  bundleMs: number;
  browserMs: number;
}

export class RenderFailure extends Error {
  override name = 'RenderFailure';
  constructor(
    message: string,
    readonly stage: RenderStage,
    readonly frame: number,
    readonly kind: 'frame-timeout' | 'job-timeout' | 'killed' | 'crash' | 'error' | 'cancelled',
    readonly peakGroupRss: number,
    readonly peakCgroupWorkingSet: number,
  ) {
    super(message);
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
export function defaultChildScript(): string {
  const js = path.join(here, 'renderProcess.js');
  return existsSync(js) ? js : path.join(here, 'renderProcess.ts');
}

/** Разбивает [0, total) на сегменты. */
export function planSegments(total: number, segmentFrames: number): [number, number][] {
  if (segmentFrames <= 0 || segmentFrames >= total) return [[0, total - 1]];
  const out: [number, number][] = [];
  for (let s = 0; s < total; s += segmentFrames) out.push([s, Math.min(s + segmentFrames, total) - 1]);
  // слишком короткий хвост присоединяем к предыдущему сегменту
  if (out.length > 1 && out.at(-1)![1] - out.at(-1)![0] + 1 < Math.min(60, segmentFrames / 2)) {
    const tail = out.pop()!;
    out.at(-1)![1] = tail[1];
  }
  return out;
}

function killGroup(pid: number | undefined, onNames?: (names: string[]) => void): number {
  if (!pid) return 0;
  const g = processGroupRss(pid);
  const before = g?.pids.length ?? 0;
  if (before && onNames) onNames(g!.names);
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    /* группы уже нет */
  }
  return before;
}

function classify(msg: string): RenderFailure['kind'] {
  if (/timeout.*exceeded|timed out/i.test(msg)) return 'frame-timeout';
  if (/SIGKILL|code 137|Target closed|crash|Session closed|browser has disconnected/i.test(msg)) return 'crash';
  return 'error';
}

interface SegmentResult {
  ms: number;
  bundleMs: number;
  browserMs: number;
}

export async function renderEpisodeIsolated(plan: RenderPlan): Promise<RenderOutcome> {
  const started = Date.now();
  mkdirSync(plan.workDir, { recursive: true });
  const segments = planSegments(plan.totalFrames, plan.segmentFrames);
  const emit = (e: RenderEvent) => plan.onEvent?.(e);
  const peak = { group: 0, usage: 0, ws: 0 };
  let leftovers = 0;
  let reused = 0;
  let bundleMs = 0;
  let browserMs = 0;
  let doneFrames = 0;
  const deadline = started + plan.jobTimeoutMs;
  const oomBefore = cgroupOomKills();
  const files: string[] = [];

  for (const [i, [from, to]] of segments.entries()) {
    const segFile = segments.length === 1 ? `${plan.out}.part.mp4` : path.join(plan.workDir, `seg-${String(i).padStart(3, '0')}-${from}-${to}.mp4`);
    const doneMark = `${segFile}.done`;
    files.push(segFile);
    if (segments.length > 1 && existsSync(doneMark) && existsSync(segFile) && statSync(segFile).size > 0) {
      reused++;
      doneFrames += to - from + 1;
      emit({ type: 'log', message: `сегмент ${i + 1}/${segments.length} уже готов — используется повторно` });
      emit({ type: 'progress', stage: 'frames', rendered: doneFrames, encoded: doneFrames, total: plan.totalFrames, segment: { index: i + 1, count: segments.length } });
      continue;
    }
    const seg = await runSegment(plan, {
      out: segFile,
      frameRange: segments.length === 1 && !plan.partial ? undefined : [from, to],
      deadline,
      offset: doneFrames,
      segment: { index: i + 1, count: segments.length },
      peak,
      onLeftovers: (n) => (leftovers += n),
    });
    bundleMs += seg.bundleMs;
    browserMs += seg.browserMs;
    doneFrames += to - from + 1;
    if (segments.length > 1) writeFileSync(doneMark, String(Date.now()));
  }

  emit({ type: 'stage', stage: 'encoding', detail: segments.length > 1 ? `склейка ${segments.length} сегментов без перекодирования` : 'запись MP4' });
  mkdirSync(path.dirname(plan.out), { recursive: true });
  if (segments.length === 1) renameSync(files[0]!, plan.out);
  else await concatSegments(files, plan.out, plan.workDir);
  if (segments.length > 1) rmSync(plan.workDir, { recursive: true, force: true });
  const oomAfter = cgroupOomKills();
  return {
    file: plan.out,
    ms: Date.now() - started,
    frames: plan.totalFrames,
    segments: segments.length,
    reusedSegments: reused,
    peakGroupRss: peak.group,
    peakCgroupUsage: peak.usage,
    peakCgroupWorkingSet: peak.ws,
    leftoverProcesses: leftovers,
    oomKills: oomBefore !== undefined && oomAfter !== undefined ? oomAfter - oomBefore : undefined,
    bundleMs,
    browserMs,
  };
}

/** Склейка сегментов H.264 без перекодирования (concat demuxer, -c copy): качество не меняется. */
export async function concatSegments(files: string[], out: string, workDir: string): Promise<void> {
  const list = path.join(workDir, 'concat.txt');
  writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const tmp = `${out}.concat.mp4`;
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', tmp]);
  renameSync(tmp, out);
}

function runSegment(
  plan: RenderPlan,
  s: {
    out: string;
    frameRange?: [number, number];
    deadline: number;
    offset: number;
    segment: { index: number; count: number };
    peak: { group: number; usage: number; ws: number };
    onLeftovers: (n: number) => void;
  },
): Promise<SegmentResult> {
  const emit = (e: RenderEvent) => plan.onEvent?.(e);
  const tmp = path.join(os.tmpdir(), `cf-render-${process.pid}-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  const script = plan.childScript ?? defaultChildScript();
  const child: ChildProcess = fork(script, [], {
    detached: true,
    execArgv: script.endsWith('.ts') ? ['--import', 'tsx'] : [],
    env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  try {
    if (child.pid) os.setPriority(child.pid, plan.nice ?? 10);
  } catch {
    /* нет прав — работаем с обычным приоритетом */
  }
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  child.stdout?.on('data', () => {});

  let stage: RenderStage = 'prepare';
  let frame = s.offset;
  let result: SegmentResult | undefined;
  let childError: { message: string; stage: RenderStage; lastFrame: number } | undefined;
  let killedFor: RenderFailure['kind'] | undefined;

  const sample = () => {
    const g = child.pid ? processGroupRss(child.pid) : undefined;
    const c = cgroupMemory();
    if (g) s.peak.group = Math.max(s.peak.group, g.bytes);
    if (c) {
      s.peak.usage = Math.max(s.peak.usage, c.usage);
      s.peak.ws = Math.max(s.peak.ws, c.workingSet);
    }
    emit({ type: 'mem', groupRss: g?.bytes, cgroupUsage: c?.usage, cgroupWorkingSet: c?.workingSet });
    if (Date.now() > s.deadline && !killedFor) {
      killedFor = 'job-timeout';
      killGroup(child.pid);
    }
    if (plan.cancel?.aborted && !killedFor) {
      killedFor = 'cancelled';
      killGroup(child.pid);
    }
  };
  const timer = setInterval(sample, 2000);

  child.on('message', (m: ChildMessage) => {
    if (m.type === 'stage') {
      stage = m.stage;
      emit({ type: 'stage', stage: m.stage, detail: m.detail, segment: s.segment });
    } else if (m.type === 'progress') {
      frame = s.offset + m.rendered;
      emit({ type: 'progress', stage: 'frames', rendered: s.offset + m.rendered, encoded: s.offset + m.encoded, total: plan.totalFrames, segment: s.segment });
    } else if (m.type === 'done') result = { ms: m.ms, bundleMs: m.bundleMs, browserMs: m.browserMs };
    else if (m.type === 'error') childError = m;
  });

  const spec: RenderSpec = {
    compositionId: plan.compositionId,
    inputProps: plan.inputProps,
    out: s.out,
    frameRange: s.frameRange,
    concurrency: plan.concurrency,
    frameTimeoutMs: plan.frameTimeoutMs,
    gl: plan.gl,
    bundleDir: plan.bundleDir,
    browserExecutable: plan.browserExecutable,
  };
  child.send(spec);

  return new Promise<SegmentResult>((resolve, reject) => {
    child.on('exit', (code, signal) => {
      clearInterval(timer);
      sample();
      // Завершаем всё, что осталось в группе (Chromium, кодировщик), и удаляем временные файлы.
      let names: string[] = [];
      const left = killGroup(child.pid, (n) => (names = n));
      if (left) {
        s.onLeftovers(left);
        emit({ type: 'log', message: `после завершения рендера принудительно остановлено процессов: ${left} (${names.join(', ')})` });
      }
      const cleanup = async () => {
        const deadline = Date.now() + 1000;
        while (child.pid && processGroupRss(child.pid)?.pids.length) {
          if (Date.now() >= deadline) throw new Error('группа процессов рендера не завершилась после SIGKILL');
          await delay(20);
        }
        rmSync(tmp, { recursive: true, force: true });
      };
      void cleanup().then(() => {
        if (result && code === 0) return resolve(result);
        const msg = childError?.message ?? (killedFor === 'job-timeout' ? 'превышено общее время задачи' : killedFor === 'cancelled' ? 'рендер отменён' : `процесс рендера завершился: code ${code}, signal ${signal}. ${stderr.trim().split('\n').slice(-3).join(' ')}`);
        const kind = killedFor ?? (signal === 'SIGKILL' ? 'killed' : classify(msg));
        reject(new RenderFailure(msg.slice(0, 600), childError?.stage ?? stage, childError ? childError.lastFrame : frame, kind, s.peak.group, s.peak.ws));
      }, reject);
    });
  });
}
