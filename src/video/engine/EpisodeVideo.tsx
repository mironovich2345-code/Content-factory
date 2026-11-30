import type React from 'react';
import { AbsoluteFill, Audio, interpolate, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Character } from '../characters/Character.js';
import { CHARACTERS } from '../characters/specs.js';
import { Location } from '../locations/Locations.js';
import { Prop, wrapText } from '../props/Props.js';
import { EMOTION_PARAMS } from '../rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS } from '../rig/poses.js';
import { ensureFonts } from '../style/fonts.js';
import { FONT_FAMILY, PALETTE as P, STROKE } from '../style/tokens.js';
import { type Platform, resolveCta } from './cta.js';
import { type ActorState, easeInOut, sampleActor, sampleCamera, sceneStarts } from './sample.js';
import type { EpisodeT, PropItemT, SceneT } from './schema.js';

export interface EpisodeProps {
  episode: EpisodeT;
  platform: Platform;
  /** Огибающая громкости аудио по кадрам (0…1). Без неё рот анимируется процедурно. */
  envelope?: number[];
  [key: string]: unknown;
}

const FADE_FRAMES = 10;

// ---------------------------------------------------------------- актёр

function Poof({ age }: { age: number }) {
  if (age < 0 || age > 0.7) return null;
  const k = age / 0.7;
  return (
    <g opacity={1 - k}>
      {[0, 1, 2, 3, 4, 5, 6].map((i) => {
        const a = (i / 7) * Math.PI * 2;
        const r = 120 + k * 260;
        return <circle key={i} cx={Math.cos(a) * r} cy={-500 + Math.sin(a) * r * 0.8} r={70 * (1 - k * 0.5)} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.thin} />;
      })}
    </g>
  );
}

function ActorView({ s, uid }: { s: ActorState; uid: string }) {
  const vanish = s.poofAge !== null ? Math.max(0, 1 - s.poofAge / 0.25) : 1;
  const opacity = s.opacity * vanish;
  return (
    <g transform={`translate(${s.x} ${s.y})`}>
      {opacity > 0.01 && (
        <g opacity={opacity} transform={`scale(${s.scale * s.facing * (0.85 + 0.15 * vanish)} ${s.scale * (0.85 + 0.15 * vanish)})`}>
          <Character spec={s.spec} face={s.face} pose={s.pose} hands={s.hands} motion={s.motion} uid={uid} />
        </g>
      )}
      {s.poofAge !== null && (
        <g transform={`scale(${s.scale})`}>
          <Poof age={s.poofAge} />
        </g>
      )}
    </g>
  );
}

// ---------------------------------------------------------------- реквизит

function propProgress(p: PropItemT, t: number): number | undefined {
  const q = p.params;
  if (q.progressFrom === undefined && q.progressTo === undefined) return undefined;
  const from = q.progressFrom ?? 0;
  const to = q.progressTo ?? 1;
  const st = q.progressStart ?? p.appear.t;
  const en = q.progressEnd ?? st + 1.2;
  return from + (to - from) * easeInOut((t - st) / Math.max(0.01, en - st));
}

function PropView({ p, t, fps }: { p: PropItemT; t: number; fps: number }) {
  if (t < p.appear.t) return null;
  const local = (t - p.appear.t) * fps;
  let scale = 1;
  let opacity = 1;
  let dy = 0;
  let dx = 0;
  const sp = spring({ frame: local, fps, config: { damping: 12, stiffness: 140 } });
  switch (p.appear.anim) {
    case 'pop':
      scale = sp;
      break;
    case 'fade':
      opacity = Math.min(1, local / 12);
      break;
    case 'drop':
      dy = (1 - sp) * -900;
      break;
    case 'slide':
      dx = (1 - sp) * 1200;
      break;
  }
  if (p.disappear && t >= p.disappear.t) {
    const k = Math.min(1, ((t - p.disappear.t) * fps) / 10);
    if (p.disappear.anim === 'fade') opacity *= 1 - k;
    else scale *= 1 - k;
    if (k >= 1) return null;
  }
  const alert = p.params.alert || (p.params.alertAt !== undefined && t >= p.params.alertAt);
  return (
    <g opacity={opacity} transform={`translate(${p.x + dx} ${p.y + dy}) rotate(${p.rotate}) scale(${p.scale * scale})`}>
      <Prop type={p.type} text={p.params.text} values={p.params.values} alert={alert} progress={propProgress(p, t)} t={t} />
    </g>
  );
}

// ---------------------------------------------------------------- надписи, счётчики, субтитры

