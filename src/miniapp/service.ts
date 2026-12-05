import { reviewState, reviewStatus, videoReviewBlock } from '../qc/gate.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AutopilotController } from '../autopilot/controller.js';
import type { KnowledgeBase } from '../autopilot/kb.js';
import { reserveStats } from '../generator/reserve.js';
import { PILLAR_LABEL } from '../autopilot/types.js';
import type { Env } from '../config/env.js';
import type { Ledger } from '../core/ledger.js';
import { PLATFORM_LABEL } from '../publish/queue.js';
import type { BotStore } from '../bot/store.js';
import { GENNADY_LOOKS, LOOK_VARIANTS, type LookId } from '../video/characters/specs.js';

/**
 * Данные и действия Mini App (CF-05.2). Это тонкий слой над существующим состоянием (BotStore), базой знаний, журналом
 * бюджета и AutopilotController: второго конвейера нет, платных операций «в обход» кнопки согласования нет.
 */

export interface MiniAppDeps {
  env: Env;
  store: BotStore;
  ledger: Ledger;
  kb: KnowledgeBase;
  autopilot: AutopilotController;
  now?: () => Date;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const MEDIA_TTL_SEC = 3600;

export class MiniAppService {
  private readonly now: () => Date;
  constructor(private readonly d: MiniAppDeps) {
    this.now = d.now ?? (() => new Date());
  }

  // ---- подписанные ссылки на видео (тег <video> не умеет отправлять заголовки)

  private mediaKey(): Buffer {
    return createHmac('sha256', this.d.env.TELEGRAM_BOT_TOKEN ?? 'no-token').update('cf-miniapp-media-v1').digest();
  }
  mediaSig(projectId: string, exp: number): string {
    return createHmac('sha256', this.mediaKey()).update(`${projectId}.${exp}`).digest('hex');
  }
  mediaValid(projectId: string, exp: number, sig: string): boolean {
    if (!Number.isFinite(exp) || exp * 1000 < this.now().getTime() || !/^[0-9a-f]{64}$/.test(sig)) return false;
    return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(this.mediaSig(projectId, exp), 'hex'));
  }
  videoFile(projectId: string): string | undefined {
    const p = this.d.store.snapshot().projects[projectId];
    if (!p?.video || p.demo || p.supersededAt || (p.status !== 'rendered' && p.status !== 'video_approved') || videoReviewBlock(p.video)) return undefined;
    return p.video.file;
  }

  // ---- главная

  home() {
    const st = this.d.store.snapshot();
    const ap = this.d.autopilot;
    const run = ap.currentRun(st);
    const sp = this.d.ledger.summary(this.now());
    const items = run ? Object.values(run.items).map((item) => item.state === 'ready' && videoReviewBlock(st.projects[item.projectId]?.video)
      ? { ...item, state: 'blocked' as const }
      : item) : [];
    const pubs = Object.values(st.publications ?? {});
    const videos = Object.values(st.projects).filter((p) => p.autopilot && p.video);
    return {
      run: run
        ? { id: run.id, token: run.token, status: run.status, stage: run.stage, statusLine: ap.statusLine(run, st), count: run.count, ready: items.filter((i) => i.state === 'ready').length, blocked: items.filter((i) => i.state === 'blocked' || i.state === 'failed').length, items: items.map((i) => ({ title: i.title, state: i.state })), spentRub: round2(ap.runSpent(st, run)), ceilingRub: run.budget.totalRub, expectedRub: run.budget.expectedRub ?? run.budget.totalRub, limitations: run.limitations.slice(-4), active: ['running', 'interrupted', 'waiting_budget'].includes(run.status) }
        : undefined,
      videosPerRun: ap.videosPerRun(),
      spend: { todayRub: round2(sp.today), monthRub: round2(sp.month), dailyLimitRub: this.d.env.BUDGET_DAILY_RUB, monthlyLimitRub: this.d.env.BUDGET_MONTHLY_RUB, perOperationLimitRub: this.d.env.BUDGET_PER_OPERATION_RUB },
      totals: { ready: videos.filter((p) => !p.autopilot!.blocked && !videoReviewBlock(p.video)).length, published: pubs.filter((p) => p.status === 'published').length },
      publishingEnabled: this.d.env.PUBLISHING_ENABLED,
    };
  }

