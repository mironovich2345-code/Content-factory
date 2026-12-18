import path from 'node:path';
import { enrich } from '../../adapters/diagnostics.js';
import { checkFfmpeg, checkRemotion } from '../../adapters/localTools.js';
import type { CheckResult } from '../../adapters/types.js';
import { resolveProjectPath } from '../../config/env.js';
import type { Context } from '../context.js';

/**
 * check: реальные запросы к внешним API — только чтение и только бесплатные эндпоинты,
 * плюс локальные проверки FFmpeg и Remotion. Платных запросов здесь нет: платный тест
 * SpeechKit — отдельная команда speechkit:paid-test.
 */

export const INTEGRATIONS = ['telegram', 'instagram', 'youtube', 'youtube-analytics', 'openai', 'tavily', 'speechkit', 'ffmpeg', 'remotion'] as const;
export type IntegrationName = (typeof INTEGRATIONS)[number];

export async function runCheck(ctx: Context, which: readonly IntegrationName[]): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const name of which) {
    let r: CheckResult;
    switch (name) {
      case 'telegram':
        r = await ctx.telegram.check();
        break;
      case 'instagram':
        r = await ctx.instagram.check();
        break;
      case 'youtube':
        r = await ctx.youtube.check();
        break;
      case 'youtube-analytics':
        r = await ctx.youtube.checkAnalytics();
        break;
      case 'openai':
        r = await ctx.openai.check();
        break;
      case 'tavily':
        r = await ctx.tavily.check();
        break;
      case 'speechkit':
        r = await ctx.speechkit.check({ paidTest: false });
        break;
      case 'ffmpeg':
        r = await checkFfmpeg();
        break;
      case 'remotion':
        r = await checkRemotion(path.join(resolveProjectPath(ctx.env.CF_DATA_DIR), 'tmp', 'remotion-check'));
        break;
    }
    out.push(enrich(name, r));
  }
  return out;
}
