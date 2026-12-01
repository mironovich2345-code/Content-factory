import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../src/config/env.js';

describe('конфигурация', () => {
  it('без секретов загружается, секреты = undefined', () => {
    const env = parseEnv({});
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.YANDEX_SPEECHKIT_API_KEY).toBeUndefined();
    expect(env.INSTAGRAM_ACCESS_TOKEN).toBeUndefined();
  });

  it('публикация и платные операции выключены по умолчанию', () => {
    const env = parseEnv({});
    expect(env.PUBLISHING_ENABLED).toBe(false);
    expect(env.INSTAGRAM_PUBLISH_ENABLED).toBe(false);
    expect(env.YOUTUBE_UPLOAD_ENABLED).toBe(false);
    expect(env.TELEGRAM_SEND_ENABLED).toBe(false);
    expect(env.PAID_OPERATIONS_ALLOWED).toBe(false);
  });

  it('флаг включается только строкой true', () => {
    expect(parseEnv({ PUBLISHING_ENABLED: 'yes' }).PUBLISHING_ENABLED).toBe(false);
    expect(parseEnv({ PUBLISHING_ENABLED: '1' }).PUBLISHING_ENABLED).toBe(false);
    expect(parseEnv({ PUBLISHING_ENABLED: 'TRUE' }).PUBLISHING_ENABLED).toBe(true);
  });

  it('утверждённые значения по умолчанию', () => {
    const env = parseEnv({});
    expect(env.YANDEX_TTS_VOICE).toBe('vasily');
    expect(env.YANDEX_TTS_ROLE).toBe('sales');
    expect(env.YOUTUBE_CHANNEL_ID).toBe('UCg2ZExnaILzh-tX7nOXObKw');
    expect(env.INSTAGRAM_ACCOUNT_ID).toBe('17841432601024963');
    expect(env.META_GRAPH_API_VERSION).toBe('v27.0');
  });

  it('пустые строки секретов трактуются как отсутствие', () => {
    expect(parseEnv({ OPENAI_API_KEY: '   ' }).OPENAI_API_KEY).toBeUndefined();
  });

  it('некорректное число → ConfigError', () => {
    expect(() => parseEnv({ BUDGET_MONTHLY_RUB: 'много' })).toThrow(ConfigError);
    expect(() => parseEnv({ BUDGET_MONTHLY_RUB: '-1' })).toThrow(ConfigError);
  });
});
