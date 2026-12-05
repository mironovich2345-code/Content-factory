import { vi } from 'vitest';
import type { VideoInfo } from '../src/bot/types.js';
import type { RenderWorker } from '../src/bot/worker.js';

export function passedReview(sha256: string): Pick<VideoInfo, 'qc' | 'gate'> {
  return {
    qc: { verdict: 'accept', score: 95, critical: 0, major: 0, minor: 0, costRub: 0, visionRub: 0, asrRub: 0, notRun: [], reportFile: '' },
    gate: { sha256, visual: 'passed', ai: 'passed' },
  };
}

// Эти тесты используют синтетический MP4 и проверяют очереди после независимой приёмки.
export function mockPassedReview(worker: RenderWorker) {
  const target = worker as unknown as {
    runQc(job: unknown, file: string, sha256: string): Promise<{ summary: NonNullable<VideoInfo['qc']>; gate: VideoInfo['gate'] }>;
  };
  vi.spyOn(target, 'runQc').mockImplementation(async (_job, _file, sha256) => {
    const review = passedReview(sha256);
    return { summary: review.qc!, gate: review.gate };
  });
}
