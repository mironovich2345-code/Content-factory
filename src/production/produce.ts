import path from 'node:path';
import { prepareVisualLayout, repairVisualLayout, VisualLayoutError, visualLayoutProblems } from '../qc/visualLayout.js';
import type { Env } from '../config/env.js';
import { computeEnvelope } from '../video/engine/envelope.js';
import { durationRange } from '../video/engine/validate.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import { buildVoiceTrack, hasRubberband, type MixLevels, type MixResult, mixAudio, muxAudio } from './mix.js';
import { checkSpeechLayout, checkTimedVisuals, retimeEpisode, type RetimedLine } from './retime.js';
import { planSfx, type SfxCue } from './sfxPlan.js';
import { applyTempo, voiceEpisode, type VoicedLine, type VoicingDeps } from './voicing.js';

/**
 * Полноценный мультфильм со звуком (CF-03.3):
 * озвучка реплик → синхронизация сцен с фактической длительностью → дорожка речи и огибающая рта →
 * рендер видео (тот же изолированный рендер) → эффекты и музыка → сведение с нормализацией → наложение на видео.
 * Немой предварительный MP4 отдельно не создаётся.
 */

export function mixLevels(env: Env): MixLevels {
  return { voiceDb: env.AUDIO_VOICE_GAIN_DB, sfxDb: env.AUDIO_SFX_GAIN_DB, musicDb: env.AUDIO_MUSIC_GAIN_DB, music: env.AUDIO_MUSIC_ENABLED, targetLufs: env.AUDIO_TARGET_LUFS, truePeakDb: env.AUDIO_TRUE_PEAK_DB };
}

export type ProductionStage = 'voice' | 'video' | 'mix';

export interface ProduceOptions {
  env: Env;
  episode: EpisodeT;
  projectId: string;
  /** Итоговый MP4 со звуком. */
  out: string;
  workDir: string;
  dataDir: string;
  speechkit: VoicingDeps['speechkit'];
  budget?: VoicingDeps['budget'];
  cachedVoiceOnly?: boolean;
  /** Рендер видео (без звука) по синхронизированному эпизоду и огибающей речи. */
  renderVideo: (episode: EpisodeT, envelope: number[], out: string) => Promise<void>;
  onStage?: (stage: ProductionStage, detail?: string) => void;
  onLine?: VoicingDeps['onLine'];
}

export interface ProduceResult {
  episode: EpisodeT;
  lines: VoicedLine[];
  timeline: RetimedLine[];
  sfx: SfxCue[];
  audio: MixResult;
  costRub: number;
  cachedLines: number;
  durationSec: number;
  voiceMs: number;
  mixMs: number;
  /** Применённое ускорение речи (1 — без ускорения). */
  tempo: number;
}

/** Предел мягкого ускорения речи: дальше LiveTTS звучит неестественно. */
export const MAX_TEMPO = 1.18;
/** Для сюжетных сценок с диалогами — осторожнее, чтобы реплики персонажей не звучали торопливо. */
export const MAX_TEMPO_STORY = 1.12;

/**
 * Озвучка (реплики из кеша или платно по бюджету) → темп → синхронизация раскадровки с фактической речью.
 * CF-07.2: выделено из produceVoiced, чтобы повторная проверка могла бесплатно восстановить финальную раскадровку
 * ролика по оплаченной озвучке (cachedOnly) без рендера и без новых платных запросов.
 */
export async function syncVoiced(o: Pick<ProduceOptions, 'env' | 'episode' | 'projectId' | 'dataDir' | 'speechkit' | 'cachedVoiceOnly' | 'budget' | 'onLine' | 'onStage'>) {
  const source = prepareVisualLayout(o.episode, 'до озвучки');
  o.onStage?.('voice');
  const rb = await hasRubberband();
  let tempoApplied = 1;
  const voiced = await voiceEpisode(o.episode, { env: o.env, speechkit: o.speechkit, dataDir: o.dataDir, hasRubberband: rb, projectId: o.projectId, cachedOnly: o.cachedVoiceOnly, budget: o.budget, onLine: o.onLine });
  // ролик длиннее предела формата (expert 60 с, story 45 с) — сначала мягкое ускорение речи (atempo, тон сохраняется:
  // expert ≤ ×1,18, story ≤ ×1,12), затем сжатие пауз. Реплики не обрезаются.
  {
    const max = durationRange(o.episode).max;
    const cap = o.episode.kind === 'expert' ? MAX_TEMPO : MAX_TEMPO_STORY;
    const original = voiced.lines;
    const measure = (ls: VoicedLine[]) => episodeDurationSec(retimeEpisode(source, ls.map((l) => ({ scene: l.scene, line: l.line, durationSec: l.durationSec }))).episode);
    let dur = measure(original);
    // темп подбирается за несколько шагов: ускоряется только речь, паузы и действие без слов остаются
    for (let i = 0; i < 4 && dur > max - 0.3 && tempoApplied < cap - 1e-3; i++) {
      const speech = original.reduce((a, l) => a + l.durationSec, 0);
      const cur = speech / tempoApplied;
      const need = dur - (max - 0.6);
      tempoApplied = Math.min(cap, tempoApplied * (cur / Math.max(1, cur - need)));
      voiced.lines = await applyTempo(original, tempoApplied, o.dataDir);
      dur = measure(voiced.lines);
    }
  }
  const timings = voiced.lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: l.durationSec, phrases: l.phrases }));
  let episode!: EpisodeT;
  let timeline!: RetimedLine[];
  let errors: string[] = [];
  for (const pauseScale of [1, 0.6, 0.3, 0]) {
    ({ episode, lines: timeline } = retimeEpisode(source, timings, { pauseScale }));
    episode = repairVisualLayout(episode);
    errors = [...checkSpeechLayout(episode, timeline), ...checkTimedVisuals(source, episode), ...visualLayoutProblems(episode)];
    if (!errors.length) break;
  }
  if (errors.length) throw new VisualLayoutError('после синхронизации', errors);
  return { source, voiced, tempoApplied, episode, timeline };
}

export async function produceVoiced(o: ProduceOptions): Promise<ProduceResult> {
  const t0 = Date.now();
  const { voiced, tempoApplied, episode, timeline } = await syncVoiced(o);
  const duration = episode.scenes.reduce((a, s) => a + s.duration, 0) + (episode.cta.enabled ? episode.cta.duration : 0);
  const voiceTrack = await buildVoiceTrack(
    timeline.map((t) => ({ file: voiced.lines.find((l) => l.scene === t.scene && l.line === t.line)!.file, atSec: t.startSec })),
    duration,
    o.workDir,
  );
  const envelope = await computeEnvelope(voiceTrack, 30);
  const voiceMs = Date.now() - t0;

  o.onStage?.('video');
  const video = path.join(o.workDir, 'video.mp4');
  await o.renderVideo(episode, envelope, video);

  o.onStage?.('mix');
  const t1 = Date.now();
  const sfx = planSfx(episode);
  const audio = await mixAudio({ voiceTrack, sfx, durationSec: duration, dataDir: o.dataDir, workDir: o.workDir, levels: mixLevels(o.env) });
  await muxAudio(video, audio.file, o.out);
  return { episode, lines: voiced.lines, timeline, sfx, audio, costRub: voiced.costRub, cachedLines: voiced.cachedLines, durationSec: duration, voiceMs, mixMs: Date.now() - t1, tempo: tempoApplied };
}
