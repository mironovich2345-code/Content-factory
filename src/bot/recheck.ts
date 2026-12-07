import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import { syncVoiced, type ProduceOptions } from '../production/produce.js';
import { applyLook } from '../video/engine/lookFit.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { videoGate, videoReviewBlock } from '../qc/gate.js';
import { runQc } from '../qc/qc.js';
import { qcForecast, qcProductionBlock } from '../qc/providers.js';
import { summarize, type QcSummary } from '../qc/summary.js';
import type { Recognizer } from '../qc/asr.js';
import type { Activity } from '../qc/audio.js';
import { retryTokens, type VisionReviewer } from '../qc/vision.js';
import { visualLayoutProblems } from '../qc/visualLayout.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { Ledger } from '../core/ledger.js';
import type { Messenger } from './telegram.js';
import type { BotStore } from './store.js';
import { sha256File } from './compare.js';
import { esc } from './telegram.js';

/** Финальная раскадровка (после синхронизации с озвучкой), по которой проверялся ролик: нужна для положения кадров выборки. */
export const qcEpisodeFile = (dataDir: string, projectId: string, sha256: string): string => path.join(dataDir, 'qc', `${projectId}-${sha256.slice(0, 12)}.episode.json`);

export interface RecheckDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  ownerChatId: number;
  speechkit?: ProduceOptions['speechkit'];
  qc?: { vision?: VisionReviewer; recognizer?: Recognizer | ((a: Activity) => Recognizer) };
  /** Автопилот: переоценка ролика после повторной проверки (разблокировка, выдача, доработка). */
  onDone?: (projectId: string) => Promise<void> | void;
  /** Геометрия финальной раскадровки (в тестах подменяется); по умолчанию — штатная проверка. */
  layoutProblems?: (episode: EpisodeT) => string[];
  log?: (l: string) => void;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * CF-07.2: повторная ИИ-проверка готового видео. Использует существующий MP4 (хеш сверяется с сохранённым),
 * сохранённую транскрипцию (кеш QC по sha256) и финальную раскадровку; рендера и озвучки нет.
 * Платный здесь только анализ кадров, в пределах QC_BUDGET_RUB, через BudgetGuard. Порог QC_MIN_SCORE_FLOOR и
 * критические ограничения те же. Прерванная перезапуском проверка автоматически не повторяется (платный шаг).
 */
export class QcRechecker {
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly log: (l: string) => void;
  constructor(private readonly d: RecheckDeps) {
    this.log = d.log ?? (() => {});
  }

