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

export const mockQcConfig = {
  QC_ENABLED: 'true',
  QC_AI_ENABLED: 'true',
  QC_VISION_CONFIRMED: 'true',
  QC_ASR_PROVIDER: 'openai',
  QC_ASR_MODEL: 'whisper-1',
  QC_ASR_USD_PER_MIN: '0.000001',
  QC_IMAGE_INPUT_TOKENS: '1',
  OPENAI_MODEL_QC: 'gpt-6-luna',
  USD_RUB_RATE: '1',
};
