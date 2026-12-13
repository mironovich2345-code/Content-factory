import { defineConfig } from 'vitest/config';

/**
 * CF-07.3.1: тяжёлые тесты (FFmpeg, Chromium/Remotion, OCR, полный QC) не должны конкурировать друг с другом и с лёгкими
 * за 4 ядра — под нагрузкой они упирались в таймауты. Ни одна проверка не отключена: набор делится на два проекта,
 * `npm test` запускает их по очереди; тяжёлые файлы идут последовательно.
 */
export const HEAVY = [
  'tests/qc.test.ts',
  'tests/cf072-qc.test.ts',
  'tests/expert.test.tsx',
  'tests/video.test.tsx',
  'tests/production.test.ts',
  'tests/compare.test.ts',
  'tests/integration-visual.test.ts',
  'tests/renderRunner.test.ts',
  'tests/cf05-autopilot.test.ts',
  'tests/cf07-queue.test.ts', 'tests/cf08-pipeline.test.ts', 'tests/cf09-gptnative.test.ts', 'tests/cf09-remote.test.ts', 'tests/cf09-pilot.test.ts',
];

const common = { environment: 'node' as const, env: { CF_DISABLE_DOTENV: '1' }, testTimeout: 15000 };

export default defineConfig({
  test: {
    projects: [
      { extends: false, test: { ...common, name: 'light', include: ['tests/**/*.test.{ts,tsx}'], exclude: ['node_modules/**', ...HEAVY] } },
      { extends: false, test: { ...common, name: 'heavy', include: HEAVY, fileParallelism: false } },
    ],
  },
});
