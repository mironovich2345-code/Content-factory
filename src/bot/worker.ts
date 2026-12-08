import { reviewText, videoGate, videoReviewBlock } from '../qc/gate.js';
import { prepareVisualLayout, VISUAL_LAYOUT_REVISION, VisualLayoutError, visualLayoutProblems } from '../qc/visualLayout.js';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { SILENT_STAGES, STAGE_LABEL, STAGE_ORDER, type RenderStage } from '../video/renderJob.js';
import { qcForecastReserve, qcProductionBlock } from '../qc/providers.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { Ledger } from '../core/ledger.js';
import { produceVoiced, type ProduceResult } from '../production/produce.js';
import { voicingForecast, type VoicingDeps } from '../production/voicing.js';
import { BudgetCeilingError } from '../editorial/meter.js';
import type { RenderEvent, RenderOutcome } from '../video/renderRunner.js';
import { RenderFailure } from '../video/renderRunner.js';
import { compareWithReference, probeVideo, REFERENCE_ROOT, referenceFor, sha256File } from './compare.js';
import type { BotApp } from './handlers.js';
import { BotStore } from './store.js';
import { esc, type Messenger } from './telegram.js';
import { MAX_RENDER_ATTEMPTS, type RenderDiagnosis, type VideoInfo } from './types.js';
import { batchText, type LiveStage } from './batch.js';
import { humanError, qt } from './ui.js';
import type { Recognizer } from '../qc/asr.js';
import { runQc } from '../qc/qc.js';
import { qcEpisodeFile } from './recheck.js';
import { applyLook } from '../video/engine/lookFit.js';
import { autoReworkPlan } from '../qc/rework.js';
import { summarize, type QcSummary } from '../qc/summary.js';
import type { VisionReviewer } from '../qc/vision.js';

/**
 * Воркер очереди рендера (CF-03.1.1). Одна задача одновременно; сам рендер — в отдельном дочернем процессе
 * (renderRunner), сервер и бот остаются отзывчивыми.
 *
 *  - прогресс по этапам: подготовка → сборка → Chromium → кадры N/всего → кодирование → проверка → отправка;
 *  - диагностика в журнал Railway: кадры, скорость, время, память группы рендера и контейнера, задержка event loop;
 *  - ошибка рендера не повторяется автоматически: владелец получает причину и кнопку «Повторить рендер»;
 *  - готовое видео, которое не удалось отправить, хранится и отправляется повторно без перерендера.
 */

export type RenderFn = (args: { episode: EpisodeT; out: string; platform: string; workDir: string; onEvent: (e: RenderEvent) => void; signal: AbortSignal; envelope?: number[] }) => Promise<RenderOutcome>;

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
  /** Озвучка (CF-03.3): адаптер SpeechKit (в тестах — с FakeTtsTransport). Без него задача со звуком не выполняется. */
  speechkit?: VoicingDeps['speechkit'];
  /** Мультфильм готов (для итога утреннего пакета). */
  onProjectRendered?: (projectId: string) => void;
  /** Очередь доставки: рендер только ставит видео в очередь и сразу берётся за следующую задачу. */
  delivery?: { enqueue(projectId: string, requestedBy: 'auto' | 'owner'): Promise<{ created: boolean; reason?: string }> };
  /** Платные части автопроверки (CF-03.4); без них выполняются только бесплатные проверки. */
  qc?: { vision?: VisionReviewer; recognizer?: Recognizer };
  log?: (l: string) => void;
}

const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const mbOf = (b?: number) => (b === undefined ? undefined : Math.round(b / 1048576));