  // ---- запуск: два шага — смета и подтверждение; платное только после confirm

  async offer() {
    const o = await this.d.autopilot.createOffer();
    if (o.kind === 'active') return { kind: 'active' as const, status: o.status };
    if (o.kind === 'unknown') return { kind: 'unknown' as const, unknown: o.unknown };
    if (o.kind === 'blocked') return { kind: 'blocked' as const, reason: o.block, expectedRub: o.forecast.budget.expectedRub, ceilingRub: o.forecast.budget.totalRub };
    const b = o.forecast.budget;
    return { kind: 'ok' as const, runId: o.run.id, token: o.run.token, videos: o.run.count, lines: o.forecast.lines.map((l) => ({ label: l.label, rub: round2(l.rub) })), expectedRub: b.expectedRub ?? b.totalRub, reworkReserveRub: b.reworkReserveRub, ceilingRub: b.totalRub, spentTodayRub: round2(o.spentToday), dailyLimitRub: this.d.env.BUDGET_DAILY_RUB };
  }
  confirm(runId: string, token: string, op: 'go' | 'no') {
    return this.d.autopilot.decide(runId, token, op);
  }
  stop(runId: string, token: string) {
    return this.d.autopilot.stopRun(runId, token);
  }

  // ---- контент

  content() {
    const st = this.d.store.snapshot();
    const kb = this.d.kb.read();
    const exp = this.now().getTime() / 1000 + MEDIA_TTL_SEC;
    const videos = Object.values(st.projects)
      .filter((p) => p.autopilot && !p.demo)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30)
      .map((p) => {
        const v = p.versions.find((x) => x.v === (p.approvedVersion ?? p.currentVersion)) ?? p.versions.at(-1)!;
        const e = v?.episode as { scenes?: { narration?: string; text?: string }[] } | undefined;
        const a = p.autopilot!;
        return {
          id: p.id,
          title: p.title,
          status: p.status,
          hasVideo: !!p.video,
          durationSec: p.video?.durationSec,
          media: p.video && !p.supersededAt && (p.status === 'rendered' || p.status === 'video_approved') && !videoReviewBlock(p.video) ? `/app/media/${p.id}?exp=${Math.floor(exp)}&sig=${this.mediaSig(p.id, Math.floor(exp))}` : undefined,
          blocked: p.video ? videoReviewBlock(p.video) ?? a.blocked?.reason : undefined,
          review: p.video ? reviewState(p.video) : undefined,
          approvalStatus: reviewStatus(p.video),
          captions: { youtube: a.captions.youtube, instagram: a.captions.instagram },
          script: (e?.scenes ?? []).map((s) => s.narration ?? s.text ?? '').filter(Boolean).slice(0, 12),
          qc: p.video?.qc ? { verdict: p.video.qc.verdict, score: p.video.qc.score, critical: p.video.qc.critical, major: p.video.qc.major, minor: p.video.qc.minor, notRun: p.video.qc.notRun } : undefined,
        };
      });
    const rs = reserveStats(kb);
    return {
      videos,
      reserve: { ...rs, byPillar: Object.entries(rs.byPillar).map(([k, n]) => ({ pillar: PILLAR_LABEL[k as keyof typeof PILLAR_LABEL], unused: n })) },
      history: (kb.reserveHistory ?? []).slice(-30).reverse().map((h) => ({ at: h.at, event: h.event, title: kb.topics[h.topicId]?.title ?? h.note ?? h.topicId, angle: h.angle })),
    };
  }

  // ---- аналитика (только то, что вернули площадки; нет данных — так и сказано)

  analytics() {
    const st = this.d.store.snapshot();
    const pubs = Object.values(st.publications ?? {});
    const per: Record<string, { platform: string; published: number; views: number; likes: number; comments: number; hasStats: boolean }> = {};
    for (const p of pubs) {
      const row = (per[p.platform] ??= { platform: PLATFORM_LABEL[p.platform], published: 0, views: 0, likes: 0, comments: 0, hasStats: false });
      if (p.status === 'published') row.published++;
      const pts = Object.values(p.stats ?? {});
      const last = pts.at(-1);
      if (last) {
        row.hasStats = true;
        row.views += last.metrics.views ?? 0;
        row.likes += last.metrics.likes ?? 0;
        row.comments += last.metrics.comments ?? 0;
      }
    }
    const runs = Object.values(st.autopilot?.runs ?? {}).filter((r) => ['done', 'stopped', 'failed'].includes(r.status));
    const cost = runs.map((r) => {
      const ready = Object.values(r.items).filter((i) => i.state === 'ready').length;
      const spent = this.d.autopilot.runSpent(st, r);
      return { id: r.id, spentRub: round2(spent), ready, perVideoRub: ready ? round2(spent / ready) : undefined };
    });
    const sum = (k: 'views' | 'likes' | 'comments') => Object.values(per).reduce((a, r) => a + r[k], 0);
    const views = sum('views');
    return {
      platforms: Object.values(per),
      totals: { views, likes: sum('likes'), comments: sum('comments'), engagementPct: views ? round2(((sum('likes') + sum('comments')) / views) * 100) : undefined },
      cost,
      conversions: { available: false, note: 'Переходы и продажи не показываются: подтверждённого источника данных (ChatPlace, продажи) к системе не подключено.' },
      noData: pubs.length === 0 ? 'Публикаций ещё нет (публикация выключена) — статистики площадок нет.' : undefined,
    };
  }

  // ---- настройки: только безопасные; лимиты и ключи здесь не меняются

  settings() {
    const e = this.d.env;
    const st = this.d.store.snapshot();
    const strategy = this.d.kb.read().strategy;
    return {
      videosPerRun: this.d.autopilot.videosPerRun(),
      scheduleTime: this.d.autopilot.scheduleTime(),
      strategy: { version: strategy.version, weights: strategy.categoryWeights },
      look: { id: st.look?.id ?? 'classic', options: GENNADY_LOOKS.map((id) => ({ id, label: LOOK_VARIANTS[id].title })) },
      voice: { provider: 'Yandex SpeechKit', voice: e.YANDEX_TTS_VOICE },
      integrations: [
        { name: 'OpenAI', on: !!e.OPENAI_API_KEY },
        { name: 'Tavily', on: !!e.TAVILY_API_KEY },
        { name: 'SpeechKit', on: !!e.YANDEX_SPEECHKIT_API_KEY },
        { name: 'Telegram', on: !!e.TELEGRAM_BOT_TOKEN },
        { name: 'YouTube', on: !!(e.YOUTUBE_OAUTH_CLIENT_ID || e.YOUTUBE_TOKEN_FILE) },
        { name: 'Instagram', on: !!e.INSTAGRAM_ACCESS_TOKEN },
        { name: 'Trendsee (доп. модуль)', on: e.TRENDSEE_ENABLED },
      ],
      limits: { perOperationRub: e.BUDGET_PER_OPERATION_RUB, dailyRub: e.BUDGET_DAILY_RUB, monthlyRub: e.BUDGET_MONTHLY_RUB, editable: false },
      publishing: { enabled: e.PUBLISHING_ENABLED, approval: 'manual', note: 'Публикации выключены флагами окружения; при включении каждая публикация требует кнопки владельца.' },
    };
  }

  async saveSettings(patch: { videosPerRun?: unknown; scheduleTime?: unknown; look?: unknown }): Promise<{ ok: true } | { error: string }> {
    const videos = patch.videosPerRun;
    if (videos !== undefined && (!Number.isInteger(videos) || (videos as number) < 1 || (videos as number) > 10)) return { error: 'Роликов в цикле: целое число от 1 до 10' };
    const time = patch.scheduleTime;
    if (time !== undefined && (typeof time !== 'string' || !(time === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(time)))) return { error: 'Расписание: ЧЧ:ММ или пусто' };
    const look = patch.look;
    if (look !== undefined && !GENNADY_LOOKS.includes(look as LookId)) return { error: 'Неизвестный образ персонажа' };
    await this.d.store.tx((s) => {
      const a = (s.autopilot ??= { seq: 0, runs: {} });
      const cur = (a.settings ??= {});
      if (videos !== undefined) cur.videos = videos as number;
      if (time !== undefined) cur.scheduleTime = time as string;
      if (look !== undefined) s.look = { id: look as LookId, at: this.now().toISOString() };
    });
    return { ok: true };
  }
}
