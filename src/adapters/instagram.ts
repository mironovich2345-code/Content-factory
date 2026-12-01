import type { Env } from '../config/env.js';
import { MissingConfigError, PublishingDisabledError } from '../core/errors.js';
import { httpJson } from '../core/http.js';
import type { Ledger } from '../core/ledger.js';
import { assertPublishingAllowed, type PublishRequest } from '../core/publishing.js';
import { registerSecret } from '../core/redact.js';
import { errorResult } from './diagnostics.js';
import { type CheckResult, result } from './types.js';

/**
 * Адаптер Instagram Graph API (через graph.facebook.com, System User Token).
 * На CF-01 — ТОЛЬКО операции чтения. Конфигурацию приложения Growth Club не трогаем.
 * Токен передаётся в заголовке Authorization, а не в URL, чтобы не попадать в логи.
 */

export interface IgProfile {
  id: string;
  username?: string;
  name?: string;
  followers_count?: number;
  media_count?: number;
}

export interface IgPublishingLimit {
  quota_usage?: number;
  config?: { quota_total?: number; quota_duration?: number };
}

export class InstagramAdapter {
  constructor(
    private readonly env: Env,
    private readonly ledger?: Ledger,
  ) {
    registerSecret(env.INSTAGRAM_ACCESS_TOKEN);
  }

  private base(): string {
    return `https://graph.facebook.com/${this.env.META_GRAPH_API_VERSION}`;
  }

  private async get<T>(pathAndQuery: string, label: string): Promise<T> {
    if (!this.env.INSTAGRAM_ACCESS_TOKEN) throw new MissingConfigError(['INSTAGRAM_ACCESS_TOKEN']);
    const res = await httpJson<T>({
      url: `${this.base()}/${pathAndQuery}`,
      headers: { Authorization: `Bearer ${this.env.INSTAGRAM_ACCESS_TOKEN}` },
      timeoutMs: this.env.HTTP_TIMEOUT_MS,
      label,
    });
    this.ledger?.record({ provider: 'instagram', operation: label, status: 'ok', paid: false, estimatedCostRub: 0 });
    return res.data;
  }

  getProfile(): Promise<IgProfile> {
    return this.get<IgProfile>(
      `${encodeURIComponent(this.env.INSTAGRAM_ACCOUNT_ID)}?fields=id,username,name,followers_count,media_count`,
      'instagram.profile',
    );
  }

  async getPublishingLimit(): Promise<IgPublishingLimit | undefined> {
    const res = await this.get<{ data?: IgPublishingLimit[] }>(
      `${encodeURIComponent(this.env.INSTAGRAM_ACCOUNT_ID)}/content_publishing_limit?fields=config,quota_usage`,
      'instagram.content_publishing_limit',
    );
    return res.data?.[0];
  }

  /** Публикация. На CF-01 всегда отклоняется политикой; реализация появится на следующих этапах. */
  async publishReel(req: Omit<PublishRequest, 'platform'>): Promise<never> {
    assertPublishingAllowed(this.env, { ...req, platform: 'instagram' });
    throw new PublishingDisabledError('публикация Instagram не реализована на этапе CF-01');
  }

  async check(): Promise<CheckResult> {
    const name = 'Instagram Graph API';
    if (!this.env.INSTAGRAM_ACCESS_TOKEN) return result(name, 'NOT_CONFIGURED', 'offline', 'не задан INSTAGRAM_ACCESS_TOKEN');
    try {
      const p = await this.getProfile();
      const details = [
        `аккаунт: @${p.username ?? '?'} (id ${p.id})`,
        `подписчики: ${p.followers_count ?? '?'}, публикаций: ${p.media_count ?? '?'}`,
      ];
      let status: CheckResult['status'] = 'OK';
      if (p.id !== this.env.INSTAGRAM_ACCOUNT_ID) {
        status = 'FAIL';
        details.push(`ID не совпадает с INSTAGRAM_ACCOUNT_ID=${this.env.INSTAGRAM_ACCOUNT_ID}`);
      }
      if (p.username && p.username !== this.env.INSTAGRAM_EXPECTED_USERNAME) {
        status = 'FAIL';
        details.push(`username не совпадает с ожидаемым @${this.env.INSTAGRAM_EXPECTED_USERNAME}`);
      }
      try {
        const lim = await this.getPublishingLimit();
        details.push(`квота публикаций: использовано ${lim?.quota_usage ?? '?'} из ${lim?.config?.quota_total ?? '?'}`);
      } catch (e) {
        details.push(`content_publishing_limit: ${(e as Error).message}`);
      }
      // CF-04: права токена на публикацию и статистику (без них Reels не опубликовать и insights не получить)
      try {
        const perms = await this.get<{ data?: { permission: string; status: string }[] }>('me/permissions', 'instagram.permissions');
        const granted = new Set((perms.data ?? []).filter((x) => x.status === 'granted').map((x) => x.permission));
        for (const need of ['instagram_content_publish', 'instagram_manage_insights', 'instagram_basic']) {
          details.push(`${need}: ${granted.has(need) ? 'есть' : 'НЕТ'}`);
          if (!granted.has(need) && status === 'OK') status = 'WARN';
        }
      } catch (e) {
        details.push(`права токена не прочитаны: ${(e as Error).message.slice(0, 120)}`);
      }
      details.push(`публикация: ${this.env.INSTAGRAM_PUBLISH_ENABLED && this.env.PUBLISHING_ENABLED ? 'флаги включены' : 'выключена флагами (PUBLISHING_ENABLED, INSTAGRAM_PUBLISH_ENABLED)'}`);
      return result(name, status, 'real', 'профиль прочитан', details);
    } catch (e) {
      return errorResult(name, 'instagram', e);
    }
  }
}
