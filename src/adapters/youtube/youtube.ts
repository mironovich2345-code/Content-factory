import { OAuth2Client } from 'google-auth-library';
import { type Env, resolveProjectPath } from '../../config/env.js';
import { CfError, MissingConfigError, PublishingDisabledError } from '../../core/errors.js';
import { httpJson } from '../../core/http.js';
import type { Ledger } from '../../core/ledger.js';
import { assertPublishingAllowed, type PublishRequest } from '../../core/publishing.js';
import { registerSecret } from '../../core/redact.js';
import { type CheckResult, result } from '../types.js';
import { assertChannelMatch, isValidChannelId } from './channelGuard.js';
import { readOAuthClientFile } from './oauthClient.js';
import { loadToken, type StoredToken, TESTING_MODE_REFRESH_TTL_DAYS, tokenAgeDays } from './tokenStore.js';

/**
 * Адаптер YouTube Data API v3 + YouTube Analytics API.
 * Любая операция записи требует: совпадения авторизованного канала с YOUTUBE_CHANNEL_ID
 * и прохождения политики публикации. На CF-01 загрузка видео запрещена.
 */

export type AccessTokenProvider = () => Promise<string>;

export interface ChannelInfo {
  id: string;
  title?: string;
  customUrl?: string;
}

export class YouTubeAdapter {
  private accessTokenProvider?: AccessTokenProvider;
  private verifiedChannelId?: string;

  constructor(
    private readonly env: Env,
    private readonly ledger?: Ledger,
    accessTokenProvider?: AccessTokenProvider,
  ) {
    this.accessTokenProvider = accessTokenProvider;
  }

  storedToken(): StoredToken | undefined {
    return loadToken(resolveProjectPath(this.env.YOUTUBE_TOKEN_FILE));
  }

  private provider(): AccessTokenProvider {
    if (this.accessTokenProvider) return this.accessTokenProvider;
    const cfg = readOAuthClientFile(resolveProjectPath(this.env.YOUTUBE_OAUTH_CLIENT_FILE));
    const token = this.storedToken();
    if (!token) throw new MissingConfigError([`refresh token (${this.env.YOUTUBE_TOKEN_FILE}) — выполните npm run youtube:auth`]);
    registerSecret(token.refresh_token);
    const client = new OAuth2Client({ clientId: cfg.clientId, clientSecret: cfg.clientSecret });
    client.setCredentials({ refresh_token: token.refresh_token });
    this.accessTokenProvider = async () => {
      try {
        const { token: at } = await client.getAccessToken();
        if (!at) throw new Error('пустой access token');
        registerSecret(at);
        return at;
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (msg.includes('invalid_grant')) {
          throw new CfError(
            'refresh token недействителен (истёк или отозван; в режиме Testing живёт ~7 дней). Выполните npm run youtube:auth',
            'YOUTUBE_INVALID_GRANT',
          );
        }
        throw new CfError(`не удалось обновить access token: ${msg}`, 'YOUTUBE_TOKEN_REFRESH');
      }
    };
    return this.accessTokenProvider;
  }

  private async get<T>(url: string, label: string): Promise<T> {
    const at = await this.provider()();
    const res = await httpJson<T>({
      url,
      headers: { Authorization: `Bearer ${at}` },
      timeoutMs: this.env.HTTP_TIMEOUT_MS,
      label,
    });
    this.ledger?.record({ provider: 'youtube', operation: label, status: 'ok', paid: false, estimatedCostRub: 0 });
    return res.data;
  }

