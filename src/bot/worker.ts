import { statSync } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { STAGE_LABEL, STAGE_ORDER, type RenderStage } from '../video/renderJob.js';
import type { RenderEvent, RenderOutcome } from '../video/renderRunner.js';
import { RenderFailure } from '../video/renderRunner.js';
import { compareWithReference, probeVideo, REFERENCE_ROOT, referenceFor, sha256File } from './compare.js';
import type { BotApp } from './handlers.js';
import { BotStore } from './store.js';
import { esc, type Messenger } from './telegram.js';
import { MAX_RENDER_ATTEMPTS, type Project, type RenderDiagnosis, type VideoInfo } from './types.js';

/**
 * Воркер очереди рендера (CF-03.1.1). Одна задача одновременно; сам рендер — в отдельном дочернем процессе
 * (renderRunner), сервер и бот остаются отзывчивыми.
 *
 *  - прогресс по этапам: подготовка → сборка → Chromium → кадры N/всего → кодирование → проверка → отправка;
 *  - диагностика в журнал Railway: кадры, скорость, время, память группы рендера и контейнера, задержка event loop;
 *  - ошибка рендера не повторяется автоматически: владелец получает причину и кнопку «Повторить рендер»;
 *  - готовое видео, которое не удалось отправить, хранится и отправляется повторно без перерендера.
 */

export type RenderFn = (args: { episode: EpisodeT; out: string; platform: string; workDir: string; onEvent: (e: RenderEvent) => void; signal: AbortSignal }) => Promise<RenderOutcome>;

export interface WorkerDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  app: BotApp;
  render: RenderFn;
  /** Чат владельца (личный чат = TELEGRAM_OWNER_ID). */
  ownerChatId: number;
  platform?: string;
  referenceRoot?: string;
  /** Минимальный интервал между обновлениями сообщения о прогрессе, мс. */
  progressIntervalMs?: number;
  /** Интервал диагностических строк в журнале, мс. */
  diagIntervalMs?: number;
  /** Паузы между попытками отправки готового видео, мс. */
  deliveryBackoffMs?: number[];
  log?: (l: string) => void;
}

const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const mbOf = (b?: number) => (b === undefined ? undefined : Math.round(b / 1048576));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Понятная владельцу причина ошибки рендера. */
export function explainFailure(e: unknown, frameTimeoutMs: number): { kind: string; reason: string } {
  if (e instanceof RenderFailure) {
    switch (e.kind) {
      case 'frame-timeout':
        return { kind: e.kind, reason: `Chromium не отрисовал кадр за ${Math.round(frameTimeoutMs / 1000)} с (тайм-аут кадра)` };
      case 'job-timeout':
        return { kind: e.kind, reason: 'превышено ограничение общего времени задачи' };
      case 'killed':
        return { kind: e.kind, reason: 'процесс рендера был принудительно завершён системой (возможна нехватка памяти)' };
      case 'crash':
        return { kind: e.kind, reason: 'Chromium аварийно завершился или потерял соединение' };
      case 'cancelled':
        return { kind: e.kind, reason: 'рендер отменён (остановка сервера)' };
      default:
        return { kind: e.kind, reason: e.message.slice(0, 200) };
    }
  }
  return { kind: 'error', reason: redact((e as Error)?.message ?? String(e)).slice(0, 200) };
}

class ProgressView {
  stage: RenderStage = 'prepare';
  done = new Set<RenderStage>();
  detail: Partial<Record<RenderStage, string>> = {};
  rendered = 0;
  total = 0;
  segment?: { index: number; count: number };
  memMb?: number;
  started = Date.now();
  framesStarted?: number;

  set(stage: RenderStage, detail?: string) {
    for (const s of STAGE_ORDER) {
      if (s === stage) break;
      this.done.add(s);
    }
    if (stage === 'frames' && this.framesStarted === undefined) this.framesStarted = Date.now();
    this.stage = stage;
    if (detail) this.detail[stage] = detail;
  }

  eta(): string {
    if (!this.framesStarted || this.rendered < 10 || !this.total) return '';
    const per = (Date.now() - this.framesStarted) / this.rendered;
    return ` · осталось ≈ ${Math.ceil((per * (this.total - this.rendered)) / 60000)} мин`;
  }

