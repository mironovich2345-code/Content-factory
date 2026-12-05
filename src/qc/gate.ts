import type { VideoInfo } from '../bot/types.js';
import type { QcReport } from './types.js';

export type GateCheck = 'passed' | 'failed' | 'not_run';

export interface VideoGate {
  sha256: string;
  visual: GateCheck;
  ai: GateCheck;
  reason?: string;
}

export function videoGate(report: QcReport): VideoGate {
  const check = (ids: string[]): GateCheck => {
    const checks = ids.map((id) => report.checks.find((c) => c.id === id));
    if (checks.some((c) => c?.status === 'failed')) return 'failed';
    return checks.every((c) => c?.status === 'passed') ? 'passed' : 'not_run';
  };
  const defects = new Set(['vision:overlap', 'vision:safe_zone', 'vision:cropped', 'vision:character', 'vision:readability']);
  const visualIssue = report.issues.find((i) => defects.has(i.check) || (i.area === 'visual' && i.severity !== 'minor'));
  const visual = visualIssue ? 'failed' : check(['visual-layout', 'vision']);
  const aiChecks = check(['transcript', 'vision']);
  const ai = aiChecks === 'passed' && report.verdict !== 'accept'
    ? report.verdict === 'incomplete' ? 'not_run' : 'failed'
    : aiChecks;
  const issue = report.issues.find((i) => i.severity === 'critical' || i.severity === 'major');
  const incomplete = report.checks.find((c) => c.mandatory && c.status !== 'passed');
  const reason = visual === 'passed' && ai === 'passed' && report.verdict === 'accept'
    ? undefined
    : issue?.problem ?? visualIssue?.problem ?? incomplete?.reason ?? (incomplete ? incomplete.title : 'Оценка качества ниже порога');
  return { sha256: report.sha256, visual, ai, reason };
}

export function reviewState(video: VideoInfo | undefined): Omit<VideoGate, 'sha256'> {
  const gate = video?.gate;
  return gate && gate.sha256 === video.sha256
    ? gate
    : { visual: 'not_run', ai: 'not_run', reason: video?.qc?.error ?? 'Обязательные проверки качества не завершены' };
}

export function videoReviewBlock(video: VideoInfo | undefined): string | undefined {
  const gate = reviewState(video);
  if (gate.visual !== 'passed' || gate.ai !== 'passed' || video?.qc?.verdict !== 'accept' || gate.reason) {
    return gate.reason ?? 'Обязательные проверки качества не пройдены';
  }
  return undefined;
}

export function reviewLabel(status: GateCheck): string {
  return { passed: 'пройдена', failed: 'не пройдена', not_run: 'не завершена' }[status];
}

export function reviewText(video: VideoInfo): string {
  const review = reviewState(video);
  return `Рендер: успешен · Visual QA: ${reviewLabel(review.visual)} · ИИ-оценка: ${reviewLabel(review.ai)}`;
}

export function reviewStatus(video: VideoInfo | undefined): 'pending_render' | 'failed_visual_qc' | 'pending_qc' | 'failed_ai_qc' | 'ready_for_approval' {
  if (!video) return 'pending_render';
  const state = reviewState(video);
  if (state.visual === 'failed') return 'failed_visual_qc';
  if (state.ai === 'failed') return 'failed_ai_qc';
  return videoReviewBlock(video) ? 'pending_qc' : 'ready_for_approval';
}
