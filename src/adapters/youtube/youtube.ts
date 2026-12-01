import { OAuth2Client } from 'google-auth-library';
import { type Env, resolveProjectPath } from '../../config/env.js';
import { CfError, MissingConfigError, PublishingDisabledError } from '../../core/errors.js';
import { httpJson } from '../../core/http.js';
import type { Ledger } from '../../core/ledger.js';
import { assertPublishingAllowed, type PublishRequest } from '../../core/publishing.js';
import { registerSecret } from '../../core/redact.js';
import { errorResult } from '../diagnostics.js';
import { type CheckResult, result } from '../types.js';
import { assertChannelMatch, isValidChannelId } from './channelGuard.js';
import { resolveOAuthClient } from './oauthClient.js';
import { loadToken, type StoredToken, tokenExpiryInfo, tokenStoreOptions } from './tokenStore.js';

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
    return loadToken(resolveProjectPath(this.env.YOUTUBE_TOKEN_FILE), tokenStoreOptions(this.env));
  }

  private provider(): AccessTokenProvider {
    if (this.accessTokenProvider) return this.accessTokenProvider;
    const cfg = resolveOAuthClient(this.env, resolveProjectPath);
    const token = this.storedToken();
    if (!token) throw new MissingConfigError(['refresh token YouTube — выполните авторизацию владельца']);
    if (token.oauthMode && token.oauthMode !== cfg.mode) {
      throw new CfError(
        `токен выдан клиентом типа ${token.oauthMode}, а сейчас настроен ${cfg.mode}; повторите авторизацию`,
        'YOUTUBE_TOKEN_REFRESH',
      );
    }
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
            'Авторизация YouTube истекла или отозвана (в режиме Testing refresh token действует 7 дней). Повторите авторизацию владельца.',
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

  /** Access token владельца (обновляется по refresh token). Для загрузки и статистики (CF-04). */
  accessToken(): Promise<string> {
    return this.provider()();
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

  /** Офлайн-часть проверки: формат канала, клиент, наличие и срок токена. */
  private precheck(name: string): { stop?: CheckResult; details: string[]; warn: boolean } {
    const details: string[] = [];
    if (!isValidChannelId(this.env.YOUTUBE_CHANNEL_ID)) {
      return {
        stop: { ...result(name, 'FAIL', 'offline', `YOUTUBE_CHANNEL_ID имеет неверный формат`), code: 'CONFIG_INVALID', recommendation: 'Укажите YOUTUBE_CHANNEL_ID=UCg2ZExnaILzh-tX7nOXObKw.' },
        details,
        warn: false,
      };
    }
    if (this.accessTokenProvider) return { details, warn: false };
    let token: StoredToken | undefined;
    try {
      const c = resolveOAuthClient(this.env, resolveProjectPath);
      details.push(`OAuth-клиент: ${c.mode === 'web' ? 'Web application (сервер)' : 'Desktop app (локально)'}`);
      token = this.storedToken();
    } catch (e) {
      return { stop: errorResult(name, 'youtube', e, details), details, warn: false };
    }
    if (!token) {
      return {
        stop: {
          ...result(name, 'NOT_CONFIGURED', 'offline', 'OAuth-клиент настроен, авторизация владельца не выполнена', details),
          code: 'CONFIG_MISSING',
          recommendation: this.env.IS_RAILWAY
            ? 'Выполните авторизацию: railway ssh → npm run cf -- youtube:web-link, затем откройте ссылку в браузере.'
            : 'Выполните: npm run youtube:auth',
        },
        details,
        warn: false,
      };
    }
    const exp = tokenExpiryInfo(token);
    details.push(exp.message);
    if (exp.expired) {
      return {
        stop: { ...result(name, 'FAIL', 'offline', exp.message, details), code: 'TOKEN_EXPIRED', recommendation: 'Повторите авторизацию владельца YouTube.' },
        details,
        warn: false,
      };
    }
    return { details, warn: exp.renewSoon };
  }

  /** YouTube Data API: обновление токена + проверка целевого канала. */
  async check(): Promise<CheckResult> {
    const name = 'YouTube Data API';
    const pre = this.precheck(name);
    if (pre.stop) return pre.stop;
    try {
      const ch = await this.verifyChannel();
      pre.details.push(`канал подтверждён: ${ch.title ?? '?'} (${ch.id})`, `загрузка видео: ${this.env.YOUTUBE_UPLOAD_ENABLED && this.env.PUBLISHING_ENABLED ? 'флаги включены' : 'выключена флагами (PUBLISHING_ENABLED, YOUTUBE_UPLOAD_ENABLED)'}`);
      // CF-04: права токена (scope) — загрузка, чтение, аналитика
      try {
        const at = await this.provider()();
        const info = await httpJson<{ scope?: string }>({ url: `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(at)}`, timeoutMs: this.env.HTTP_TIMEOUT_MS, label: 'youtube.tokeninfo' });
        const scopes = new Set((info.data.scope ?? '').split(' '));
        for (const s of ['youtube.upload', 'youtube.readonly', 'yt-analytics.readonly']) pre.details.push(`${s}: ${scopes.has(`https://www.googleapis.com/auth/${s}`) ? 'есть' : 'НЕТ'}`);
      } catch (e) {
        pre.details.push(`права токена не прочитаны: ${(e as Error).message.slice(0, 120)}`);
      }
      return result(name, pre.warn ? 'WARN' : 'OK', 'real', 'токен обновлён, канал совпадает с целевым', pre.details);
    } catch (e) {
      return errorResult(name, 'youtube', e, pre.details);
    }
  }

  /** YouTube Analytics API: отчёт за 28 дней (только чтение). */
  async checkAnalytics(): Promise<CheckResult> {
    const name = 'YouTube Analytics API';
    const pre = this.precheck(name);
    if (pre.stop) return { ...pre.stop, integration: name };
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 28 * 86_400_000);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const a = await this.getAnalyticsSummary(fmt(start), fmt(end));
      pre.details.push(`28 дн.: ${a.headers.join(', ')} = ${JSON.stringify(a.rows[0] ?? [])}`);
      return result(name, pre.warn ? 'WARN' : 'OK', 'real', 'отчёт Analytics получен', pre.details);
    } catch (e) {
      return errorResult(name, 'youtube-analytics', e, pre.details);
    }
  }
}