  text(head: string, failed?: string): string {
    const lines = [head];
    for (const s of STAGE_ORDER) {
      const mark = this.done.has(s) ? '✅' : s === this.stage ? (failed ? '❌' : '⏳') : '▫️';
      let label = STAGE_LABEL[s];
      if (s === 'frames' && (this.total || this.rendered)) {
        label += `: ${this.rendered} / ${this.total}${this.total ? ` (${Math.floor((this.rendered / this.total) * 100)}%)` : ''}`;
        if (this.segment && this.segment.count > 1) label += ` · сегмент ${this.segment.index}/${this.segment.count}`;
      }
      if (this.detail[s] && s !== 'frames') label += ` — ${this.detail[s]}`;
      lines.push(`${mark} ${esc(label)}`);
    }
    lines.push('', `Прошло ${fmtDur(Date.now() - this.started)}${this.eta()}${this.memMb ? ` · память рендера ${this.memMb} МБ` : ''}`);
    if (failed) lines.push('', failed);
    return lines.join('\n');
  }
}

export class RenderWorker {
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly log: (l: string) => void;
  private readonly abort = new AbortController();

  constructor(private readonly d: WorkerDeps) {
    this.log = d.log ?? (() => {});
  }

  /** Запустить обработку очереди, если она ещё не идёт. */
  wake(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Остановка: текущий рендер прерывается (группа процессов завершается), задача остаётся running → продолжится после перезапуска. */
  stop(): void {
    this.stopped = true;
    this.abort.abort();
  }

  /** Дождаться опустошения очереди (для тестов и скриптов). */
  async drain(): Promise<void> {
    while (this.running) await this.running;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const picked = await this.d.store.tx((s) => {
        const job = this.d.store.nextQueued(s, 'render');
        if (!job) return undefined;
        const p = s.projects[job.projectId];
        if (!p || p.status !== 'script_approved' || p.approvedHash !== job.scriptHash) {
          job.status = 'cancelled';
          job.finishedAt = this.d.store.nowIso();
          job.error = 'версия сценария больше не утверждена';
          this.d.store.event('job.cancelled', { jobId: job.id });
          return { skip: true as const };
        }
        job.status = 'running';
        job.attempts += 1;
        job.startedAt = this.d.store.nowIso();
        this.d.store.transition(p, 'rendering', `задача ${job.id}, запуск ${job.attempts}`);
        const ver = p.versions.find((v) => v.v === job.version)!;
        return { skip: false as const, jobId: job.id, projectId: p.id, title: p.title, version: job.version, hash: job.scriptHash, episode: ver.episode, templateId: p.templateId, attempt: job.attempts, restarts: job.restarts ?? 0 };
      });
      if (!picked) break;
      if (picked.skip) continue;
      await this.process(picked);
    }
    if (!this.stopped) await this.deliverPending();
  }

