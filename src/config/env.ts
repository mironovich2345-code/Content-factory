import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/**
 * Единая точка чтения конфигурации.
 *
 * Принципы:
 *  - секреты читаются только из переменных окружения / локального .env;
 *  - отсутствие секрета — не ошибка загрузки, а состояние «не настроено»;
 *  - все флаги публикации и платных операций по умолчанию ВЫКЛЮЧЕНЫ;
 *  - любое значение, отличное от строки "true", считается false.
 */

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const boolFlag = z
  .string()
  .optional()
  .transform((v) => v?.trim().toLowerCase() === 'true');

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => {
    const t = v?.trim();
    return t ? t : undefined;
  });

const num = (def: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return def;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) {
        ctx.addIssue({ code: 'custom', message: `ожидается неотрицательное число, получено "${v}"` });
        return z.NEVER;
      }
      return n;
    });

const optionalNum = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      ctx.addIssue({ code: 'custom', message: `ожидается неотрицательное число, получено "${v}"` });
      return z.NEVER;
    }
    return n;
  });

const str = (def: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : def));

export const EnvSchema = z.object({
  // --- Yandex SpeechKit ---
  YANDEX_SPEECHKIT_API_KEY: optionalSecret,
  YANDEX_FOLDER_ID: optionalSecret,
  YANDEX_TTS_VOICE: str('vasily'),
  YANDEX_TTS_ROLE: str('sales'),
  YANDEX_TTS_SPEED: num(1),
  YANDEX_TTS_TIMEOUT_MS: num(60_000),
  /**
   * Тариф SpeechKit API v3, модель livetts: 0,25 ₽ за единицу тарификации,
   * единица = блок до 250 символов, считается для КАЖДОГО запроса отдельно
   * (https://aistudio.yandex.ru/ru/docs/speechkit/pricing, проверено владельцем).
   */
  YANDEX_TTS_PRICE_RUB_PER_UNIT: num(0.25),
  YANDEX_TTS_UNIT_CHARS: num(250),
  /** Максимум символов в одном запросе синтеза; длинный текст делится на фрагменты. */
  YANDEX_TTS_MAX_CHARS_PER_REQUEST: num(250),
  /** Максимум символов во всей озвучке одного вызова synthesizeLong. */
  YANDEX_TTS_MAX_TOTAL_CHARS: num(3000),
  /** Оценка темпа речи (символов в секунду при speed=1) для проверки продолжительности. */
  YANDEX_TTS_CHARS_PER_SECOND: num(14),
  YANDEX_TTS_MAX_SECONDS_PER_REQUEST: num(30),
  YANDEX_TTS_MAX_TOTAL_SECONDS: num(180),
  PYTHON_BIN: optionalSecret,

  // --- Instagram / Meta Graph API ---
  INSTAGRAM_ACCESS_TOKEN: optionalSecret,
  INSTAGRAM_ACCOUNT_ID: str('17841432601024963'),
  INSTAGRAM_EXPECTED_USERNAME: str('gena_ponyl'),
  META_GRAPH_API_VERSION: str('v27.0'),

  // --- YouTube ---
  YOUTUBE_CHANNEL_ID: str('UCg2ZExnaILzh-tX7nOXObKw'),
  YOUTUBE_OAUTH_CLIENT_FILE: str('secrets/youtube-oauth-client.json'),
  YOUTUBE_TOKEN_FILE: str('secrets/youtube-token.json'),
  YOUTUBE_OAUTH_TESTING_MODE: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),

  // --- Telegram ---
  TELEGRAM_BOT_TOKEN: optionalSecret,
  TELEGRAM_OWNER_ID: optionalSecret,

  // --- OpenAI ---
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: optionalSecret,
  OPENAI_MAX_OUTPUT_TOKENS: num(2000),
  OPENAI_TIMEOUT_MS: num(60_000),
  OPENAI_PRICE_INPUT_USD_PER_1M: optionalNum,
  OPENAI_PRICE_OUTPUT_USD_PER_1M: optionalNum,

  // --- Tavily ---
  TAVILY_API_KEY: optionalSecret,
  TAVILY_TIMEOUT_MS: num(30_000),
  TAVILY_PRICE_USD_PER_CREDIT: optionalNum,

  // --- Экономика ---
  PAID_OPERATIONS_ALLOWED: boolFlag,
  BUDGET_PER_OPERATION_RUB: num(5),
  BUDGET_DAILY_RUB: num(50),
  BUDGET_MONTHLY_RUB: num(300),
  TARGET_COST_PER_VIDEO_RUB: num(5),
  USD_RUB_RATE: optionalNum,

  // --- Публикация (всё выключено по умолчанию) ---
  PUBLISHING_ENABLED: boolFlag,
  INSTAGRAM_PUBLISH_ENABLED: boolFlag,
  YOUTUBE_UPLOAD_ENABLED: boolFlag,
  TELEGRAM_SEND_ENABLED: boolFlag,

  // --- Пути ---
  CF_DATA_DIR: str('data'),
  HTTP_TIMEOUT_MS: num(15_000),
});

export type Env = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

let dotenvLoaded = false;

/** Загружает .env (если есть) один раз. В тестах отключается через CF_DISABLE_DOTENV=1. */
export function loadDotenvOnce(): { loaded: boolean; file: string } {
  const file = path.join(PROJECT_ROOT, '.env');
  if (!dotenvLoaded && process.env.CF_DISABLE_DOTENV !== '1' && existsSync(file)) {
    loadDotenv({ path: file, quiet: true });
    dotenvLoaded = true;
  }
  return { loaded: dotenvLoaded, file };
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new ConfigError(`Ошибка конфигурации .env:\n${details}`);
  }
  return result.data;
}

export function getEnv(source: Record<string, string | undefined> = process.env): Env {
  if (source === process.env) loadDotenvOnce();
  return parseEnv(source);
}

/** Абсолютный путь относительно корня проекта. */
export function resolveProjectPath(p: string): string {
  return path.isAbsolute(p) ? p : path.join(PROJECT_ROOT, p);
}

/** Имена переменных, которые являются секретами и никогда не выводятся целиком. */
export const SECRET_KEYS = [
  'YANDEX_SPEECHKIT_API_KEY',
  'INSTAGRAM_ACCESS_TOKEN',
  'TELEGRAM_BOT_TOKEN',
  'OPENAI_API_KEY',
  'TAVILY_API_KEY',
] as const;