function Caption({ text, style, x, y, age, d }: { text: string; style: 'title' | 'label' | 'stamp'; x: number; y: number; age: number; d: number }) {
  const inK = easeInOut(age / 0.3);
  const outK = easeInOut((d - age) / 0.25);
  const k = Math.min(inK, outK);
  if (style === 'stamp') {
    const s = 1.6 - 0.6 * easeInOut(age / 0.2);
    return (
      <g opacity={k} transform={`translate(${x} ${y}) rotate(-8) scale(${s})`}>
        <rect x={-text.length * 22 - 40} y={-62} width={text.length * 44 + 80} height={110} rx={10} fill="none" stroke={P.red} strokeWidth={12} />
        <text x={0} y={18} textAnchor="middle" fontSize={68} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red} letterSpacing={4}>
          {text}
        </text>
      </g>
    );
  }
  const lines = wrapText(text, style === 'title' ? 16 : 24);
  const fs = style === 'title' ? 78 : 50;
  const w = Math.min(980, Math.max(...lines.map((l) => [...l].length)) * fs * 0.62 + 80);
  const h = lines.length * fs * 1.18 + 50;
  return (
    <g opacity={k} transform={`translate(${x} ${y + (1 - inK) * 30})`}>
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={14} fill={style === 'title' ? P.ink : P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
      {lines.map((l, i) => (
        <text key={i} x={0} y={-h / 2 + 25 + fs * 0.95 + i * fs * 1.18} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={style === 'title' ? P.creamLight : P.ink}>
          {l}
        </text>
      ))}
    </g>
  );
}

