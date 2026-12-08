import type { ScriptQueue } from '../queue/queue.js';
import { QUEUE_STATUS_LABEL } from '../queue/types.js';
import { reviewState, reviewStatus, videoReviewBlock } from '../qc/gate.js';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { sha256File } from '../bot/compare.js';
import { resolveProjectPath } from '../config/env.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AutopilotController } from '../autopilot/controller.js';
import type { KnowledgeBase } from '../autopilot/kb.js';
import type { PublishDesk } from '../publish/queue.js';
import type { FunnelService } from '../funnel/service.js';
import { AUTONOMY_LABEL, AUTONOMY_MODES } from '../autopilot/autonomy.js';
import { PLATFORM_DAILY_CAP } from '../publish/autoPolicy.js';
import { zoned } from '../editorial/schedule.js';
import { volumeUsage } from '../editorial/volume.js';
import { storageReport } from '../ops/storage.js';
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
  /** CF-06.5/06.6: стол публикаций (политика автопубликации, очередь). */
  publish?: PublishDesk;
  /** CF-06.7: воронка. */
  funnel?: FunnelService;
  /** CF-07: очередь внешних сценариев. */
  queue?: ScriptQueue;
  /** CF-07.2: повторная ИИ-проверка готового MP4 и выдача заблокированного видео владельцу на просмотр. */
  recheck?: (projectId: string) => Promise<{ ok: true } | { error: string }>;
  sendForReview?: (projectId: string) => Promise<{ ok?: true; error?: string }>;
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

  /**
   * CF-07.3.1: файл для скачивания. Идентификатор — только проект вида pNN; файл обязан лежать внутри каталога данных
   * (realpath, без выхода по `..` и симлинкам) и совпадать по sha256 с хешем видео, записанным при сборке/утверждении.
   */
  async downloadTarget(projectId: string): Promise<{ file: string; sha256: string } | { error: string; status: number }> {
    if (!/^p\d{1,6}$/.test(projectId)) return { error: 'NOT_FOUND', status: 404 };
    const p = this.d.store.snapshot().projects[projectId];
    if (!p?.video || p.demo) return { error: 'NOT_FOUND', status: 404 };
    const abs = resolveProjectPath(p.video.file);
    if (!existsSync(abs)) return { error: 'NOT_FOUND', status: 404 };
    const root = realpathSync(path.resolve(this.d.env.CF_DATA_DIR));
    const real = realpathSync(abs);
    if (real !== root && !real.startsWith(root + path.sep)) return { error: 'FORBIDDEN_PATH', status: 403 };
    const expected = p.approvedVideoSha256 && p.approvedVideoSha256 === p.video.sha256 ? p.approvedVideoSha256 : p.video.sha256;
    if ((await sha256File(real)) !== expected) return { error: 'HASH_MISMATCH', status: 409 };
    return { file: real, sha256: expected };
  }
  /** Защищённая ссылка на скачивание (живёт 10 минут; выдаётся только после проверки initData владельца). */
  downloadLink(projectId: string): { url: string; name: string } | { error: string } {
    const p = this.d.store.snapshot().projects[projectId];
    if (!p?.video || p.demo) return { error: 'У ролика нет готового видео' };
    const exp = Math.floor(this.now().getTime() / 1000) + 600;
    return { url: `/app/media/${encodeURIComponent(projectId)}?exp=${exp}&sig=${this.mediaSig(`${projectId}:dl`, exp)}&dl=1`, name: `${projectId}.mp4` };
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
      scripts: this.scriptsHome(),
      autonomy: this.autonomyView(),
      spend: { todayRub: round2(sp.today), monthRub: round2(sp.month), dailyLimitRub: this.d.env.BUDGET_DAILY_RUB, monthlyLimitRub: this.d.env.BUDGET_MONTHLY_RUB, perOperationLimitRub: this.d.env.BUDGET_PER_OPERATION_RUB },
      totals: { ready: videos.filter((p) => !p.autopilot!.blocked && !videoReviewBlock(p.video)).length, published: pubs.filter((p) => p.status === 'published').length },
      publishingEnabled: this.d.env.PUBLISHING_ENABLED,
    };
  }

  // ---- CF-07: очередь сценариев

  private get sq(): ScriptQueue {
    if (!this.d.queue) throw Object.assign(new Error('очередь сценариев не подключена'), { status: 503 });
    return this.d.queue;
  }

  scriptsHome() {
    const q = this.d.queue;
    if (!q) return undefined;
    const c = q.counts();
    const perDay = this.d.autopilot.videosPerRun();
    const st = this.d.store.snapshot();
    const run = this.d.autopilot.currentRun(st);
    const produced = Object.values(st.projects).filter((p) => p.autopilot && p.video && !p.demo).length;
    const batch = run?.count ?? 0;
    const done = run ? Object.values(run.items).filter((i) => i.state === 'ready').length : 0;
    return {
      mode: this.d.env.CONTENT_SOURCE,
      inQueue: c.ready_to_produce + c.imported,
      inProduction: c.producing + c.checking + c.reworking,
      blocked: c.blocked,
      done: c.done,
      published: c.published,
      daysOfContent: q.daysOfContent(perDay),
      perDay,
      produced,
      progress: run ? { done, total: batch, percent: batch ? Math.round((done / batch) * 100) : 0 } : undefined,
      next: this.nextRun(),
      counts: c,
    };
  }

  scriptsContent() {
    const q = this.d.queue;
    if (!q) return undefined;
    const list = q.list().map((i) => ({
      id: i.id,
      title: i.title,
      format: i.format,
      status: i.view,
      statusLabel: QUEUE_STATUS_LABEL[i.view],
      removed: i.removed,
      words: i.words,
      durationSec: i.durationSec,
      order: i.order,
      batchId: i.batchId,
      importedAt: i.importedAt,
      projectId: i.projectId,
      qc: i.qc,
      blockedReason: i.blockedReason,
      repairs: i.repairs.length,
      warnings: i.warnings.length,
      history: i.history.slice(-8),
    }));
    const st = this.d.store.snapshot();
    const itemsOut = list.map((i) => ({ ...i, qcIssues: i.projectId ? this.qcIssues(st.projects[i.projectId]?.video?.qc?.reportFile) : undefined, reworks: i.projectId ? st.projects[i.projectId]?.autopilot?.reworks ?? 0 : 0 }));
    return {
      items: itemsOut,
      counts: q.counts(),
      rejections: (st.scriptQueue?.rejections ?? []).slice(-30).reverse(),
      batches: Object.values(st.scriptQueue?.batches ?? {}).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10),
    };
  }

  /** Замечания QC: сцена/таймкод, дефект, инструкция по исправлению (первые 8, критические — первыми). */
  private qcIssues(file?: string): { at?: number; severity: string; problem: string; fix: string }[] | undefined {
    if (!file || !existsSync(file)) return undefined;
    try {
      const r = JSON.parse(readFileSync(file, 'utf8')) as { issues?: { at?: number; severity: string; problem: string; fix: string }[] };
      const rank: Record<string, number> = { critical: 0, major: 1, minor: 2 };
      return (r.issues ?? []).sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3)).slice(0, 8).map((i) => ({ ...(i.at !== undefined ? { at: i.at } : {}), severity: i.severity, problem: i.problem, fix: i.fix }));
    } catch {
      return undefined;
    }
  }

  scriptPreview(id: string) {
    return this.sq.preview(id) ?? { error: 'Сценарий не найден' };
  }
  importScripts(raw: string, fileName?: string) {
    return this.sq.importRaw(raw, 'miniapp', fileName);
  }
  async scriptAction(b: Record<string, unknown>): Promise<unknown> {
    const id = typeof b.id === 'string' ? b.id : '';
    switch (b.op) {
      case 'up':
      case 'down':
      case 'top':
        return this.sq.move(id, b.op);
      case 'remove':
        return this.sq.setRemoved(id, true);
      case 'restore':
        return this.sq.setRemoved(id, false);
      case 'unblock':
        return this.sq.unblock(id);
      case 'rebuild': {
        const pid = this.sq.get(id)?.projectId;
        return pid ? this.d.autopilot.rebuild(pid) : { error: 'У сценария нет собранного проекта' };
      }
      case 'recheck': {
        const pid = this.sq.get(id)?.projectId;
        return pid && this.d.recheck ? this.d.recheck(pid) : { error: 'У сценария нет собранного видео' };
      }
      case 'repair': {
        const pid = this.sq.get(id)?.projectId;
        if (!pid) return { error: 'У сценария нет собранного видео' };
        const f = this.d.autopilot.repairForecast(pid);
        if ('error' in f) return f;
        if (b.approve !== true) return { needsApproval: true, rub: f.rub, editorRub: f.editorRub, qcRub: f.qcRub, scenes: f.scenes, remarks: f.remarks };
        return this.d.autopilot.repair(pid, { approvedRub: f.rub });
      }
      case 'review': {
        const pid = this.sq.get(id)?.projectId;
        return pid && this.d.sendForReview ? this.d.sendForReview(pid) : { error: 'У сценария нет собранного видео' };
      }
      case 'title':
        return this.sq.setTitle(id, String(b.title ?? ''));
      case 'replace':
        return this.sq.replace(id, b.script);
      default:
        return { error: 'Неизвестное действие' };
    }
  }

  // ---- запуск: два шага — смета и подтверждение; платное только после confirm

  async offer(count?: number, ids?: string[]) {
    const o = await this.d.autopilot.createOffer(count, ids);
    if (o.kind === 'active') return { kind: 'active' as const, status: o.status };
    if (o.kind === 'empty') return { kind: 'empty' as const, message: o.message };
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
      scripts: this.scriptsContent(),
      queue: this.queue(),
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
    const sum = (k: 'views' | 'likes' | 'comments') => Object.values(per).reduce((a, r) => a + r[k], 0);
    const views = sum('views');
    return {
      platforms: Object.values(per),
      totals: { views, likes: sum('likes'), comments: sum('comments'), engagementPct: views ? round2(((sum('likes') + sum('comments')) / views) * 100) : undefined },
      funnel: this.funnel(),
      chatplace: this.chatplaceStatus(),
      noData: pubs.length === 0 ? 'Публикаций ещё нет (публикация выключена) — статистики площадок нет.' : undefined,
    };
  }

  // ---- CF-06.6/06.7: автономность, очередь, расходы, воронка

  private nextRun(): { date: string; at: string; label: string } | undefined {
    const a = this.d.autopilot.autonomy();
    if (!a.enabled || a.mode === 'manual') return undefined;
    const at = this.d.autopilot.scheduleTime() || '09:00';
    const z = zoned(this.now(), this.d.env.EDITORIAL_TIMEZONE);
    const doneToday = this.d.store.snapshot().autopilot?.lastScheduledDate === z.date || z.hhmm >= at;
    const base = new Date(this.now().getTime() + (doneToday ? 86_400_000 : 0));
    const date = zoned(base, this.d.env.EDITORIAL_TIMEZONE).date;
    return { date, at, label: `${date} ${at} МСК` };
  }

  autonomyView() {
    const a = this.d.autopilot.autonomy();
    const vol = volumeUsage(this.d.env.CF_DATA_DIR);
    return {
      mode: a.mode,
      modeLabel: AUTONOMY_LABEL[a.mode],
      enabled: a.enabled && a.mode !== 'manual',
      next: this.nextRun(),
      approval: a.approval ? { at: a.approval.at, videos: a.approval.videos, maxRunRub: a.approval.maxRunRub, policyVersion: a.approval.policyVersion } : undefined,
      last: a.last,
      skipped: a.skipped.slice(-5),
      stoppedAt: a.stoppedAt,
      disk: vol ? { freeMb: vol.freeMb, usedPercent: vol.usedPercent, minFreeMb: this.d.env.AUTONOMY_MIN_FREE_MB } : undefined,
    };
  }

  /** Включение режима автономности (владелец, один раз): согласие, число роликов и потолок цикла. */
  async saveAutonomy(by: number, b: Record<string, unknown>) {
    return this.d.autopilot.activateAutonomy(by, { mode: b.mode, videos: b.videos, maxRunRub: b.maxRunRub, ack: b.ack });
  }
  emergencyStop() {
    return this.d.autopilot.emergencyStop();
  }

  /** Политика автопубликации — отдельное явное решение; публикации по-прежнему требуют флагов окружения и приёмки. */
  async savePublishPolicy(by: number, b: Record<string, unknown>) {
    if (!this.d.publish) return { error: 'Публикации недоступны' };
    if (b.revoke === true) {
      await this.d.publish.revokePolicy();
      return { ok: true as const };
    }
    return this.d.publish.approvePolicy(by, { platforms: b.platforms, testMode: b.testMode, maxPerDay: b.maxPerDay, minScore: b.minScore, ack: b.ack });
  }

  publishPolicyView() {
    const p = this.d.store.snapshot().autoPublishPolicy;
    const e = this.d.env;
    return {
      approved: !!p?.approved,
      policy: p?.approved ? { platforms: p.platforms.map((x) => PLATFORM_LABEL[x]), testMode: p.testMode, maxPerDay: p.maxPerDay, minScore: p.minScore, approvedAt: p.approvedAt } : undefined,
      caps: { youtube: PLATFORM_DAILY_CAP.youtube, instagram: PLATFORM_DAILY_CAP.instagram },
      envFlags: { publishing: e.PUBLISHING_ENABLED, youtube: e.YOUTUBE_UPLOAD_ENABLED, instagram: e.INSTAGRAM_PUBLISH_ENABLED },
    };
  }

  /** Очередь публикаций и причины ошибок. */
  queue() {
    const st = this.d.store.snapshot();
    return Object.values(st.publications ?? {})
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
      .slice(0, 30)
      .map((p) => ({ id: p.id, title: p.title, platform: PLATFORM_LABEL[p.platform], status: p.status, scheduledAt: p.scheduledAt, url: p.url, error: p.error, basis: st.projects[p.projectId]?.autopilot?.autoAdmission ? 'автодопуск по политике' : 'одобрено владельцем' }));
  }

  /** Расходы — отдельный раздел: лимиты, циклы, себестоимость ролика. */
  /** CF-06.8: аудит диска (только чтение). */
  storage() {
    return storageReport({ dataDir: this.d.env.CF_DATA_DIR, usage: volumeUsage(this.d.env.CF_DATA_DIR), minFreeMb: this.d.env.AUTONOMY_MIN_FREE_MB, assumeVideoMb: 8, now: this.now() });
  }

  costs() {
    const st = this.d.store.snapshot();
    const sp = this.d.ledger.summary(this.now());
    const runs = Object.values(st.autopilot?.runs ?? {})
      .filter((r) => ['done', 'stopped', 'failed'].includes(r.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20)
      .map((r) => {
        const ready = Object.values(r.items).filter((i) => i.state === 'ready').length;
        const spent = this.d.autopilot.runSpent(st, r);
        return { id: r.id, date: r.createdAt.slice(0, 10), spentRub: round2(spent), ceilingRub: r.budget.totalRub, ready, perVideoRub: ready ? round2(spent / ready) : undefined };
      });
    const totalReady = runs.reduce((a, r) => a + r.ready, 0);
    const totalSpent = runs.reduce((a, r) => a + r.spentRub, 0);
    return {
      limits: { todayRub: round2(sp.today), dailyRub: this.d.env.BUDGET_DAILY_RUB, monthRub: round2(sp.month), monthlyRub: this.d.env.BUDGET_MONTHLY_RUB, perOperationRub: this.d.env.BUDGET_PER_OPERATION_RUB },
      runs,
      avgPerVideoRub: totalReady ? round2(totalSpent / totalReady) : undefined,
      targetPerVideoRub: 20,
    };
  }

  private funnel() {
    const st = this.d.store.snapshot();
    const labels = {
      video: (id: string) => st.projects[id]?.title ?? id,
      rubric: (id: string) => id,
    };
    return this.d.funnel?.report(labels);
  }

  /** «КАК»-призыв (ChatPlace) — только на площадках с проверенной доставкой материала. */
  private chatplaceStatus() {
    const confirmed = (this.d.env.CHATPLACE_CONFIRMED_PLATFORMS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    return {
      platforms: (['youtube', 'instagram'] as const).map((p) => ({ platform: PLATFORM_LABEL[p], verified: confirmed.includes(p) })),
      note: confirmed.length ? 'Призыв «КАК» используется только на площадках с проверенной доставкой.' : 'Доставка материала через ChatPlace ни на одной площадке не подтверждена — призыв «КАК» не используется (CTA ведёт в профиль).',
    };
  }

  // ---- настройки: только безопасные; лимиты и ключи здесь не меняются

  settings() {
    const e = this.d.env;
    const st = this.d.store.snapshot();
    const strategy = this.d.kb.read().strategy;
    return {
      autonomy: { ...this.autonomyView(), modes: AUTONOMY_MODES.map((m) => ({ id: m, label: AUTONOMY_LABEL[m] })) },
      publishPolicy: this.publishPolicyView(),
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