  private async process(j: { jobId: string; projectId: string; title: string; version: number; hash: string; episode: EpisodeT; templateId?: string; attempt: number; restarts: number }): Promise<void> {
    const chat = this.d.ownerChatId;
    const platform = this.d.platform ?? 'youtube';
    const out = path.join(this.d.store.videosDir, `${j.projectId}-v${j.version}-${j.hash.slice(0, 12)}-${platform}.mp4`);
    // рабочий каталог на Volume: готовые сегменты переживают перезапуск контейнера
    const workDir = path.join(this.d.store.dir, 'work', `${j.projectId}-${j.hash.slice(0, 12)}-${platform}`);
    const view = new ProgressView();
    const head = `⚙️ <b>Рендер «${esc(j.title)}»</b> v${j.version} · задача ${j.jobId}${j.restarts ? ` · продолжение после перезапуска (${j.restarts})` : ''}`;
    const interval = this.d.progressIntervalMs ?? 15_000;
    let msgId: number | undefined;
    let lastEdit = 0;
    let lastText = '';
    let editing: Promise<void> = Promise.resolve();
    const push = (force = false) => {
      if (msgId === undefined) return;
      const now = Date.now();
      if (!force && now - lastEdit < interval) return;
      const text = view.text(head);
      if (text === lastText) return;
      lastEdit = now;
      lastText = text;
      editing = editing.then(() => this.d.messenger.edit(chat, msgId!, text).catch((e: unknown) => this.log(`прогресс не обновлён: ${redact((e as Error).message)}`)));
    };
    try {
      const m = await this.d.messenger.send(chat, view.text(head));
      msgId = m.message_id;
      lastEdit = Date.now();
      await this.d.store.tx((s) => void (s.jobs[j.jobId]!.progress = { chatId: chat, messageId: m.message_id, pct: 0, at: Date.now() }));
    } catch (e) {
      this.log(`сообщение о прогрессе не отправлено: ${redact((e as Error).message)} — рендер продолжается`);
    }

    // диагностика в журнал
    const loopDelay = monitorEventLoopDelay({ resolution: 20 });
    loopDelay.enable();
    let lastFrames = 0;
    let lastDiag = Date.now();
    let mem: { group?: number; ws?: number; usage?: number } = {};
    const diag = setInterval(() => {
      const now = Date.now();
      const fps = ((view.rendered - lastFrames) / Math.max(1, now - lastDiag)) * 1000;
      lastFrames = view.rendered;
      lastDiag = now;
      this.log(
        `${j.jobId} этап=${view.stage} кадры=${view.rendered}/${view.total} скорость=${fps.toFixed(2)} к/с время=${fmtDur(now - view.started)} ` +
          `память: рендер=${mbOf(mem.group) ?? '—'} МБ, контейнер=${mbOf(mem.ws) ?? '—'} МБ (с кешем ${mbOf(mem.usage) ?? '—'} МБ), event loop p99=${(loopDelay.percentile(99) / 1e6).toFixed(0)} мс`,
      );
      loopDelay.reset();
    }, this.d.diagIntervalMs ?? 30_000);

    const onEvent = (e: RenderEvent) => {
      if (e.type === 'stage' && e.stage) {
        // В сегментном рендере служебные этапы следующих сегментов и кодирование промежуточных не сбрасывают «Рендер кадров».
        if (e.segment && e.segment.count > 1) {
          if (e.segment.index > 1 && (e.stage === 'prepare' || e.stage === 'bundle' || e.stage === 'browser')) return;
          if (e.segment.index < e.segment.count && e.stage === 'encoding') return;
          if (e.stage === 'frames' && e.segment.index > 1) {
            view.segment = e.segment;
            return;
          }
        }
        const changed = e.stage !== view.stage;
        view.set(e.stage, e.detail);
        if (e.segment) view.segment = e.segment;
        if (changed) this.log(`${j.jobId} этап: ${STAGE_LABEL[e.stage]}${e.detail ? ` (${e.detail})` : ''}${e.segment ? ` сегмент ${e.segment.index}/${e.segment.count}` : ''}`);
        push(changed && Date.now() - lastEdit > 3000);
      } else if (e.type === 'progress') {
        if (view.stage !== 'frames' && view.stage !== 'encoding') view.set('frames');
        view.rendered = e.rendered ?? view.rendered;
        view.total = e.total ?? view.total;
        if (e.segment) view.segment = e.segment;
        push();
      } else if (e.type === 'mem') {
        mem = { group: e.groupRss, ws: e.cgroupWorkingSet, usage: e.cgroupUsage };
        view.memMb = mbOf(e.groupRss);
      } else if (e.type === 'log' && e.message) this.log(`${j.jobId} ${e.message}`);
    };

    let outcome: RenderOutcome;
    try {
      this.log(`${j.jobId} старт рендера → ${path.basename(out)}`);
      outcome = await this.d.render({ episode: j.episode, out, platform, workDir, onEvent, signal: this.abort.signal });
    } catch (e) {
      clearInterval(diag);
      loopDelay.disable();
      await editing;
      if (this.stopped) {
        // остановка сервера: задача остаётся running и продолжится после перезапуска (recover)
        this.log(`${j.jobId} прерван остановкой сервера`);
        return;
      }
      await this.fail(j, view, e, msgId, head);
      return;
    }
    clearInterval(diag);
    loopDelay.disable();

    // проверка видео
    view.set('verify');
    push(true);
    const meta = await probeVideo(out).catch(() => undefined);
    const info: VideoInfo = {
      file: out,
      sha256: await sha256File(out),
      bytes: statSync(out).size,
      version: j.version,
      scriptHash: j.hash,
      platform,
      renderMs: outcome.ms,
      frames: meta?.frames ?? outcome.frames,
      durationSec: meta?.durationSec ?? outcome.frames / 30,
      width: meta?.width,
      height: meta?.height,
      fps: meta?.fps,
      delivered: false,
      deliveryAttempts: 0,
      stats: {
        peakGroupRssMb: mbOf(outcome.peakGroupRss) ?? 0,
        peakContainerMb: mbOf(outcome.peakCgroupWorkingSet) ?? 0,
        peakContainerWithCacheMb: mbOf(outcome.peakCgroupUsage) ?? 0,
        segments: outcome.segments,
        reusedSegments: outcome.reusedSegments,
        leftoverProcesses: outcome.leftoverProcesses,
        oomKills: outcome.oomKills,
        gl: this.d.env.RENDER_GL,
        concurrency: this.d.env.RENDER_CONCURRENCY,
      },
    };
    const refRoot = this.d.referenceRoot ?? REFERENCE_ROOT;
    const ref = referenceFor(j.templateId, refRoot);
    if (ref && ref.scriptHash === j.hash && ref.platform === platform) {
      try {
        const c = await compareWithReference(out, path.join(refRoot, j.templateId!), path.join(this.d.store.dir, 'compare', j.jobId), j.hash);
        info.compare = { ok: c.ok, summary: c.summary };
        this.d.store.event('render.compare', { jobId: j.jobId, ok: c.ok, minSsim: c.minSsim, checks: c.checks });
      } catch (e) {
        info.compare = { ok: false, summary: `сверка не выполнена: ${redact((e as Error).message).slice(0, 120)}` };
      }
    }
    const current = await this.d.store.tx((s) => {
      const job = s.jobs[j.jobId]!;
      const p = s.projects[j.projectId]!;
      job.finishedAt = this.d.store.nowIso();
      // пока шёл рендер, сценарий могли изменить: устаревшая версия не выдаётся
      if (p.status !== 'rendering' || p.supersededAt) {
        job.status = 'cancelled';
        job.error = 'версия сценария устарела во время рендера';
        return false;
      }
      job.status = 'done';
      delete job.diagnosis;
      p.video = info;
      this.d.store.transition(p, 'rendered', `видео ${info.sha256.slice(0, 12)}`);
      return true;
    });
    if (!current) {
      this.log(`${j.jobId}: версия устарела во время рендера — видео не отправляется`);
      if (msgId !== undefined) await this.d.messenger.edit(chat, msgId, `⚪ Рендер «${esc(j.title)}» v${j.version} завершён, но сценарий уже изменён — эта версия не выдаётся.`).catch(() => {});
      return;
    }
    this.log(
      `${j.jobId} готово: ${(outcome.ms / 1000).toFixed(0)} с, ${info.frames} кадров, sha256 ${info.sha256.slice(0, 12)}, пик памяти рендера ${info.stats!.peakGroupRssMb} МБ, ` +
        `контейнера ${info.stats!.peakContainerMb} МБ (с кешем ${info.stats!.peakContainerWithCacheMb} МБ), сегментов ${outcome.segments}, OOM ${outcome.oomKills ?? '—'}`,
    );

    view.set('send');
    push(true);
    await editing;
    const sent = await this.deliver(j.projectId);
    if (sent) {
      view.done.add('send');
      view.stage = 'send';
      if (msgId !== undefined) {
        const fin = `✅ <b>Рендер «${esc(j.title)}»</b> v${j.version} завершён за ${fmtDur(outcome.ms)}${info.compare ? `\nЭталон: ${info.compare.ok ? '✅' : '⚠️'} ${esc(info.compare.summary)}` : ''}`;
        await this.d.messenger.edit(chat, msgId, fin).catch(() => {});
      }
    }
  }