export function formatNumber(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Переносы субтитров: не более 3 строк по ~26 символов (Montserrat 800, 54 px, ширина 940 px). */
export const SUBTITLE = { fontSize: 54, maxChars: 26, maxLines: 3, y: 1300, yTop: 250 } as const;

export function subtitleLines(text: string): string[] {
  return wrapText(text, SUBTITLE.maxChars);
}

function Subtitle({ speaker, text, age, d, top }: { speaker: string; text: string; age: number; d: number; top: boolean }) {
  const k = Math.min(easeInOut(age / 0.15), easeInOut((d - age) / 0.15));
  const lines = subtitleLines(text);
  const fs = SUBTITLE.fontSize;
  const h = lines.length * fs * 1.2 + 60;
  const Y = top ? SUBTITLE.yTop : SUBTITLE.y;
  return (
    <g opacity={k}>
      <rect x={70} y={Y} width={940} height={h} rx={18} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
      <rect x={100} y={Y - 30} width={Math.max(160, [...speaker].length * 22 + 48)} height={54} rx={10} fill={P.red} stroke={P.ink} strokeWidth={STROKE.thin} />
      <text x={124} y={Y + 6} fontSize={30} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
        {speaker.toUpperCase()}
      </text>
      {lines.map((l, i) => (
        <text key={i} x={540} y={Y + 30 + fs + i * fs * 1.2} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
          {l}
        </text>
      ))}
    </g>
  );
}

// ---------------------------------------------------------------- сцена

export function SceneView({ ep, scene, startSec, envelope }: { ep: EpisodeT; scene: SceneT; startSec: number; envelope?: number[] }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cam = sampleCamera(scene, t);
  const shakeX = cam.shake * Math.sin(t * 61) * 14;
  const shakeY = cam.shake * Math.cos(t * 47) * 10;
  const env = envelope ? { values: envelope, fps, offsetSec: startSec } : undefined;
  const actors = scene.actors.map((a) => sampleActor(ep, scene, a, t, env)).sort((a, b) => a.z - b.z || a.y - b.y);
  const back = scene.props.filter((p) => p.layer === 'back');
  const front = scene.props.filter((p) => p.layer === 'front');
  const castName = (ref: string) => CHARACTERS[ep.cast.find((c) => c.id === ref)?.character ?? 'gennady']?.name ?? ref;
  const activeLine = scene.lines.find((l) => t >= l.t && t <= l.t + l.d);

  // переход входа
  const tf = frame;
  let enterOpacity = 1;
  let enterScale = 1;
  let wipe: number | null = null;
  if (scene.transitionIn === 'fade') enterOpacity = Math.min(1, tf / FADE_FRAMES);
  if (scene.transitionIn === 'zoom') {
    enterOpacity = Math.min(1, tf / FADE_FRAMES);
    enterScale = interpolate(tf, [0, 14], [1.18, 1], { extrapolateRight: 'clamp' });
  }
  if (scene.transitionIn === 'wipe' && tf < 14) wipe = easeInOut(tf / 14);

  const content = (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%" style={{ display: 'block' }}>
      <g transform={`translate(540 960) scale(${enterScale}) translate(-540 -960)`}>
        <g transform={`translate(${540 + shakeX} ${960 + shakeY}) scale(${cam.zoom}) translate(${-cam.x} ${-cam.y})`}>
          <Location id={scene.location} t={t} />
          {back.map((p) => (
            <PropView key={p.id} p={p} t={t} fps={fps} />
          ))}
          {actors.map((s) => (
            <ActorView key={s.ref} s={s} uid={`${scene.id}-${s.ref}`} />
          ))}
          {front.map((p) => (
            <PropView key={p.id} p={p} t={t} fps={fps} />
          ))}
        </g>
      </g>
      {scene.counters.map((c, i) =>
        t >= c.t ? (
          <g key={i} transform={`translate(${c.x} ${c.y})`}>
            <text textAnchor="middle" fontSize={118} fontWeight={800} fontFamily={FONT_FAMILY} fill={c.color === 'red' ? P.red : P.ink} stroke={P.creamLight} strokeWidth={10} paintOrder="stroke">
              {c.prefix}
              {formatNumber(c.from + (c.to - c.from) * easeInOut((t - c.t) / c.d))}
              {c.suffix}
            </text>
          </g>
        ) : null,
      )}
      {scene.captions.map((c, i) => (t >= c.t && t <= c.t + c.d ? <Caption key={i} text={c.text} style={c.style} x={c.x} y={c.y} age={t - c.t} d={c.d} /> : null))}
      {ep.subtitles.enabled && activeLine && <Subtitle speaker={castName(activeLine.actor)} text={activeLine.text} age={t - activeLine.t} d={activeLine.d} top={scene.subtitlePosition === 'top'} />}
    </svg>
  );

  return (
    <AbsoluteFill style={{ backgroundColor: P.cream, opacity: enterOpacity }}>
      {content}
      {wipe !== null && (
        <svg viewBox="0 0 1080 1920" width="100%" height="100%" style={{ position: 'absolute', inset: 0 }}>
          <rect x={-600 + wipe * 2400} y={-200} width={420} height={2400} fill={P.red} transform="skewX(-12)" />
          <rect x={-600 + wipe * 2400 + 420} y={-200} width={2400} height={2400} fill={P.cream} transform="skewX(-12)" />
        </svg>
      )}
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- финальная карточка CTA

function CtaCard({ ep, platform }: { ep: EpisodeT; platform: Platform }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cta = resolveCta(ep, platform);
  const pop = spring({ frame, fps, config: { damping: 11, stiffness: 120 } });
  const gennady = CHARACTERS.gennady!;
  const lines = wrapText(cta.text, 20);
  return (
    <AbsoluteFill style={{ backgroundColor: P.cream, opacity: Math.min(1, frame / 8) }}>
      <svg viewBox="0 0 1080 1920" width="100%" height="100%">
        <Location id="abstract" t={t} />
        <g transform="translate(330 1640) scale(0.78)">
          <Character
            spec={gennady}
            face={EMOTION_PARAMS[cta.commercial ? 'confident' : 'pleased']}
            pose={POSE_PARAMS[cta.commercial ? 'point' : 'explain']}
            hands={POSE_HANDS[cta.commercial ? 'point' : 'explain']}
            motion={{ t, blink: 0, headTurn: 0.25, talk: 0, walk: null, lookX: 0.4, lookY: 0, browBounce: 0 }}
            uid="cta"
          />
        </g>
        {cta.commercial && (
          <g transform={`translate(760 760) scale(${pop})`}>
            <rect x={-230} y={-120} width={460} height={220} rx={24} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
            <text x={0} y={46} textAnchor="middle" fontSize={150} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
              {cta.keyword}
            </text>
          </g>
        )}
        <g transform={`translate(540 ${cta.commercial ? 340 : 520})`} opacity={Math.min(1, frame / 12)}>
          {lines.map((l, i) => (
            <text key={i} x={0} y={i * 72} textAnchor="middle" fontSize={60} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
              {l}
            </text>
          ))}
        </g>
      </svg>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- эпизод

export function EpisodeVideo({ episode, platform, envelope }: EpisodeProps) {
  ensureFonts();
  const { fps } = useVideoConfig();
  const starts = sceneStarts(episode);
  const total = episode.scenes.reduce((a, s) => a + s.duration, 0);
  const cta = resolveCta(episode, platform);
  return (
    <AbsoluteFill style={{ backgroundColor: P.cream }}>
      {episode.scenes.map((s, i) => {
        const from = Math.round(starts[i]! * fps);
        const next = episode.scenes[i + 1];
        const overlap = next && next.transitionIn !== 'cut' ? FADE_FRAMES : 0;
        return (
          <Sequence key={s.id} from={from} durationInFrames={Math.round(s.duration * fps) + overlap} name={s.id}>
            <SceneView ep={episode} scene={s} startSec={starts[i]!} envelope={envelope} />
          </Sequence>
        );
      })}
      {cta.show && (
        <Sequence from={Math.round(total * fps)} durationInFrames={Math.round(episode.cta.duration * fps)} name="cta">
          <CtaCard ep={episode} platform={platform} />
        </Sequence>
      )}
      {episode.audio && <Audio src={staticFile(episode.audio.src)} />}
    </AbsoluteFill>
  );
}

export type { React };