/** Понятная владельцу причина ошибки рендера. */
export function explainFailure(e: unknown, frameTimeoutMs: number): { kind: string; reason: string } {
  if (e instanceof VisualLayoutError) return { kind: 'visual-layout', reason: redact(e.message) };
  if (e instanceof BudgetCeilingError) return { kind: 'budget', reason: e.message };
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
  constructor(readonly stages: readonly RenderStage[] = SILENT_STAGES) {}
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
    for (const s of this.stages) {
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

  /** Короткая подпись текущего этапа для живого прогресса (CF-03.3.4). */
  live(): string {
    switch (this.stage) {
      case 'voice': {
        const m = /(\d+)\/(\d+)/.exec(this.detail.voice ?? '');
        return m ? `озвучка ${m[1]}/${m[2]}` : 'озвучка';
      }
      case 'frames':
        return this.total ? `кадры ${Math.floor((this.rendered / this.total) * 100)} %${this.eta().replace(' · осталось', ', осталось')}` : 'кадры';
      case 'encoding':
        return 'кодирование';
      case 'mix':
        return 'звук и монтаж';
      case 'verify':
      case 'send':
        return 'проверка';
      default:
        return 'подготовка';
    }
  }

  text(head: string, failed?: string): string {
    const lines = [head];
    for (const s of this.stages) {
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
        return { skip: false as const, jobId: job.id, projectId: p.id, title: p.title, version: job.version, hash: job.scriptHash, episode: ver.episode, templateId: p.templateId, attempt: job.attempts, restarts: job.restarts ?? 0, voiced: !!job.params?.voiced, cachedVoiceOnly: !!job.params?.cachedVoiceOnly };
      });
      if (!picked) break;
      if (picked.skip) continue;
      await this.process(picked);
    }
  }

  private async process(j: { jobId: string; projectId: string; title: string; version: number; hash: string; episode: EpisodeT; templateId?: string; attempt: number; restarts: number; voiced?: boolean; cachedVoiceOnly?: boolean }): Promise<void> {
    const chat = this.d.ownerChatId;
    const platform = this.d.platform ?? 'youtube';
    const out = path.join(this.d.store.videosDir, `${j.projectId}-v${j.version}-${j.hash.slice(0, 12)}-${platform}${j.cachedVoiceOnly ? `-${j.jobId}` : ''}.mp4`);
    // рабочий каталог на Volume: готовые сегменты переживают перезапуск контейнера
    const workDir = path.join(this.d.store.dir, 'work', `${j.projectId}-${j.hash.slice(0, 12)}-${platform}-visual-qa-${VISUAL_LAYOUT_REVISION}${j.cachedVoiceOnly ? `-${j.jobId}` : ''}`);
    const view = new ProgressView(j.voiced ? STAGE_ORDER : SILENT_STAGES);
    const head = `⚙️ <b>Рендер «${esc(j.title)}»</b> v${j.version} · задача ${j.jobId}${j.restarts ? ` · продолжение после перезапуска (${j.restarts})` : ''}`;
    const interval = this.d.progressIntervalMs ?? 15_000;
    let msgId: number | undefined;
    let lastEdit = 0;
    let lastText = '';
    let editing: Promise<void> = Promise.resolve();
    // живой прогресс: одно сообщение на запуск (пакет или один ролик), см. batch.ts
    const batchId = await this.d.store.tx((s) => {
      const job = s.jobs[j.jobId]!;
      const id = typeof job.params?.batch === 'string' ? job.params.batch : `j${j.jobId}`;
      const batches = (s.batches ??= {});
      if (!batches[id]) batches[id] = { id, jobIds: [j.jobId], approvedRub: job.approvedBudgetRub ?? 0, startedAt: this.d.store.nowIso() };
      if (!batches[id].jobIds.includes(j.jobId)) batches[id].jobIds.push(j.jobId);
      return id;
    });
    const liveText = (failed = false) => {
      const st = this.d.store.snapshot();
      const live: LiveStage | undefined = failed ? undefined : { jobId: j.jobId, stage: view.live() };
      return batchText(st, st.batches![batchId]!, live);
    };
    void head;
    const push = (force = false) => {
      if (msgId === undefined) return;
      const now = Date.now();
      if (!force && now - lastEdit < interval) return;
      const text = liveText();
      if (text === lastText) return;
      lastEdit = now;
      lastText = text;
      editing = editing.then(() => this.d.messenger.edit(chat, msgId!, text).catch((e: unknown) => this.log(`прогресс не обновлён: ${redact((e as Error).message)}`)));
    };
    // Сообщение о прогрессе отправляется параллельно: медленный Telegram не задерживает старт рендера.
    // Если запуск уже создал сообщение (пакет), оно используется — новое не отправляется.
    const existing = this.d.store.snapshot().batches?.[batchId]?.messageId;
    const progressSent = (existing !== undefined ? Promise.resolve({ message_id: existing }) : this.d.messenger.send(chat, liveText()))
      .then(async (m) => {
        msgId = m.message_id;
        lastEdit = Date.now();
        await this.d.store.tx((s) => {
          s.jobs[j.jobId]!.progress = { chatId: chat, messageId: m.message_id, pct: 0, at: Date.now() };
          s.batches![batchId]!.messageId = m.message_id;
        });
        push(true); // показать текущий этап, если рендер уже продвинулся
      })
      .catch((e: unknown) => this.log(`сообщение о прогрессе не отправлено: ${redact((e as Error).message)} — рендер продолжается`));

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

    let outcome!: RenderOutcome;
    let produced: ProduceResult | undefined;
    // GENNADY 3.1: образ Геннадия — только выбранный владельцем; до выбора классический (раскадровка не меняется)
    const fit = applyLook(j.episode, this.d.store.snapshot().look?.id ?? this.d.env.GENNADY_LOOK);
    let episode = fit.episode;
    if (fit.adjusted.length) this.log(`${j.jobId} образ ${fit.look}: кадр подогнан в сценах ${fit.adjusted.join(', ')}`);
    if (fit.fallback) this.log(`${j.jobId} классический образ: ${fit.fallback}`);
    // отдельно от каталога сегментов: рендер удаляет свой каталог после склейки
    const audioWorkDir = path.join(this.d.store.dir, 'work', `${j.projectId}-${j.hash.slice(0, 12)}-${platform}-audio`);
    try {
      this.log(`${j.jobId} старт ${j.voiced ? 'производства со звуком' : 'рендера'} → ${path.basename(out)}`);
      if (j.voiced) {
        if (!this.d.speechkit) throw new Error('озвучка не настроена (SpeechKit)');
        const qcBlock = qcProductionBlock(this.d.env);
        const qcRub = qcForecastReserve(this.d.env).rub;
        const voice = voicingForecast(this.d.env, episode, this.d.speechkit);
        if (j.cachedVoiceOnly && voice.cachedLines !== voice.lines) throw new Error('Исходная озвучка отсутствует в кеше');
        const job = this.d.store.snapshot().jobs[j.jobId]!;
        const ceiling = (job.approvedBudgetRub ?? 0) - (job.spentRub ?? 0);
        const blocked = qcBlock ?? new BudgetGuard(limitsFromEnv(this.d.env), Ledger.inDataDir(this.d.env.CF_DATA_DIR)).precheckTotal(voice.rub + qcRub, true);
        if (blocked || voice.rub + qcRub > ceiling + 1e-9) {
          throw new BudgetCeilingError(blocked ?? 'согласованная сумма не покрывает озвучку и обязательный QC');
        }
        produced = await produceVoiced({
          env: this.d.env,
          episode,
          projectId: j.projectId,
          out,
          workDir: audioWorkDir,
          dataDir: this.d.env.CF_DATA_DIR,
          speechkit: this.d.speechkit,
          cachedVoiceOnly: j.cachedVoiceOnly,
          budget: {
            remainingRub: () => {
              const job = this.d.store.snapshot().jobs[j.jobId];
              return (job?.approvedBudgetRub ?? 0) - (job?.spentRub ?? 0) - qcRub;
            },
            spend: (rub) => this.d.store.tx((s) => void (s.jobs[j.jobId]!.spentRub = Math.round(((s.jobs[j.jobId]!.spentRub ?? 0) + rub) * 1e6) / 1e6)),
          },
          onStage: (st) => {
            if (st === 'voice') view.set('voice');
            else if (st === 'mix') view.set('mix');
            push(true);
          },
          onLine: (i, n, l) => {
            const job = this.d.store.snapshot().jobs[j.jobId];
            view.detail.voice = `${i}/${n} реплик · ${(job?.spentRub ?? 0).toFixed(2).replace('.', ',')} ₽${l.cached ? ' · из кеша' : ''}`;
            push();
          },
          renderVideo: async (episode, envelope, file) => {
            outcome = await this.d.render({ episode, out: file, platform, workDir, onEvent, signal: this.abort.signal, envelope });
          },
        });
        // промежуточные файлы (немое видео, дорожки) не копятся на Volume; кеш озвучки лежит отдельно
        rmSync(audioWorkDir, { recursive: true, force: true });
        view.detail.mix = `${produced.sfx.length} эффектов, ${produced.audio.integratedLufs.toFixed(1)} LUFS, пик ${produced.audio.truePeakDb.toFixed(1)} dB`;
      } else {
        episode = prepareVisualLayout(episode, 'до рендера');
        outcome = await this.d.render({ episode, out, platform, workDir, onEvent, signal: this.abort.signal });
      }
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
      ...(produced
        ? {
            audio: {
              lines: produced.lines.length,
              cachedLines: produced.cachedLines,
              costRub: Math.round(produced.costRub * 100) / 100,
              sfx: produced.sfx.length,
              integratedLufs: produced.audio.integratedLufs,
              truePeakDb: produced.audio.truePeakDb,
              music: this.d.env.AUDIO_MUSIC_ENABLED,
              ...((this.d.speechkit as { transportName?: string } | undefined)?.transportName === 'fake-tts' ? { fakeTts: true } : {}),
            },
          }
        : {}),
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
    // Приёмка фактического MP4 по финальной раскадровке. Отсутствие QC блокирует выдачу.
    if (this.d.env.QC_ENABLED) {
      view.detail.verify = 'автопроверка качества';
      push(true);
      const review = await this.runQc(j, out, info.sha256, produced?.episode ?? episode);
      info.qc = review.summary;
      info.gate = review.gate;
    }
    const refRoot = this.d.referenceRoot ?? REFERENCE_ROOT;
    const ref = referenceFor(j.templateId, refRoot);
    // эталон — немой ролик с исходными таймингами; ролик со звуком с ним не сравнивается
    if (!produced && !episode.look && ref && ref.scriptHash === j.hash && ref.platform === platform) {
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
      if (j.cachedVoiceOnly && p.autopilot) {
        const a = p.autopilot;
        if (p.video) a.prevVideos = [...(a.prevVideos ?? []), { file: p.video.file, sha256: p.video.sha256, verdict: p.video.qc?.verdict }];
        a.released = true;
        const blocked = videoReviewBlock(info);
        if (blocked) a.blocked = { sha: info.sha256, reason: blocked };
        else delete a.blocked;
        const item = s.autopilot?.runs[a.runId]?.items[p.id];
        if (item) Object.assign(item, { state: blocked ? 'blocked' : 'ready', note: blocked, verdict: info.qc?.verdict });
      }
      p.video = info;
      this.d.store.transition(p, 'rendered', `видео ${info.sha256.slice(0, 12)}`);
      return true;
    });
    if (!current) {
      this.log(`${j.jobId}: версия устарела во время рендера — видео не отправляется`);
      if (msgId !== undefined) await this.d.messenger.edit(chat, msgId, `⚪ ${qt(j.title)} не выдан: сценарий изменился во время сборки.`).catch(() => {});
      return;
    }
    this.log(
      `${j.jobId} готово: ${(outcome.ms / 1000).toFixed(0)} с, ${info.frames} кадров, sha256 ${info.sha256.slice(0, 12)}, пик памяти рендера ${info.stats!.peakGroupRssMb} МБ, ` +
        `контейнера ${info.stats!.peakContainerMb} МБ (с кешем ${info.stats!.peakContainerWithCacheMb} МБ), сегментов ${outcome.segments}, OOM ${outcome.oomKills ?? '—'}`,
    );

    // Доставка — отдельная очередь: ошибка или медленный Telegram не останавливают следующие рендеры.
    // CF-05: ролик автопилота выдаётся владельцу после оценки (критический дефект / автодоработка), а не сразу после рендера
    const held = this.d.store.snapshot().projects[j.projectId]?.autopilot;
    const blocked = videoReviewBlock(info);
    const q = blocked || (held && !held.released) ? undefined : await this.d.delivery?.enqueue(j.projectId, 'auto');
    this.d.onProjectRendered?.(j.projectId);
    void progressSent.then(async () => {
      await editing;
      if (msgId === undefined) return;
      // итог — в том же сообщении: «готов за … · цена» (отдельного уведомления нет; видео приходит следом)
      await this.d.messenger.edit(chat, msgId, blocked ? `${reviewText(info)}\nРолик заблокирован: ${esc(blocked)}` : liveText()).catch(() => {});
      void q;
    });
  }

  private async runQc(j: { jobId: string; projectId: string }, file: string, sha256: string, episode: ProduceResult['episode']): Promise<{ summary: QcSummary; gate?: VideoInfo['gate'] }> {
    const dir = path.join(this.d.env.CF_DATA_DIR, 'qc');
    const reportFile = path.join(dir, `${j.projectId}-${sha256.slice(0, 12)}.json`);
    const workDir = path.join(this.d.store.dir, 'work', `${j.jobId}-qc`);
    try {
      mkdirSync(dir, { recursive: true });
      // CF-07.2: финальная раскадровка нужна повторной проверке (положение кадров выборки); сохраняется рядом с отчётом
      writeFileSync(qcEpisodeFile(this.d.env.CF_DATA_DIR, j.projectId, sha256), JSON.stringify(episode));
      const r = await runQc({
        env: this.d.env,
        file,
        sha256,
        episode,
        workDir,
        cacheDir: path.join(this.d.env.CF_DATA_DIR, 'cache', 'qc'),
        vision: this.d.qc?.vision,
        recognizer: this.d.qc?.recognizer,
        videoId: j.projectId,
        visualLayout: visualLayoutProblems(episode),
        budget: {
          remainingRub: () => {
            const job = this.d.store.snapshot().jobs[j.jobId];
            return (job?.approvedBudgetRub ?? 0) - (job?.spentRub ?? 0);
          },
          spend: (rub) => this.d.store.tx((s) => void (s.jobs[j.jobId]!.spentRub = Math.round(((s.jobs[j.jobId]!.spentRub ?? 0) + rub) * 1e6) / 1e6)),
        },
      });
      writeFileSync(reportFile, JSON.stringify(r, null, 2));
      const sum = summarize(r, reportFile);
      this.d.store.event('qc.done', { jobId: j.jobId, verdict: r.verdict, score: r.score, critical: sum.critical, major: sum.major, costRub: r.costRub });
      this.log(`${j.jobId} автопроверка: ${r.verdict}${r.score !== undefined ? ` ${r.score}/100` : ''}, критических ${sum.critical}, серьёзных ${sum.major}, ${r.costRub.toFixed(2)} ₽`);
      if (this.d.env.QC_AUTO_REWORK) this.log(`${j.jobId} автодоработка: ${autoReworkPlan(r).reason}`);
      return { summary: sum, gate: videoGate(r) };
    } catch (e) {
      const msg = redact((e as Error).message ?? String(e)).slice(0, 200);
      this.log(`${j.jobId} автопроверка не выполнена: ${msg}`);
      return { summary: { verdict: 'incomplete', critical: 0, major: 0, minor: 0, costRub: 0, visionRub: 0, asrRub: 0, notRun: ['вся автопроверка'], reportFile: '', error: msg } };
    } finally {
      rmSync(workDir, { recursive: true, force: true });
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
      stage: e instanceof VisualLayoutError ? `Компоновка ${e.phase}` : STAGE_LABEL[rf?.stage ?? view.stage],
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
      if (kind === 'visual-layout') job.params = { ...job.params, visualLayoutRevision: VISUAL_LAYOUT_REVISION };
      if (kind !== 'visual-layout' && job.attempts < MAX_RENDER_ATTEMPTS) {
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
    // человеческим языком и коротко; этап, кадр, память и исходный текст ошибки — в «Подробнее»
    const message = kind === 'visual-layout' ? esc(reason.split('; ')[0]!.slice(0, 140)) : humanError(kind, `${reason} ${raw}`);
    const text = `⚠️ ${qt(j.title)} не собран: ${message}`;
    const details = [
      `⚠️ <b>Рендер «${esc(j.title)}» не удался</b>`,
      `Этап: ${esc(diagnosis.stage)}${diagnosis.totalFrames ? ` · кадр ${diagnosis.frame} из ${diagnosis.totalFrames}` : ''}`,
      `Причина: ${esc(reason)}`,
      `Текст ошибки: <code>${esc(raw.slice(0, 300))}</code>`,
      `Время до ошибки: ${fmtDur(diagnosis.elapsedSec * 1000)}${diagnosis.peakGroupRssMb ? ` · пик памяти рендера ${diagnosis.peakGroupRssMb} МБ` : ''}${diagnosis.peakContainerMb ? `, контейнера ${diagnosis.peakContainerMb} МБ` : ''}`,
      '',
      kind === 'visual-layout' ? 'Сценарий и кеш озвучки сохранены. Для новой попытки нужна исправленная композиция.' : 'Автоматический повтор не выполняется. Сценарий, утверждение и история сохранены; повтор не создаёт дубликат и не оплачивает уже озвученные реплики.',
    ].join('\n');
    if (msgId !== undefined) {
      const st = this.d.store.snapshot();
      const b = Object.values(st.batches ?? {}).find((x) => x.jobIds.includes(j.jobId));
      await this.d.messenger.edit(this.d.ownerChatId, msgId, b ? batchText(st, b) : view.text(head, '❌ Остановлено.')).catch(() => {});
    }
    const kb = [...this.d.app.projectButtons(p), [await this.d.store.detailsButton(details)]];
    await this.d.messenger.send(this.d.ownerChatId, text, { inline_keyboard: kb }).catch((err: unknown) => this.log(`сообщение об ошибке не отправлено: ${redact((err as Error).message)}`));
  }
}