  private async fail(
    j: { jobId: string; projectId: string; title: string; attempt: number },
    view: ProgressView,
    e: unknown,
    msgId: number | undefined,
    head: string,
  ): Promise<void> {
    const { kind, reason } = explainFailure(e, this.d.env.RENDER_FRAME_TIMEOUT_MS);
    const rf = e instanceof RenderFailure ? e : undefined;
    const diagnosis: RenderDiagnosis = {
      stage: STAGE_LABEL[rf?.stage ?? view.stage],
      frame: rf?.frame ?? view.rendered,
      totalFrames: view.total,
      kind,
      reason,
      elapsedSec: Math.round((Date.now() - view.started) / 1000),
      peakGroupRssMb: mbOf(rf?.peakGroupRss),
      peakContainerMb: mbOf(rf?.peakCgroupWorkingSet),
      build: process.env.RAILWAY_DEPLOYMENT_ID ?? process.env.RAILWAY_GIT_COMMIT_SHA,
    };
    const raw = redact((e as Error)?.message ?? String(e)).slice(0, 300);
    this.log(`${j.jobId} ОШИБКА на этапе «${diagnosis.stage}», кадр ${diagnosis.frame}/${diagnosis.totalFrames}, ${diagnosis.elapsedSec} с, пик памяти рендера ${diagnosis.peakGroupRssMb ?? '—'} МБ: ${raw}`);
    const retry = await this.d.store.tx((s) => {
      const job = s.jobs[j.jobId]!;
      const p = s.projects[j.projectId]!;
      job.error = raw;
      job.diagnosis = diagnosis;
      if (job.attempts < MAX_RENDER_ATTEMPTS) {
        job.status = 'queued';
        this.d.store.transition(p, 'script_approved', 'ошибка рендера — повтор');
        return true;
      }
      job.status = 'failed';
      job.finishedAt = this.d.store.nowIso();
      this.d.store.transition(p, 'needs_attention', `рендер не удался: ${reason.slice(0, 80)}`);
      return false;
    });
    if (retry) return;
    const p = this.d.store.snapshot().projects[j.projectId]!;
    const text = [
      `⚠️ <b>Рендер «${esc(j.title)}» не удался</b>`,
      '',
      `Этап: ${esc(diagnosis.stage)}${diagnosis.totalFrames ? ` · кадр ${diagnosis.frame} из ${diagnosis.totalFrames}` : ''}`,
      `Причина: ${esc(reason)}`,
      `Время до ошибки: ${fmtDur(diagnosis.elapsedSec * 1000)}${diagnosis.peakGroupRssMb ? ` · пик памяти рендера ${diagnosis.peakGroupRssMb} МБ` : ''}${diagnosis.peakContainerMb ? `, контейнера ${diagnosis.peakContainerMb} МБ` : ''}`,
      '',
      'Автоматический повтор не выполняется. Сценарий, утверждение и история сохранены. После исправления нажмите «Повторить рендер» — дубликат мультфильма не создаётся.',
    ].join('\n');
    if (msgId !== undefined) await this.d.messenger.edit(this.d.ownerChatId, msgId, view.text(head, '❌ Остановлено, подробности ниже.')).catch(() => {});
    await this.d.messenger.send(this.d.ownerChatId, text, { inline_keyboard: this.d.app.projectButtons(p) }).catch((err: unknown) => this.log(`сообщение об ошибке не отправлено: ${redact((err as Error).message)}`));
  }

