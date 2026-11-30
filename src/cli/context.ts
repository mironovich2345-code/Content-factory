import { InstagramAdapter } from '../adapters/instagram.js';
import { OpenAiAdapter } from '../adapters/openai.js';
import { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import { TavilyAdapter } from '../adapters/tavily.js';
import { TelegramAdapter } from '../adapters/telegram.js';
import { YouTubeAdapter } from '../adapters/youtube/youtube.js';
import { type Env, getEnv, resolveProjectPath } from '../config/env.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { Ledger } from '../core/ledger.js';
import { registerSecret } from '../core/redact.js';
import { SECRET_KEYS } from '../config/env.js';

/** Сборка всех адаптеров из конфигурации (composition root). */
export function buildContext(env: Env = getEnv()) {
  for (const k of SECRET_KEYS) registerSecret(env[k]);
  const ledger = Ledger.inDataDir(resolveProjectPath(env.CF_DATA_DIR));
  const guard = new BudgetGuard(limitsFromEnv(env), ledger);
  return {
    env,
    ledger,
    guard,
    telegram: new TelegramAdapter(env, ledger),
    instagram: new InstagramAdapter(env, ledger),
    youtube: new YouTubeAdapter(env, ledger),
    openai: new OpenAiAdapter(env, ledger, guard),
    tavily: new TavilyAdapter(env, ledger, guard),
    speechkit: new SpeechKitAdapter(env, ledger, guard),
  };
}

export type Context = ReturnType<typeof buildContext>;
