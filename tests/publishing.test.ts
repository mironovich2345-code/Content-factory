import { describe, expect, it } from 'vitest';
import { InstagramAdapter } from '../src/adapters/instagram.js';
import { PublishingDisabledError } from '../src/core/errors.js';
import {
  ADVERTISING_ALLOWED,
  assertPublishingAllowed,
  contentPolicyBlockReason,
  CURRENT_STAGE,
  publishingBlockReason,
  STAGES_ALLOWING_PUBLISHING,
} from '../src/core/publishing.js';
import { testEnv } from './helpers.js';

const sha = 'a'.repeat(64);
const allOn = {
  PUBLISHING_ENABLED: 'true',
  INSTAGRAM_PUBLISH_ENABLED: 'true',
  YOUTUBE_UPLOAD_ENABLED: 'true',
  TELEGRAM_OWNER_ID: '111',
};
const approval = { videoId: 'v1', versionSha256: sha, approvedByTelegramId: '111', approvedAt: new Date().toISOString() };

describe('запрет публикации', () => {
  it('CF-04: этап разрешает публикацию кодом, CF-01 — нет', () => {
    expect(CURRENT_STAGE).toBe('CF-04');
    expect(STAGES_ALLOWING_PUBLISHING).toContain('CF-04');
    expect(STAGES_ALLOWING_PUBLISHING).not.toContain('CF-01');
  });

  it('по умолчанию заблокировано', () => {
    expect(() => assertPublishingAllowed(testEnv(), { platform: 'youtube', videoId: 'v1', fileSha256: sha, containsAdvertising: false })).toThrow(PublishingDisabledError);
  });

  it('на CF-01 заблокировано даже при всех включённых флагах и одобрении; на CF-04 — только при всех флагах и одобрении', () => {
    const env = testEnv(allOn);
    expect(publishingBlockReason(env, { platform: 'instagram', videoId: 'v1', fileSha256: sha, containsAdvertising: false, approval }, 'CF-01')).toMatch(/CF-01/);
    expect(publishingBlockReason(env, { platform: 'instagram', videoId: 'v1', fileSha256: sha, containsAdvertising: false, approval })).toBeUndefined();
    expect(publishingBlockReason(testEnv({ ...allOn, INSTAGRAM_PUBLISH_ENABLED: 'false' }), { platform: 'instagram', videoId: 'v1', fileSha256: sha, containsAdvertising: false, approval })).toMatch(/INSTAGRAM_PUBLISH_ENABLED/);
  });

  it('на будущем этапе требуется одобрение именно этой версии владельцем', () => {
    const env = testEnv(allOn);
    const stage = 'CF-XX';
    const allowed = ['CF-XX'];
    const base = { platform: 'youtube' as const, videoId: 'v1', fileSha256: sha, containsAdvertising: false };
    expect(publishingBlockReason(env, base, stage, allowed)).toMatch(/одобрения/);
    expect(publishingBlockReason(env, { ...base, approval: { ...approval, versionSha256: 'b'.repeat(64) } }, stage, allowed)).toMatch(/другая версия/);
    expect(publishingBlockReason(env, { ...base, approval: { ...approval, approvedByTelegramId: '999' } }, stage, allowed)).toMatch(/не владельцем/);
    expect(publishingBlockReason(testEnv({ ...allOn, YOUTUBE_UPLOAD_ENABLED: 'false' }), { ...base, approval }, stage, allowed)).toMatch(/YOUTUBE_UPLOAD_ENABLED/);
    expect(publishingBlockReason(env, { ...base, approval }, stage, allowed)).toBeUndefined();
  });

  it('Instagram publishReel отклоняется', async () => {
    const ig = new InstagramAdapter(testEnv(allOn));
    await expect(ig.publishReel({ videoId: 'v1', fileSha256: sha, containsAdvertising: false, approval })).rejects.toBeInstanceOf(PublishingDisabledError);
  });
});

describe('политика рекламы Instagram', () => {
  const env = testEnv(allOn);
  const stage = 'CF-XX';
  const allowed = ['CF-XX'];
  const adWithMarking = {
    videoId: 'v1',
    fileSha256: sha,
    containsAdvertising: true,
    erid: '2VtzqvFakeErid',
    approval,
  };

  it('реклама в Instagram запрещена даже с ERID, маркировкой и одобрением владельца', () => {
    const reason = publishingBlockReason(env, { platform: 'instagram', ...adWithMarking }, stage, allowed);
    expect(reason).toMatch(/рекламные публикации на площадке instagram запрещены/);
    expect(contentPolicyBlockReason({ platform: 'instagram', containsAdvertising: true })).toBeDefined();
    expect(ADVERTISING_ALLOWED.instagram).toBe(false);
  });

  it('нерекламный ролик в Instagram проходит политику контента (дальше — общие проверки)', () => {
    expect(publishingBlockReason(env, { platform: 'instagram', ...adWithMarking, containsAdvertising: false }, stage, allowed)).toBeUndefined();
  });

  it('запрет Instagram не распространяется на YouTube', () => {
    expect(publishingBlockReason(env, { platform: 'youtube', ...adWithMarking }, stage, allowed)).toBeUndefined();
  });

  it('признак рекламы обязателен', () => {
    expect(contentPolicyBlockReason({ platform: 'youtube', containsAdvertising: undefined as unknown as boolean })).toMatch(/не указано/);
  });

  it('флаги .env не могут разрешить рекламу в Instagram', () => {
    const everything = testEnv({ ...allOn, INSTAGRAM_ADVERTISING_ALLOWED: 'true' });
    expect(publishingBlockReason(everything, { platform: 'instagram', ...adWithMarking }, stage, allowed)).toMatch(/запрещены/);
  });

  it('publishReel рекламы отклоняется именно политикой рекламы', async () => {
    await expect(new InstagramAdapter(env).publishReel(adWithMarking)).rejects.toThrow(/рекламные публикации/);
  });
});
