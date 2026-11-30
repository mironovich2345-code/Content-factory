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
import { type CaptionStyle, layoutCaption, layoutCounter } from './layout.js';
import { type ActorState, easeInOut, sampleActor, sampleCamera, sceneStarts } from './sample.js';
import type { EpisodeT, PropItemT, SceneT } from './schema.js';

export interface EpisodeProps {
  episode: EpisodeT;
  platform: Platform;
  /** Площадки с подтверждённой интеграцией ChatPlace (передаются при рендере из CHATPLACE_CONFIRMED_PLATFORMS). */
  chatplaceConfirmed?: Platform[];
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

function Mark({ kind, age }: { kind: string; age: number }) {
  const k = Math.min(1, age / 0.18);
  const s = 0.4 + 0.6 * k + Math.sin(Math.min(1, age / 0.4) * Math.PI) * 0.15;
  const bob = Math.sin(age * 5) * 6;
  const txt = (t: string, color: string) => (
    <text x={0} y={30} textAnchor="middle" fontSize={130} fontWeight={800} fontFamily={FONT_FAMILY} fill={color} stroke={P.ink} strokeWidth={6} paintOrder="stroke">
      {t}
    </text>
  );
  let body: React.ReactNode;
  switch (kind) {
    case '!':
      body = txt('!', P.red);
      break;
    case '?':
      body = txt('?', P.creamLight);
      break;
    case '!?':
      body = txt('!?', P.red);
      break;
    case 'zzz':
      body = txt('z z', P.creamLight);
      break;
    case '...':
      body = (
        <g>
          <ellipse cx={0} cy={-10} rx={110} ry={62} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
          {[-40, 0, 40].map((x, i) => (
            <circle key={i} cx={x} cy={-10} r={12} fill={P.ink} opacity={0.4 + 0.6 * ((Math.floor(age * 4) % 3) === i ? 1 : 0)} />
          ))}
        </g>
      );
      break;
    case 'anger':
      body = (
        <g transform="rotate(10)">
          {[0, 90, 180, 270].map((a) => (
            <path key={a} transform={`rotate(${a})`} d="M 14 -14 Q 40 -24 46 -50" fill="none" stroke={P.red} strokeWidth={16} strokeLinecap="round" />
          ))}
        </g>
      );
      break;
    case 'idea':
      body = (
        <g>
          {[-60, -30, 0, 30, 60].map((a) => (
            <line key={a} transform={`rotate(${a})`} x1={0} y1={-90} x2={0} y2={-120} stroke={P.red} strokeWidth={10} strokeLinecap="round" />
          ))}
          <circle cx={0} cy={-20} r={56} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
          <rect x={-24} y={30} width={48} height={30} rx={6} fill={P.grey400} stroke={P.ink} strokeWidth={STROKE.thin} />
        </g>
      );
      break;
    default:
      return null;
  }
  return <g transform={`translate(0 ${bob}) scale(${s})`}>{body}</g>;
}

function ActorView({ s, uid }: { s: ActorState; uid: string }) {
  const vanish = s.poofAge !== null ? Math.max(0, 1 - s.poofAge / 0.25) : 1;
  const opacity = s.opacity * vanish;
  // реакция «пружинкой»: сжатие-растяжение с опорой на ступни
  let sy = 1;
  let sx = 1;
  if (s.popAge !== null && s.popAge < 0.45) {
    const k = s.popAge / 0.45;
    const amp = Math.sin(k * Math.PI * 2) * (1 - k) * 0.16;
    sy = 1 + amp;
    sx = 1 - amp * 0.6;
  }
  const headTop = s.spec.species === 'rabbit' ? 1260 : 1110;
  return (
    <g transform={`translate(${s.x} ${s.y})`}>
      {opacity > 0.01 && (
        <g opacity={opacity} transform={`scale(${s.scale * s.facing * sx * (0.85 + 0.15 * vanish)} ${s.scale * sy * (0.85 + 0.15 * vanish)})`}>
          <Character spec={s.spec} face={s.face} pose={s.pose} hands={s.hands} motion={s.motion} uid={uid} />
        </g>
      )}
      {opacity > 0.5 && s.mark && (
        <g transform={`translate(${70 * s.scale} ${-headTop * s.scale * sy}) scale(${s.scale})`}>
          <Mark kind={s.mark.kind} age={s.mark.age} />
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

// ---------------------------------------------------------------- эффекты

function StageEffect({ e, t }: { e: SceneT['effects'][number]; t: number }) {
  const age = t - e.t;
  if (age < 0 || age > e.d) return null;
  const k = age / e.d;
  if (e.type === 'impact') {
    return (
      <g transform={`translate(${e.x} ${e.y})`} opacity={1 - k}>
        {Array.from({ length: 14 }, (_, i) => {
          const a = (i / 14) * 360;
          const r1 = 120 + k * 160;
          return <line key={i} transform={`rotate(${a})`} x1={0} y1={-r1} x2={0} y2={-r1 - 90 - (i % 2) * 50} stroke={i % 3 ? P.ink : P.red} strokeWidth={14} strokeLinecap="round" />;
        })}
      </g>
    );
  }
  if (e.type === 'speedlines') {
    return (
      <g opacity={Math.min(1, (1 - k) * 2)}>
        {Array.from({ length: 12 }, (_, i) => {
          const y = e.y - 400 + i * 70;
          const x = -300 + ((i * 137 + age * 2400) % 1900);
          return <line key={i} x1={x} y1={y} x2={x + 260 + (i % 3) * 80} y2={y} stroke={P.grey400} strokeWidth={10} strokeLinecap="round" />;
        })}
      </g>
    );
  }
  return null;
}

// ---------------------------------------------------------------- надписи, счётчики, субтитры

function Caption({ text, style, x, y, age, d }: { text: string; style: CaptionStyle; x: number; y: number; age: number; d: number }) {
  const inK = easeInOut(age / 0.3);
  const outK = easeInOut((d - age) / 0.25);
  const k = Math.min(inK, outK);
  const L = layoutCaption(text, style, x);
  if (style === 'stamp') {
    const s = 1.4 - 0.4 * easeInOut(age / 0.2);
    return (
      <g opacity={k} transform={`translate(${x} ${y}) rotate(${L.rotate}) scale(${s})`}>
        <rect x={-L.w / 2} y={-L.h / 2} width={L.w} height={L.h} rx={10} fill="none" stroke={P.red} strokeWidth={12} />
        <text x={0} y={L.fs * 0.36} textAnchor="middle" fontSize={L.fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red} letterSpacing={L.letterSpacing}>
          {text}
        </text>
      </g>
    );
  }
  const fs = L.fs;
  return (
    <g opacity={k} transform={`translate(${x} ${y + (1 - inK) * 30})`}>
      <rect x={-L.w / 2} y={-L.h / 2} width={L.w} height={L.h} rx={14} fill={style === 'title' ? P.ink : P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
      {L.lines.map((l, i) => (
        <text key={i} x={0} y={-L.h / 2 + 25 + fs * 0.95 + i * fs * 1.18} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={style === 'title' ? P.creamLight : P.ink}>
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
        <g transform={`translate(${540 + shakeX} ${960 + shakeY}) rotate(${cam.rotate}) scale(${cam.zoom}) translate(${-cam.x} ${-cam.y})`}>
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
          {scene.effects.map((e, i) => (
            <StageEffect key={i} e={e} t={t} />
          ))}
        </g>
      </g>
      {scene.counters.map((c, i) => {
        if (t < c.t) return null;
        const label = `${c.prefix}${formatNumber(c.from + (c.to - c.from) * easeInOut((t - c.t) / c.d))}${c.suffix}`;
        const final = `${c.prefix}${formatNumber(c.to)}${c.suffix}`;
        const fs = layoutCounter(final.length >= label.length ? final : label, c.x).fs;
        return (
          <g key={i} transform={`translate(${c.x} ${c.y})`}>
            <text textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={c.color === 'red' ? P.red : P.ink} stroke={P.creamLight} strokeWidth={10} paintOrder="stroke">
              {label}
            </text>
          </g>
        );
      })}
      {scene.captions.map((c, i) => (t >= c.t && t <= c.t + c.d ? <Caption key={i} text={c.text} style={c.style} x={c.x} y={c.y} age={t - c.t} d={c.d} /> : null))}
      {scene.effects
        .filter((e) => e.type === 'flash' && t >= e.t && t <= e.t + e.d)
        .map((e, i) => (
          <rect key={`f${i}`} x={0} y={0} width={1080} height={1920} fill={P.creamLight} opacity={0.85 * (1 - (t - e.t) / e.d)} />
        ))}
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

function CtaCard({ ep, platform, chatplaceConfirmed }: { ep: EpisodeT; platform: Platform; chatplaceConfirmed?: Platform[] }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cta = resolveCta(ep, platform, { chatplaceConfirmed });
  const pop = spring({ frame, fps, config: { damping: 11, stiffness: 120 } });
  const gennady = CHARACTERS.gennady!;
  const lines = wrapText(cta.text, 20);
  const textY = cta.commercial ? 330 : 520;
  return (
    <AbsoluteFill style={{ backgroundColor: P.cream, opacity: Math.min(1, frame / 8) }}>
      <svg viewBox="0 0 1080 1920" width="100%" height="100%">
        <Location id="abstract" t={t} />
        <g transform="translate(330 1640) scale(0.78)">
          <Character
            spec={gennady}
            face={EMOTION_PARAMS[cta.commercial ? 'confident' : 'sarcastic']}
            pose={POSE_PARAMS[cta.commercial ? 'point' : 'crossArms']}
            hands={POSE_HANDS[cta.commercial ? 'point' : 'crossArms']}
            motion={{ t, blink: 0, headTurn: 0.25, talk: 0, walk: null, lookX: 0.4, lookY: 0, browBounce: 0 }}
            uid="cta"
          />
        </g>
        {cta.mechanism === 'chatplace' && cta.keyword && (
          <g transform={`translate(760 760) scale(${pop})`}>
            <rect x={-230} y={-120} width={460} height={220} rx={24} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
            <text x={0} y={46} textAnchor="middle" fontSize={150} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
              {cta.keyword}
            </text>
          </g>
        )}
        {cta.mechanism === 'link' && cta.productTitle && (
          <g transform={`translate(740 800) scale(${pop})`}>
            <rect x={-280} y={-150} width={560} height={300} rx={24} fill={P.ink} stroke={P.ink} strokeWidth={STROKE.main} />
            <rect x={-280} y={-150} width={560} height={26} rx={12} fill={P.red} />
            <text x={0} y={-30} textAnchor="middle" fontSize={76} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
              {cta.productTitle}
            </text>
            {wrapText(cta.productSubtitle ?? '', 22).map((l, i) => (
              <text key={i} x={0} y={40 + i * 46} textAnchor="middle" fontSize={36} fontWeight={600} fontFamily={FONT_FAMILY} fill={P.grey200}>
                {l}
              </text>
            ))}
          </g>
        )}
        <g transform={`translate(540 ${textY})`} opacity={Math.min(1, frame / 12)}>
          {lines.map((l, i) => {
            const fs = layoutCounter(l, 540, 60, 40).fs;
            return (
              <text key={i} x={0} y={i * 72} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
                {l}
              </text>
            );
          })}
        </g>
      </svg>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- эпизод

export function EpisodeVideo({ episode, platform, envelope, chatplaceConfirmed }: EpisodeProps) {
  ensureFonts();
  const { fps } = useVideoConfig();
  const starts = sceneStarts(episode);
  const total = episode.scenes.reduce((a, s) => a + s.duration, 0);
  const cta = resolveCta(episode, platform, { chatplaceConfirmed });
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
          <CtaCard ep={episode} platform={platform} chatplaceConfirmed={chatplaceConfirmed} />
        </Sequence>
      )}
      {episode.audio && <Audio src={staticFile(episode.audio.src)} />}
    </AbsoluteFill>
  );
}

export type { React };