  async drain(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight.values()]);
  }

  /** После перезапуска: проверки в статусе running прерваны — отмечаются interrupted, автоплатежа нет. */
  async recover(): Promise<string[]> {
    return this.d.store.tx((s) => {
      const out: string[] = [];
      for (const p of Object.values(s.projects)) {
        if (p.video?.qcRecheck?.status === 'running') {
          p.video.qcRecheck = { ...p.video.qcRecheck, status: 'interrupted', finishedAt: this.d.store.nowIso(), note: 'прервана перезапуском; повторить можно командой /recheck' };
          out.push(p.id);
        }
      }
      return out;
    });
  }

  async start(projectId: string): Promise<{ ok: true } | { error: string }> {
    const st = this.d.store.snapshot();
    const p = st.projects[projectId];
    const v = p?.video;
    if (!p || !v || p.supersededAt) return { error: 'Готового видео у ролика нет' };
    if (!existsSync(v.file)) return { error: 'Файл видео не найден на Volume' };
    if (!videoReviewBlock(v)) return { error: 'Проверка этого видео уже пройдена' };
    if (v.qcRecheck?.status === 'running' || this.inflight.has(projectId)) return { error: 'Повторная проверка уже идёт' };
    if (Object.values(st.jobs).some((j) => j.projectId === p.id && (j.status === 'queued' || j.status === 'running'))) return { error: 'Сначала дождитесь окончания сборки' };
    if (!this.d.env.QC_ENABLED) return { error: 'Автопроверка выключена (QC_ENABLED=false)' };
    const block = qcProductionBlock(this.d.env, v.durationSec);
    if (block) return { error: block };
    const guard = new BudgetGuard(limitsFromEnv(this.d.env), Ledger.inDataDir(this.d.env.CF_DATA_DIR));
    const gb = guard.precheckTotal(qcForecast(this.d.env, v.durationSec).visionRub, true);
    if (gb) return { error: gb };
    const sha = await sha256File(v.file);
    if (sha !== v.sha256) return { error: 'Хеш файла не совпадает с сохранённым — видео изменено, повторная проверка не выполняется' };
    const attempts = (v.qcRecheck?.attempts ?? 0) + 1;
    await this.d.store.tx((s) => {
      s.projects[projectId]!.video!.qcRecheck = { status: 'running', startedAt: this.d.store.nowIso(), attempts };
    });
    const run = this.run(projectId, attempts)
      .catch((e: unknown) => this.log(`повторная проверка ${projectId}: ${redact((e as Error).message)}`))
      .finally(() => this.inflight.delete(projectId));
    this.inflight.set(projectId, run);
    return { ok: true };
  }

  private async episodeFor(projectId: string): Promise<EpisodeT> {
    const p = this.d.store.snapshot().projects[projectId]!;
    const v = p.video!;
    const saved = qcEpisodeFile(this.d.env.CF_DATA_DIR, projectId, v.sha256);
    if (existsSync(saved)) return JSON.parse(readFileSync(saved, 'utf8')) as EpisodeT;
    // видео собрано до CF-07.2: финальная раскадровка восстанавливается по оплаченной озвучке из кеша (0 ₽), без рендера
    const ver = p.versions.find((x) => x.v === v.version);
    const sk = this.d.speechkit;
    if (!ver || !sk) throw new Error('нет версии сценария или адаптера озвучки для восстановления раскадровки');
    const fit = applyLook(ver.episode, this.d.store.snapshot().look?.id ?? this.d.env.GENNADY_LOOK);
    const sync = await syncVoiced({ env: this.d.env, episode: fit.episode, projectId, dataDir: this.d.env.CF_DATA_DIR, speechkit: sk, cachedVoiceOnly: true, budget: { remainingRub: () => 0, spend: async () => {} } });
    mkdirSync(path.dirname(saved), { recursive: true });
    writeFileSync(saved, JSON.stringify(sync.episode));
    return sync.episode;
  }

  private async run(projectId: string, attempts: number): Promise<void> {
    const snap = this.d.store.snapshot().projects[projectId]!;
    const prev = snap.video!.qc;
    const v = snap.video!;
    const workDir = path.join(this.d.store.dir, 'work', `${projectId}-recheck-${attempts}`);
    let note: string | undefined;
    let verdictText: string;
    try {
      const episode = await this.episodeFor(projectId);
      // после остановки по лимиту токенов — сразу увеличенный лимит (если укладывается в бюджет), иначе штатный
      const startTokens = prev?.stop?.reason === 'max_output_tokens' ? Math.max(this.d.env.QC_MAX_OUTPUT_TOKENS, retryTokens(prev.stop.limit)) : this.d.env.QC_MAX_OUTPUT_TOKENS;
      let spent = 0;
      const reportFile = path.join(this.d.env.CF_DATA_DIR, 'qc', `${projectId}-${v.sha256.slice(0, 12)}.json`);
      const r = await runQc({
        env: this.d.env,
        file: v.file,
        sha256: v.sha256,
        episode,
        workDir,
        cacheDir: path.join(this.d.env.CF_DATA_DIR, 'cache', 'qc'),
        vision: this.d.qc?.vision,
        recognizer: this.d.qc?.recognizer,
        videoId: projectId,
        visualLayout: (this.d.layoutProblems ?? visualLayoutProblems)(episode),
        visionMaxTokens: startTokens,
        repeat: true,
        budget: { remainingRub: () => this.d.env.QC_BUDGET_RUB - spent, spend: async (rub) => void (spent += rub) },
      });
      mkdirSync(path.dirname(reportFile), { recursive: true });
      writeFileSync(reportFile, JSON.stringify(r, null, 2));
      const sum = summarize(r, reportFile);
      const merged: QcSummary = { ...sum, costRub: round2((prev?.costRub ?? 0) + sum.costRub), visionRub: round2((prev?.visionRub ?? 0) + sum.visionRub), asrRub: Math.max(prev?.asrRub ?? 0, sum.asrRub) };
      const gate = videoGate(r);
      await this.d.store.tx((s) => {
        const x = s.projects[projectId]!;
        x.video!.qc = merged;
        x.video!.gate = gate;
        x.video!.qcRecheck = { status: 'done', startedAt: x.video!.qcRecheck?.startedAt ?? this.d.store.nowIso(), finishedAt: this.d.store.nowIso(), attempts };
        if (x.autopilot) {
          if (videoReviewBlock(x.video)) x.autopilot.blocked = { sha: v.sha256, reason: (videoReviewBlock(x.video) ?? '').slice(0, 160) };
          else delete x.autopilot.blocked;
        }
      });
      this.d.store.event('qc.recheck', { projectId, verdict: r.verdict, score: r.score, costRub: r.costRub });
      const ok = !videoReviewBlock(this.d.store.snapshot().projects[projectId]!.video);
      verdictText = ok ? `✅ Повторная проверка ${projectId} пройдена: ${r.score}/100. Расходы на проверку: ${r.costRub.toFixed(2)} ₽ (озвучка и рендер не повторялись).` : `⛔ Повторная проверка ${projectId} не пройдена: ${esc(videoReviewBlock(this.d.store.snapshot().projects[projectId]!.video) ?? r.verdict)}. Видео заблокировано, публикация запрещена. Расходы: ${r.costRub.toFixed(2)} ₽. Посмотреть вручную: /getvideo ${projectId}`;
    } catch (e) {
      note = redact((e as Error).message ?? String(e)).slice(0, 200);
      await this.d.store.tx((s) => {
        const x = s.projects[projectId]?.video;
        if (x) x.qcRecheck = { status: 'failed', startedAt: x.qcRecheck?.startedAt ?? this.d.store.nowIso(), finishedAt: this.d.store.nowIso(), attempts, note };
      });
      verdictText = `⚠️ Повторная проверка ${projectId} не выполнена: ${esc(note)}`;
    }
    await this.d.messenger.send(this.d.ownerChatId, verdictText).catch(() => {});
    await this.d.onDone?.(projectId);
  }
}
