import type React from 'react';
import { AbsoluteFill, Audio, Freeze, interpolate, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Character } from '../characters/Character.js';
import { CHARACTERS, specFor } from '../characters/specs.js';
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
import { ScreenInserts, screenAt } from './Screens.js';
import { bodyOnScreen, facesAt, markAnchor, overlaps } from './faces.js';
import { comedicTransition, GagLayer } from './Gags.js';
import { BlockLayer, blockActive, blockBox } from './Blocks.js';
import { EXPERT_SUB, linePhrases, phraseLines } from './phrases.js';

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

function ActorView({ s, uid, dark = false }: { s: ActorState; uid: string; dark?: boolean }) {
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
  if (s.squash > 0) {
    sy *= 1 - s.squash;
    sx *= 1 + s.squash * 0.6;
  }
  const anchor = markAnchor(s.spec, s.scale, s.rotate, sy, s.pose.sit * (s.spec.build.leg - 34) * 0.62 * (s.spec.look?.bodyY ?? 1));
  return (
    <g transform={`translate(${s.x} ${s.y})`}>
      {opacity > 0.01 && (
        <g opacity={opacity} filter={dark ? `url(#rim-${uid})` : undefined} transform={`rotate(${s.rotate}) scale(${s.scale * s.facing * sx * (0.85 + 0.15 * vanish)} ${s.scale * sy * (0.85 + 0.15 * vanish)})`}>
          {dark && (
            // CF-06.2: светлый контур по силуэту — чёрный костюм не сливается с тёмным фоном
            <defs>
              <filter id={`rim-${uid}`} x="-15%" y="-10%" width="130%" height="120%">
                <feMorphology in="SourceAlpha" operator="dilate" radius="6" result="d" />
                <feFlood floodColor={P.creamLight} result="c" />
                <feComposite in="c" in2="d" operator="in" result="o" />
                <feMerge>
                  <feMergeNode in="o" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
          )}
          <Character spec={s.spec} face={s.face} pose={s.pose} hands={s.hands} motion={s.motion} uid={uid} />
        </g>
      )}
      {opacity > 0.5 && s.mark && (
        <g transform={`translate(${anchor.x} ${anchor.y}) scale(${s.scale})`}>
          <Mark kind={s.mark.kind} age={s.mark.age} />
        </g>
      )}
      {s.poofAge !== null && (
        <g transform={`rotate(${s.rotate}) scale(${s.scale})`}>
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
  // вибрация: предмет вздрагивает 0,5 с (телефон на тумбочке, будильник)
  let buzz = 0;
  for (const v of p.params.vibrate ?? []) if (t >= v && t < v + 0.5) buzz = Math.sin((t - v) * 95) * 7 * (1 - (t - v) / 0.5);
  return (
    <g opacity={opacity} transform={`translate(${p.x + dx + buzz} ${p.y + dy}) rotate(${p.rotate + buzz * 0.6}) scale(${p.scale * scale})`}>
      <Prop type={p.type} text={p.params.text} values={p.params.values} alert={alert} progress={propProgress(p, t)} t={t} lit={p.params.lit} />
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

/**
 * Субтитры GENNADY VISUAL 2.0: компактная контрастная плашка (не «игровое окно диалога»), до 3 строк по ~32 символа.
 * Снизу — над интерфейсом Shorts/Reels (нижний край ≤ SAFE.bottom); сверху — для сцен, где низ кадра занят.
 */
export const SUBTITLE = { fontSize: 44, maxChars: 32, maxLines: 3, bottom: 1520, yTop: 240 } as const;

export function subtitleLines(text: string): string[] {
  return wrapText(text, SUBTITLE.maxChars);
}

/** Габариты плашки субтитра (для проверок безопасной зоны). */
export function subtitleBox(text: string, top: boolean): { x: number; y: number; w: number; h: number } {
  const lines = subtitleLines(text);
  const fs = SUBTITLE.fontSize;
  const w = Math.min(960, Math.max(...lines.map((l) => [...l].length)) * fs * 0.62 + 64);
  const h = 44 + lines.length * fs * 1.18 + 14;
  const y = top ? SUBTITLE.yTop : SUBTITLE.bottom - h;
  return { x: 540 - w / 2, y, w, h };
}

/**
 * Позиция субтитра на всю реплику (без прыжков посреди фразы): предпочтительная (scene.subtitlePosition),
 * а если она закрывает лицо в кадре — противоположная. covers = лицо закрыто при любом положении (ошибка проверки).
 */
export function subtitlePlacement(ep: EpisodeT, scene: SceneT, line: SceneT['lines'][number]): { top: boolean; covers: boolean } {
  const pref = scene.subtitlePosition === 'top';
  const times = [line.t + 0.05, line.t + line.d / 2, line.t + line.d - 0.05];
  if (times.some((tt) => screenAt(scene, tt))) return { top: false, covers: false };
  const hits = (top: boolean) => times.some((tt) => facesAt(ep, scene, tt).some((c) => overlaps(c, subtitleBox(line.text, top))));
  if (!hits(pref)) return { top: pref, covers: false };
  if (!hits(!pref)) return { top: !pref, covers: false };
  return { top: pref, covers: true };
}

function Subtitle({ speaker, text, age, d, top }: { speaker: string; text: string; age: number; d: number; top: boolean }) {
  const k = Math.min(easeInOut(age / 0.12), easeInOut((d - age) / 0.12));
  const lines = subtitleLines(text);
  const fs = SUBTITLE.fontSize;
  const b = subtitleBox(text, top);
  return (
    <g opacity={k} transform={`translate(0 ${(1 - k) * 12})`}>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={16} fill={P.ink} opacity={0.84} />
      <text x={540} y={b.y + 34} textAnchor="middle" fontSize={24} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.redSoft} letterSpacing={2}>
        {speaker.toUpperCase()}
      </text>
      {lines.map((l, i) => (
        <text key={i} x={540} y={b.y + 44 + fs + i * fs * 1.18 - 6} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
          {l}
        </text>
      ))}
    </g>
  );
}

// ---------------------------------------------------------------- субтитры GENNADY 3.0

/** Тёмная ли сцена (для контраста текста и блоков). */
export function isDarkScene(scene: SceneT): boolean {
  return scene.location === 'studioDark' || scene.lighting === 'night';
}

export type ExpertPos = 'bottom' | 'top' | 'middle';
const EXPERT_Y: Record<ExpertPos, number> = { bottom: 1520, top: 250, middle: 1080 };

/** Габариты фразы субтитра в позиции pos (bottom — нижний край, top — верхний край, middle — центр). */
export function expertSubtitleBox(text: string, pos: ExpertPos, speaker = false): { x: number; y: number; w: number; h: number } {
  const lines = phraseLines(text);
  const fs = EXPERT_SUB.fontSize;
  const w = Math.min(1040, Math.max(...lines.map((l) => [...l].length)) * fs * 0.66 + 40);
  const h = lines.length * fs * 1.15 + 20 + (speaker ? 40 : 0);
  const y = pos === 'bottom' ? EXPERT_Y.bottom - h : pos === 'top' ? EXPERT_Y.top : EXPERT_Y.middle - h / 2;
  return { x: 540 - w / 2, y, w, h };
}

/** Какая фраза реплики звучит в момент t и когда она заканчивается. */
export function activePhrase(line: SceneT['lines'][number], t: number): { text: string; idx: number; start: number; end: number } {
  const ps = linePhrases(line);
  const local = t - line.t;
  let idx = 0;
  for (let i = 0; i < ps.length; i++) if (local >= ps[i]!.at) idx = i;
  return { text: ps[idx]!.text, idx, start: line.t + ps[idx]!.at, end: idx + 1 < ps.length ? line.t + ps[idx + 1]!.at : line.t + line.d };
}

/**
 * Позиция фразы: первая из bottom → top → middle, которая не закрывает лица и графические блоки в течение фразы.
 * covers — закрывает при любой позиции (ошибка проверки эпизода).
 */
export function expertPlacement(ep: EpisodeT, scene: SceneT, text: string, from: number, to: number, speaker = false): { pos: ExpertPos; covers: boolean } {
  const times = [from + 0.03, (from + to) / 2, Math.max(from + 0.03, to - 0.03)];
  // субтитры скрыты блоком (призыв, крупная надпись) — закрывать нечего
  if (scene.blocks.some((b) => b.hideSubtitles && blockActive(b, from + 0.05, scene.duration))) return { pos: 'bottom', covers: false };
  const order: ExpertPos[] = scene.subtitlePosition === 'top' ? ['top', 'bottom', 'middle'] : ['bottom', 'top', 'middle'];
  const hits = (pos: ExpertPos, withBody: boolean) => {
    const box = expertSubtitleBox(text, pos, speaker);
    return times.some((tt) => {
      if (screenAt(scene, tt)) return pos !== 'bottom';
      if (facesAt(ep, scene, tt).some((c) => overlaps(c, box))) return true;
      if (withBody && scene.actors.some((a) => { const b = bodyOnScreen(ep, scene, a.ref, tt); return !!b && rectsOverlap(b, box); })) return true;
      return scene.blocks.some((b) => blockActive(b, tt, scene.duration) && b.type !== 'note' && rectsOverlap(blockBox(b), box));
    });
  };
  // сначала позиция, свободная и от корпуса героев; если такой нет (старые эпизоды) — достаточно, чтобы не было закрыто лицо или графика
  for (const p of order) if (!hits(p, true)) return { pos: p, covers: false };
  for (const p of order) if (!hits(p, false)) return { pos: p, covers: false };
  return { pos: order[0]!, covers: true };
}

export function rectsOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function ExpertSubtitle({ ep, scene, line, t, speaker }: { ep: EpisodeT; scene: SceneT; line: SceneT['lines'][number]; t: number; speaker?: string }) {
  const ph = activePhrase(line, t);
  const { pos } = expertPlacement(ep, scene, ph.text, ph.start, ph.end, !!speaker);
  const box = expertSubtitleBox(ph.text, pos, !!speaker);
  const age = t - ph.start;
  const k = easeInOut(age / 0.1);
  const out = easeInOut((line.t + line.d - t) / 0.08);
  const s = 0.92 + 0.08 * k;
  const fs = EXPERT_SUB.fontSize;
  const accents = (line.accents ?? []).map((a) => a.toLowerCase());
  const isAccent = (w: string) => {
    const clean = w.toLowerCase().replace(/[.,!?:;«»"—…]/g, '');
    return accents.some((a) => a.split(' ').some((p) => p.length > 1 && clean.startsWith(p.replace(/[.,!?:;«»"—…]/g, ''))));
  };
  const lines = phraseLines(ph.text);
  const top = box.y + (speaker ? 40 : 0);
  return (
    <g opacity={Math.min(k, out)} transform={`translate(540 ${box.y + box.h / 2}) scale(${s}) translate(-540 ${-(box.y + box.h / 2)})`}>
      {speaker && (
        <text x={540} y={box.y + 28} textAnchor="middle" fontSize={28} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.redSoft} stroke={P.ink} strokeWidth={6} paintOrder="stroke" letterSpacing={2}>
          {speaker.toUpperCase()}
        </text>
      )}
      {lines.map((l, i) => (
        <text key={i} x={540} y={top + fs * 0.95 + i * fs * 1.15} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight} stroke={P.ink} strokeWidth={11} strokeLinejoin="round" paintOrder="stroke">
          {l.split(' ').map((w, j) => (
            <tspan key={j} fill={isAccent(w) ? P.red : P.creamLight}>
              {j ? ' ' : ''}
              {w}
            </tspan>
          ))}
        </text>
      ))}
    </g>
  );
}

// ---------------------------------------------------------------- свет

const LIGHT = { day: [0, 0], evening: [0.32, 0.12], night: [0.6, 0.26], morning: [0.14, 0.04] } as const;

function Glows({ scene, t, uid }: { scene: SceneT; t: number; uid: string }) {
  return (
    <>
      <defs>
        <radialGradient id={`glow-${uid}`}>
          <stop offset="0%" stopColor={P.creamLight} stopOpacity={0.9} />
          <stop offset="55%" stopColor={P.creamLight} stopOpacity={0.35} />
          <stop offset="100%" stopColor={P.creamLight} stopOpacity={0} />
        </radialGradient>
      </defs>
      {scene.glows.map((g, i) => {
        if (t < g.t || (g.d !== undefined && t > g.t + g.d)) return null;
        const k = Math.min(1, (t - g.t) / 0.15) * (g.d !== undefined ? Math.min(1, (g.t + g.d - t) / 0.2) : 1);
        return <circle key={i} cx={g.x} cy={g.y} r={g.r} fill={`url(#glow-${uid})`} opacity={g.strength * k} />;
      })}
    </>
  );
}

// ---------------------------------------------------------------- сцена

export function SceneView({ ep, scene, startSec, envelope, noSubtitles }: { ep: EpisodeT; scene: SceneT; startSec: number; envelope?: number[]; noSubtitles?: boolean }) {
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
  // GENNADY 3.1: комедийные переходы
  const ct = comedicTransition(scene.transitionIn, tf);
  enterScale *= ct.scale;

  const content = (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%" style={{ display: 'block' }}>
      <g transform={`translate(${540 + ct.dx} 960) rotate(${ct.rotate}) scale(${enterScale}) translate(-540 -960)`}>
        <g transform={`translate(${540 + shakeX} ${960 + shakeY}) rotate(${cam.rotate}) scale(${cam.zoom}) translate(${-cam.x} ${-cam.y})`}>
          <Location id={scene.location} t={t} />
          {LIGHT[scene.lighting][0] > 0 && <rect x={-400} y={-400} width={1880} height={2800} fill={P.ink} opacity={LIGHT[scene.lighting][0]} />}
          {back.map((p) => (
            <PropView key={p.id} p={p} t={t} fps={fps} />
          ))}
          {actors.map((s) => (
            <ActorView key={s.ref} s={s} uid={`${scene.id}-${s.ref}`} dark={isDarkScene(scene)} />
          ))}
          {front.map((p) => (
            <PropView key={p.id} p={p} t={t} fps={fps} />
          ))}
          {LIGHT[scene.lighting][1] > 0 && <rect x={-400} y={-400} width={1880} height={2800} fill={P.ink} opacity={LIGHT[scene.lighting][1]} />}
          <Glows scene={scene} t={t} uid={scene.id} />
          {scene.effects.map((e, i) => (
            <StageEffect key={i} e={e} t={t} />
          ))}
          <GagLayer scene={scene} actors={actors} t={t} />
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
      <BlockLayer scene={scene} t={t} dark={isDarkScene(scene)} />
      <ScreenInserts scene={scene} t={t} />
      {ep.subtitles.enabled && !noSubtitles && activeLine && ep.subtitles.style === 'expert' && !scene.blocks.some((b) => b.hideSubtitles && blockActive(b, t, scene.duration)) && (
        <ExpertSubtitle ep={ep} scene={scene} line={activeLine} t={t} speaker={activeLine.actor !== (ep.narrator ?? 'gennady') ? castName(activeLine.actor) : undefined} />
      )}
      {ep.subtitles.enabled && !noSubtitles && activeLine && ep.subtitles.style !== 'expert' && (
        <Subtitle speaker={castName(activeLine.actor)} text={activeLine.text} age={t - activeLine.t} d={activeLine.d} top={subtitlePlacement(ep, scene, activeLine).top} />
      )}
    </svg>
  );

  return (
    <AbsoluteFill style={{ backgroundColor: P.cream, opacity: enterOpacity }}>
      {content}
      {(ct.flash > 0 || ct.iris !== null || ct.streaks > 0) && (
        <svg viewBox="0 0 1080 1920" width="100%" height="100%" style={{ position: 'absolute', inset: 0 }}>
          {ct.flash > 0 && <rect width={1080} height={1920} fill={P.creamLight} opacity={ct.flash} />}
          {ct.iris !== null && <path d={`M -10 -10 H 1090 V 1930 H -10 Z M ${540 - ct.iris} 960 a ${ct.iris} ${ct.iris} 0 1 0 ${ct.iris * 2} 0 a ${ct.iris} ${ct.iris} 0 1 0 ${-ct.iris * 2} 0 Z`} fill={P.ink} fillRule="evenodd" />}
          {ct.streaks > 0 &&
            Array.from({ length: 9 }, (_, i) => <rect key={i} x={-200 + ((i * 337) % 1080)} y={120 + i * 200} width={900} height={14 + (i % 3) * 8} rx={8} fill={i % 3 ? P.ink : P.red} opacity={0.55 * ct.streaks} />)}
        </svg>
      )}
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
  const gennady = specFor('gennady', ep.look);
  const funnel = cta.mechanism === 'chatplace';
  const lines = wrapText(cta.text, 20);
  const textY = funnel ? 330 : 300;
  return (
    <AbsoluteFill style={{ backgroundColor: P.cream, opacity: Math.min(1, frame / 8) }}>
      <svg viewBox="0 0 1080 1920" width="100%" height="100%">
        <Location id="abstract" t={t} />
        <g transform="translate(330 1640) scale(0.78)">
          <Character
            spec={gennady}
            face={EMOTION_PARAMS[funnel ? 'confident' : 'sarcastic']}
            pose={POSE_PARAMS[funnel ? 'point' : 'crossArms']}
            hands={POSE_HANDS[funnel ? 'point' : 'crossArms']}
            motion={{ t, blink: 0, headTurn: 0.25, talk: 0, walk: null, lookX: 0.4, lookY: 0, browBounce: 0 }}
            uid="cta"
          />
        </g>
        {funnel && cta.keyword && (
          <g transform={`translate(760 760) scale(${pop})`}>
            <rect x={-230} y={-120} width={460} height={220} rx={24} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
            <text x={0} y={46} textAnchor="middle" fontSize={150} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
              {cta.keyword}
            </text>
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

/**
 * Финал GENNADY VISUAL 2.0: последний кадр истории замирает, поверх — компактная плашка с кодовым словом.
 * Каждый финал выглядит по-своему (это кадр самой истории), а не одинаковая карточка на сетке.
 */
function CtaOverlay({ ep, platform, chatplaceConfirmed, startSec }: { ep: EpisodeT; platform: Platform; chatplaceConfirmed?: Platform[]; startSec: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const last = ep.scenes[ep.scenes.length - 1]!;
  const cta = resolveCta(ep, platform, { chatplaceConfirmed });
  const pop = spring({ frame, fps, config: { damping: 11, stiffness: 120 } });
  const funnel = cta.mechanism === 'chatplace';
  const lines = wrapText(cta.text, 26).slice(0, 3);
  const h = 70 + lines.length * 62 + (funnel && cta.keyword ? 150 : 0);
  const y0 = SAFE_BOTTOM - h - 40;
  const k = Math.min(1, frame / 8);
  return (
    <AbsoluteFill>
      <Freeze frame={Math.max(0, Math.round(last.duration * fps) - 1)}>
        <SceneView ep={ep} scene={last} startSec={startSec} noSubtitles />
      </Freeze>
      <AbsoluteFill>
        <svg viewBox="0 0 1080 1920" width="100%" height="100%">
          <rect x={0} y={0} width={1080} height={1920} fill={P.ink} opacity={0.25 * k} />
          <g opacity={k} transform={`translate(0 ${(1 - k) * 40})`}>
            <rect x={80} y={y0} width={920} height={h} rx={26} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
            {lines.map((l, i) => (
              <text key={i} x={540} y={y0 + 84 + i * 62} textAnchor="middle" fontSize={layoutCounter(l, 540, 50, 34).fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
                {l}
              </text>
            ))}
            {funnel && cta.keyword && (
              <g transform={`translate(540 ${y0 + h - 90}) scale(${pop})`}>
                <rect x={-150} y={-60} width={300} height={120} rx={20} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
                <text x={0} y={34} textAnchor="middle" fontSize={92} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
                  {cta.keyword}
                </text>
              </g>
            )}
          </g>
        </svg>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

const SAFE_BOTTOM = 1540;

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
          {episode.cta.layout === 'overlay' ? (
            <CtaOverlay ep={episode} platform={platform} chatplaceConfirmed={chatplaceConfirmed} startSec={starts[starts.length - 1]!} />
          ) : (
            <CtaCard ep={episode} platform={platform} chatplaceConfirmed={chatplaceConfirmed} />
          )}
        </Sequence>
      )}
      {episode.audio && <Audio src={staticFile(episode.audio.src)} />}
    </AbsoluteFill>
  );
}

export type { React };