  /** channels.list?mine=true — 1 единица квоты. */
  async getAuthorizedChannels(): Promise<ChannelInfo[]> {
    const data = await this.get<{ items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string } }> }>(
      'https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true',
      'youtube.channels.list',
    );
    return (data.items ?? []).map((i) => ({ id: i.id, title: i.snippet?.title, customUrl: i.snippet?.customUrl }));
  }

  /** Проверяет, что токен принадлежит целевому каналу. Обязательна перед любой записью. */
  async verifyChannel(): Promise<ChannelInfo> {
    const channels = await this.getAuthorizedChannels();
    const match = channels.find((c) => c.id === this.env.YOUTUBE_CHANNEL_ID);
    assertChannelMatch(this.env.YOUTUBE_CHANNEL_ID, match?.id ?? channels[0]?.id);
    this.verifiedChannelId = match!.id;
    return match!;
  }

  /** Сводка аналитики за период (только чтение). */
  async getAnalyticsSummary(startDate: string, endDate: string): Promise<{ headers: string[]; rows: unknown[][] }> {
    const q = new URLSearchParams({
      ids: 'channel==MINE',
      startDate,
      endDate,
      metrics: 'views,estimatedMinutesWatched,subscribersGained',
    });
    const data = await this.get<{ columnHeaders?: Array<{ name: string }>; rows?: unknown[][] }>(
      `https://youtubeanalytics.googleapis.com/v2/reports?${q}`,
      'youtube.analytics.reports',
    );
    return { headers: (data.columnHeaders ?? []).map((h) => h.name), rows: data.rows ?? [] };
  }

  /** Защита записи: канал + политика публикации. */
  assertWriteAllowed(req: Omit<PublishRequest, 'platform'>): void {
    assertChannelMatch(this.env.YOUTUBE_CHANNEL_ID, this.verifiedChannelId);
    assertPublishingAllowed(this.env, { ...req, platform: 'youtube' });
  }

  /** Загрузка видео. На CF-01 всегда отклоняется. */
  async uploadVideo(req: Omit<PublishRequest, 'platform'>): Promise<never> {
    await this.verifyChannel();
    this.assertWriteAllowed(req);
    throw new PublishingDisabledError('загрузка YouTube не реализована на этапе CF-01');
  }

  async check(): Promise<CheckResult> {
    const name = 'YouTube Data/Analytics API';
    const details: string[] = [];
    if (!isValidChannelId(this.env.YOUTUBE_CHANNEL_ID)) {
      return result(name, 'FAIL', 'offline', `YOUTUBE_CHANNEL_ID имеет неверный формат: ${this.env.YOUTUBE_CHANNEL_ID}`);
    }
    let token: StoredToken | undefined;
    try {
      readOAuthClientFile(resolveProjectPath(this.env.YOUTUBE_OAUTH_CLIENT_FILE));
      token = this.storedToken();
    } catch (e) {
      return result(name, 'NOT_CONFIGURED', 'offline', (e as Error).message);
    }
    if (!token && !this.accessTokenProvider) {
      return result(name, 'NOT_CONFIGURED', 'offline', 'OAuth JSON найден, но авторизация не выполнена — npm run youtube:auth');
    }
    let status: CheckResult['status'] = 'OK';
    if (token) {
      const age = tokenAgeDays(token);
      details.push(`refresh token получен ${age.toFixed(1)} дн. назад для канала ${token.channelId}`);
      if (token.testingMode && age > TESTING_MODE_REFRESH_TTL_DAYS - 1) {
        status = 'WARN';
        details.push(`режим Testing: токен скоро истечёт (~${TESTING_MODE_REFRESH_TTL_DAYS} дн.) — повторите npm run youtube:auth`);
      }
    }
    try {
      const ch = await this.verifyChannel();
      details.push(`канал подтверждён: ${ch.title ?? '?'} (${ch.id})`);
    } catch (e) {
      return result(name, 'FAIL', 'real', (e as Error).message, details);
    }
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 28 * 86_400_000);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const a = await this.getAnalyticsSummary(fmt(start), fmt(end));
      details.push(`Analytics (28 дн.): ${a.headers.join(', ')} = ${JSON.stringify(a.rows[0] ?? [])}`);
    } catch (e) {
      status = 'WARN';
      details.push(`Analytics API: ${(e as Error).message}`);
    }
    details.push('загрузка видео: запрещена на CF-01');
    return result(name, status, 'real', 'токен обновлён, канал совпадает с целевым', details);
  }
}
