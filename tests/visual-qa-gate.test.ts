import { describe, expect, it } from 'vitest';
import { loadEpisode } from '../src/bot/catalog.js';
import { deliverable } from '../src/bot/delivery.js';
import type { Project } from '../src/bot/types.js';
import { reviewStatus, videoGate, videoReviewBlock } from '../src/qc/gate.js';
import type { QcReport } from '../src/qc/types.js';
import { visualLayoutProblems } from '../src/qc/visualLayout.js';
import { stabilizeGennadyFace } from '../src/video/characters/Character.js';
import { EMOTION_PARAMS } from '../src/video/rig/emotions.js';
import { passedReview } from './visualQaFixture.js';

const sha256 = 'a'.repeat(64);
const project = (): Project => ({
  id: 'p1', title: 'Проверка', status: 'rendered', video: { sha256, ...passedReview(sha256) },
} as Project);
const report = (over: Partial<QcReport> = {}) => ({
  sha256, verdict: 'accept', issues: [],
  checks: ['visual-layout', 'vision', 'transcript'].map((id) => ({ id, status: 'passed', mandatory: true })),
  ...over,
} as QcReport);

describe('CF-05.4: допуск MP4 владельцу', () => {
  it('блокирует наложение текста, выход за safe zone и переполнение в финальной раскадровке', () => {
    const episode = loadEpisode('ai-more-work');
    const scene = episode.scenes.find((item) => item.blocks.some((block) => block.type === 'headline'))!;
    const head = scene.blocks.find((block) => block.type === 'headline')!;
    head.text = 'Ш'.repeat(100);
    head.x = 120;
    const card = { ...structuredClone(head), id: 'over-card', type: 'card' as const, text: 'Текст карточки' };
    scene.blocks.push(card);
    const issues = visualLayoutProblems(episode);
    expect(issues.join('\n')).toMatch(/безопасную зону/);
    expect(issues.join('\n')).toMatch(/строка шире блока|строки не помещаются/);
    expect(issues.join('\n')).toMatch(/пересекается с over-card/);
  });

  it('блокирует дефект лица или наложение даже при высокой оценке и minor от модели', () => {
    for (const check of ['vision:character', 'vision:overlap']) {
      const p = project();
      p.video!.gate = videoGate(report({ issues: [{
        check, area: 'visual', severity: 'minor', method: 'ai-frames',
        problem: 'Дефект виден на кадре', fix: 'Исправить сцену',
      }] }));
      expect(reviewStatus(p.video)).toBe('failed_visual_qc');
      expect(deliverable(p, sha256)).toBe('Дефект виден на кадре');
    }
  });

  it('убирает одностороннее закрытие глаза и ограничивает деформацию рига', () => {
    const face = stabilizeGennadyFace({ ...EMOTION_PARAMS.neutral, lidL: 0.95, lidR: 0.08, smirk: 0.9, eyeScale: 1.7 });
    expect(face.lidL).toBe(face.lidR);
    expect(face.lidL).toBeLessThanOrEqual(0.22);
    expect(face.smirk).toBe(0);
    expect(face.eyeScale).toBeLessThanOrEqual(1.15);
  });

  it('блокирует неизвестную оценку и старый результат проверки при смене MP4', () => {
    const p = project();
    expect(deliverable(p, sha256)).toBeUndefined();
    const pending = report({ verdict: 'incomplete' });
    pending.checks.find((check) => check.id === 'vision')!.status = 'not_run';
    p.video!.gate = videoGate(pending);
    expect(reviewStatus(p.video)).toBe('pending_qc');
    expect(videoReviewBlock(p.video)).toBeDefined();
    p.video!.gate = passedReview('b'.repeat(64)).gate;
    expect(reviewStatus(p.video)).toBe('pending_qc');
    expect(deliverable(p, sha256)).toBeDefined();
  });
});
