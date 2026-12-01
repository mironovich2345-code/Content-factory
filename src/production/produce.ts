import path from 'node:path';
import type { Env } from '../config/env.js';
import { computeEnvelope } from '../video/engine/envelope.js';
import { checkEpisode } from '../video/engine/validate.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { buildVoiceTrack, hasRubberband, type MixLevels, type MixResult, mixAudio, muxAudio } from './mix.js';
import { checkSpeechLayout, checkTimedVisuals, retimeEpisode, type RetimedLine } from './retime.js';
import { planSfx, type SfxCue } from './sfxPlan.js';
import { voiceEpisode, type VoicedLine, type VoicingDeps } from './voicing.js';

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
}

export async function produceVoiced(o: ProduceOptions): Promise<ProduceResult> {
  const t0 = Date.now();
  o.onStage?.('voice');
  const rb = await hasRubberband();
  const voiced = await voiceEpisode(o.episode, { env: o.env, speechkit: o.speechkit, dataDir: o.dataDir, hasRubberband: rb, projectId: o.projectId, budget: o.budget, onLine: o.onLine });
  // если ролик с паузами длиннее 45 с — паузы сокращаются; реплики не обрезаются и не ускоряются
  const timings = voiced.lines.map((l) => ({ scene: l.scene, line: l.line, durationSec: l.durationSec }));
  let episode!: EpisodeT;
  let timeline!: RetimedLine[];
  let errors: string[] = [];
  for (const pauseScale of [1, 0.6, 0.3, 0]) {
    ({ episode, lines: timeline } = retimeEpisode(o.episode, timings, { pauseScale }));
    errors = [...checkSpeechLayout(episode, timeline), ...checkTimedVisuals(o.episode, episode), ...checkEpisode(episode).errors];
    if (!errors.length) break;
  }
  if (errors.length) throw new Error(`после синхронизации с озвучкой: ${errors.slice(0, 3).join('; ')}`);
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
  return { episode, lines: voiced.lines, timeline, sfx, audio, costRub: voiced.costRub, cachedLines: voiced.cachedLines, durationSec: duration, voiceMs, mixMs: Date.now() - t1 };
}