  /**
   * Отправка готового видео владельцу с повторами при сетевых ошибках. Рендер не повторяется:
   * файл уже лежит на Volume. Возвращает true, если видео доставлено.
   */
  async deliver(projectId: string): Promise<boolean> {
    const backoff = this.d.deliveryBackoffMs ?? [5_000, 20_000, 60_000];
    for (let i = 0; i <= backoff.length; i++) {
      const p = this.d.store.snapshot().projects[projectId];
      if (!p?.video || p.video.delivered) return !!p?.video?.delivered;
      try {
        const fileId = await this.d.app.sendVideo(this.d.ownerChatId, p, 'video');
        await this.d.store.tx((s) => {
          const v = s.projects[projectId]!.video!;
          v.delivered = true;
          v.deliveryAttempts = (v.deliveryAttempts ?? 0) + 1;
          if (fileId) v.telegramFileId = fileId;
        });
        return true;
      } catch (e) {
        await this.d.store.tx((s) => {
          const v = s.projects[projectId]!.video!;
          v.deliveryAttempts = (v.deliveryAttempts ?? 0) + 1;
        });
        this.log(`видео ${projectId} не отправлено (попытка ${i + 1}): ${redact((e as Error).message)}`);
        if (i < backoff.length && !this.stopped) await sleep(backoff[i]!);
      }
    }
    await this.d.messenger
      .send(this.d.ownerChatId, `📦 Видео «${esc(this.d.store.snapshot().projects[projectId]!.title)}» готово и сохранено, но Telegram не принял файл. Повторю отправку автоматически; можно запросить кнопкой ниже.`, {
        inline_keyboard: this.d.app.projectButtons(this.d.store.snapshot().projects[projectId]!),
      })
      .catch(() => {});
    return false;
  }

  /** Повторная доставка готовых, но не отправленных видео (при старте и периодически). Без перерендера. */
  async deliverPending(maxAttempts = 12): Promise<void> {
    const pending = Object.values(this.d.store.snapshot().projects).filter(
      (p: Project) => p.status === 'rendered' && p.video && p.video.delivered === false && (p.video.deliveryAttempts ?? 0) < maxAttempts,
    );
    for (const p of pending) {
      if (this.stopped) return;
      try {
        const fileId = await this.d.app.sendVideo(this.d.ownerChatId, p, 'video');
        await this.d.store.tx((s) => {
          const v = s.projects[p.id]!.video!;
          v.delivered = true;
          v.deliveryAttempts = (v.deliveryAttempts ?? 0) + 1;
          if (fileId) v.telegramFileId = fileId;
        });
        this.log(`видео ${p.id} доставлено повторно (без перерендера)`);
      } catch (e) {
        await this.d.store.tx((s) => void (s.projects[p.id]!.video!.deliveryAttempts = (s.projects[p.id]!.video!.deliveryAttempts ?? 0) + 1));
        this.log(`повторная доставка ${p.id} не удалась: ${redact((e as Error).message)}`);
      }
    }
  }
}
