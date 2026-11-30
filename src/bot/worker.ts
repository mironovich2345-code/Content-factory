import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { episodeDurationSec } from '../video/engine/schema.js';
import { compareWithReference, probeVideo, REFERENCE_ROOT, referenceFor, sha256File } from './compare.js';
import type { BotApp } from './handlers.js';
import { BotStore } from './store.js';
import { esc, type Messenger } from './telegram.js';
import { MAX_RENDER_ATTEMPTS, type VideoInfo } from './types.js';

/**
 * Воркер очереди рендера. Строго одна задача одновременно (требование для Railway 1 vCPU / 2 ГБ).
 * Рендер выполняет наше приложение (Remotion + Chromium в контейнере), платные API не вызываются.
 */

export type RenderFn = (args: { episode: EpisodeT; out: string; platform: string; concurrency: number; onProgress: (p: number) => void }) => Promise<{ ms: number; frames: number }>;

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
  log?: (l: string) => void;
}

export class RenderWorker {
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly log: (l: string) => void;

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

  stop(): void {
    this.stopped = true;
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
        this.d.store.transition(p, 'rendering', `задача ${job.id}, попытка ${job.attempts}`);
        const ver = p.versions.find((v) => v.v === job.version)!;
        return { skip: false as const, jobId: job.id, projectId: p.id, title: p.title, version: job.version, hash: job.scriptHash, episode: ver.episode, templateId: p.templateId, attempt: job.attempts };
      });
      if (!picked) return;
      if (picked.skip) continue;
      await this.process(picked);
    }
  }

  private async process(j: { jobId: string; projectId: string; title: string; version: number; hash: string; episode: EpisodeT; templateId?: string; attempt: number }): Promise<void> {
    const chat = this.d.ownerChatId;
    const platform = this.d.platform ?? 'youtube';
    const out = path.join(this.d.store.videosDir, `${j.projectId}-v${j.version}-${j.hash.slice(0, 12)}-${platform}.mp4`);
    const minutes = Math.ceil((episodeDurationSec(j.episode) * (1009 / 38.5)) / 60);
    let progressMsg: number | undefined;
    try {
      const m = await this.d.messenger.send(chat, `⚙️ Рендер <b>${esc(j.title)}</b> v${j.version} (задача ${j.jobId}, попытка ${j.attempt}/${MAX_RENDER_ATTEMPTS}): 0%\nОриентир на Railway: ≈ ${minutes} мин.`);
      progressMsg = m.message_id;
      await this.d.store.tx((s) => {
        s.jobs[j.jobId]!.progress = { chatId: chat, messageId: m.message_id, pct: 0, at: Date.now() };
      });
    } catch (e) {
      this.log(`прогресс не отправлен: ${redact((e as Error).message)}`);
    }

    let lastPct = 0;
    let lastAt = Date.now();
    const interval = this.d.progressIntervalMs ?? 20_000;
    let edit: Promise<void> = Promise.resolve();
    const onProgress = (p: number) => {
      const pct = Math.floor(p * 100);
      if (progressMsg === undefined || pct - lastPct < 10 || Date.now() - lastAt < interval) return;
      lastPct = pct;
      lastAt = Date.now();
      edit = edit.then(() => this.d.messenger.edit(chat, progressMsg!, `⚙️ Рендер <b>${esc(j.title)}</b> v${j.version}: ${pct}%`).catch(() => {}));
    };

    try {
      this.log(`рендер ${j.jobId} → ${path.basename(out)}`);
      const r = await this.d.render({ episode: j.episode, out, platform, concurrency: this.d.env.RENDER_CONCURRENCY, onProgress });
      await edit;
      const meta = await probeVideo(out).catch(() => undefined);
      const info: VideoInfo = {
        file: out,
        sha256: await sha256File(out),
        bytes: statSync(out).size,
        version: j.version,
        scriptHash: j.hash,
        platform,
        renderMs: r.ms,
        frames: meta?.frames ?? r.frames,
        durationSec: meta?.durationSec ?? r.frames / 30,
        width: meta?.width,
        height: meta?.height,
        fps: meta?.fps,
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
      const project = await this.d.store.tx((s) => {
        const job = s.jobs[j.jobId]!;
        job.status = 'done';
        job.finishedAt = this.d.store.nowIso();
        const p = s.projects[j.projectId]!;
        p.video = info;
        this.d.store.transition(p, 'rendered', `видео ${info.sha256.slice(0, 12)}`);
        return structuredClone(p);
      });
      this.log(`рендер ${j.jobId} готов за ${(r.ms / 1000).toFixed(0)} с, sha256 ${info.sha256.slice(0, 12)}`);
      if (progressMsg !== undefined) await this.d.messenger.edit(chat, progressMsg, `✅ Рендер <b>${esc(j.title)}</b> v${j.version} завершён за ${(r.ms / 60000).toFixed(1)} мин.`).catch(() => {});
      try {
        const fileId = await this.d.app.sendVideo(chat, project, 'video');
        if (fileId) await this.d.store.tx((s) => void (s.projects[j.projectId]!.video!.telegramFileId = fileId));
      } catch (e) {
        this.log(`видео не отправлено: ${redact((e as Error).message)}`);
      }
    } catch (e) {
      const msg = redact((e as Error).message ?? String(e)).slice(0, 300);
      this.log(`рендер ${j.jobId} ошибка: ${msg}`);
      const retry = await this.d.store.tx((s) => {
        const job = s.jobs[j.jobId]!;
        const p = s.projects[j.projectId]!;
        job.error = msg;
        if (job.attempts < MAX_RENDER_ATTEMPTS && !this.stopped) {
          job.status = 'queued';
          this.d.store.transition(p, 'script_approved', 'ошибка рендера — повтор');
          return true;
        }
        job.status = 'failed';
        job.finishedAt = this.d.store.nowIso();
        this.d.store.transition(p, 'needs_attention', `рендер не удался: ${msg.slice(0, 80)}`);
        return false;
      });
      if (!retry) {
        const p = this.d.store.snapshot().projects[j.projectId]!;
        await this.d.messenger
          .send(chat, `⚠️ Рендер <b>${esc(j.title)}</b> не удался после ${MAX_RENDER_ATTEMPTS} попыток: ${esc(msg)}`, { inline_keyboard: this.d.app.projectButtons(p) })
          .catch(() => {});
      }
      if (existsSync(out)) this.log('частичный файл оставлен для диагностики');
    }
  }
}
