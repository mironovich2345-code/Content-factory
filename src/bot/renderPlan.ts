import type { Env } from '../config/env.js';
import { parseChatplacePlatforms, type Platform, resolveCta } from '../video/engine/cta.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import { GL_MODES, type GlMode } from '../video/renderJob.js';
import type { RenderPlan } from '../video/renderRunner.js';
import { FRAME } from '../video/style/tokens.js';

/** План изолированного рендера эпизода по настройкам окружения (общий для бота и CLI). */
export function renderPlanFor(env: Env, a: { episode: EpisodeT; platform: string; out: string; workDir: string }): RenderPlan {
  const chatplaceConfirmed = parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS);
  const withCta = resolveCta(a.episode, a.platform as Platform, { chatplaceConfirmed }).show;
  const gl = (GL_MODES as readonly string[]).includes(env.RENDER_GL) ? (env.RENDER_GL as GlMode) : 'default';
  return {
    compositionId: 'Episode',
    inputProps: { episode: a.episode, platform: a.platform, chatplaceConfirmed },
    totalFrames: Math.round(episodeDurationSec(a.episode, withCta) * FRAME.fps),
    out: a.out,
    workDir: a.workDir,
    concurrency: Math.max(1, Math.floor(env.RENDER_CONCURRENCY)),
    frameTimeoutMs: env.RENDER_FRAME_TIMEOUT_MS,
    jobTimeoutMs: env.RENDER_JOB_TIMEOUT_MIN * 60_000,
    gl,
    segmentFrames: Math.max(0, Math.floor(env.RENDER_SEGMENT_FRAMES)),
    bundleDir: env.REMOTION_BUNDLE_DIR,
    browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE || undefined,
  };
}
