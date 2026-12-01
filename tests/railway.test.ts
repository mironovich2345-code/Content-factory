import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../src/config/env.js';
import { parseEnvText } from '../src/config/envFile.js';
import { SECRET_KEYS } from '../src/config/env.js';
import { estimateSpeechkitRequestRub } from '../src/adapters/pricing.js';
import { PAID_TEST_MAX_RUB, PAID_TEST_TEXT, runSpeechkitPaidTest } from '../src/cli/commands/speechkitPaidTest.js';
import { buildContext } from '../src/cli/context.js';
import { testEnv } from './helpers.js';

const read = (p: string) => readFileSync(path.join(PROJECT_ROOT, p), 'utf8');

describe('Dockerfile и Railway-конфигурация', () => {
  const df = read('Dockerfile');

  it('многоэтапная сборка, npm ci по lock-файлу, pip по полному lock', () => {
    expect(df).toMatch(/npm ci --no-audit/);
    expect(df).toMatch(/npm ci --omit=dev/);
    expect(df).toMatch(/pip install .* -r python\/requirements\.lock/);
    expect(df).toMatch(/ARG NODE_IMAGE=node:22-trixie-slim@sha256:[a-f0-9]{64}/);
    const lock = read('python/requirements.lock');
    expect(lock).toMatch(/^yandex-ai-studio-sdk==0\.22\.1$/m);
    expect(lock.split('\n').filter(Boolean).every((l) => /^[A-Za-z0-9_.-]+==[^\s]+$/.test(l))).toBe(true);
  });

  it('FFmpeg, Chromium, Python, tini; запуск не от root', () => {
    for (const p of ['ffmpeg', 'chromium', 'python3', 'tini', 'fonts-noto-core']) expect(df).toContain(p);
    expect(df).toContain('ENTRYPOINT ["/usr/bin/tini"');
    expect(read('docker/entrypoint.sh')).toContain('setpriv --reuid=app');
    expect(read('docker/cf')).toContain('setpriv --reuid=app');
  });

  it('секреты не попадают в образ (.dockerignore)', () => {
    const di = read('.dockerignore');
    for (const p of ['.env', 'secrets/', 'data/', 'node_modules/']) expect(di).toContain(p);
  });

  it('railway.json: Dockerfile, healthcheck /healthz, одна реплика, перезапуск при сбое', () => {
    const rj = JSON.parse(read('railway.json'));
    expect(rj.build).toMatchObject({ builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile' });
    expect(rj.deploy).toMatchObject({ numReplicas: 1, healthcheckPath: '/healthz', restartPolicyType: 'ON_FAILURE' });
  });
});

describe('блок Railway Raw Editor', () => {
  const block = read('.env.railway.example');
  const vars = parseEnvText(block);

  it('содержит все секреты пустыми', () => {
    for (const k of [...SECRET_KEYS, 'YOUTUBE_OAUTH_CLIENT_ID', 'TELEGRAM_OWNER_ID', 'YANDEX_FOLDER_ID']) {
      expect(k in vars).toBe(true);
      if ((SECRET_KEYS as readonly string[]).includes(k)) expect(vars[k]).toBe('');
    }
  });

  it('опасное выключено, лимиты прежние, данные на томе', () => {
    expect(vars).toMatchObject({
      PAID_OPERATIONS_ALLOWED: 'false',
      PUBLISHING_ENABLED: 'false',
      INSTAGRAM_PUBLISH_ENABLED: 'false',
      YOUTUBE_UPLOAD_ENABLED: 'false',
      TELEGRAM_SEND_ENABLED: 'false',
      BUDGET_PER_OPERATION_RUB: '5',
      BUDGET_DAILY_RUB: '20',
      BUDGET_MONTHLY_RUB: '300',
      CF_DATA_DIR: '/data',
      YOUTUBE_CHANNEL_ID: 'UCg2ZExnaILzh-tX7nOXObKw',
    });
    expect('PORT' in vars).toBe(false); // PORT задаёт Railway
  });
});

describe('платный тест SpeechKit', () => {
  it('расчётная стоимость теста ≤ 0,25 ₽ (1 запрос, ≤ 250 символов)', () => {
    expect([...PAID_TEST_TEXT].length).toBeLessThanOrEqual(250);
    expect(estimateSpeechkitRequestRub(testEnv(), PAID_TEST_TEXT)).toBeLessThanOrEqual(PAID_TEST_MAX_RUB);
  });

  it('без --confirm ничего не отправляет', async () => {
    const r = await runSpeechkitPaidTest(buildContext(testEnv({ PAID_OPERATIONS_ALLOWED: 'true' })), { confirm: false });
    expect(r.status).toBe('PAID_TEST_REQUIRED');
  });

  it('с --confirm, но при PAID_OPERATIONS_ALLOWED=false — блок бюджетом', async () => {
    const env = testEnv({ YANDEX_SPEECHKIT_API_KEY: 'fake-key-for-test-000000', YANDEX_FOLDER_ID: 'b1gfakefolder0000000' });
    const r = await runSpeechkitPaidTest(buildContext(env), { confirm: true });
    expect(r.status).toBe('FAIL');
    expect(r.code).toBe('BUDGET_BLOCKED');
  });

  it('если тариф изменён и тест дороже 0,25 ₽ — отказ до любых действий', async () => {
    const r = await runSpeechkitPaidTest(buildContext(testEnv({ YANDEX_TTS_PRICE_RUB_PER_UNIT: '0.5', PAID_OPERATIONS_ALLOWED: 'true' })), { confirm: true });
    expect(r.code).toBe('CONFIG_INVALID');
  });
});
