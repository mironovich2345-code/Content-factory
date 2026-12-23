import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { ensureFonts } from '../../src/video/style/fonts.js';
import { clamp, ease, FPS, Grain, H, noise, TL, W, type Timeline } from './kit.js';

export type Tr = 'cut' | 'whip' | 'whipUp' | 'flash' | 'zoom' | 'fade' | 'smash' | 'glitch';
export interface Shot {
  at: number;
  tr?: Tr;
  /** Положение субтитров: low — низ безопасной зоны, high — верх, none — без субтитров. */
  cap?: 'low' | 'mid' | 'high' | 'none';
  render: (t: number, d: number, now: number) => React.ReactNode;
}
export interface ReelDef {
  shots: (tl: Timeline) => Shot[];
  /** Слова, выделяемые плашкой в субтитрах. */
  accent?: string[];
  grain?: number;
  cover: { at: number; title: string[] };
}

const TR_D: Record<Tr, number> = { cut: 0, whip: 0.12, whipUp: 0.12, flash: 0.1, zoom: 0.22, fade: 0.3, smash: 0.18, glitch: 0.16 };

function wrapStyle(tr: Tr, side: 'out' | 'in', k: number): React.CSSProperties {
  // k: 0 — на стыке, 1 — край окна перехода
  const m = 1 - k;
  switch (tr) {
    case 'whip':
    case 'whipUp': {
      const off = m * 0.55 * W * (side === 'out' ? -1 : 1);
      const tf = tr === 'whip' ? `translateX(${off}px)` : `translateY(${off}px)`;
      return { transform: tf, filter: `blur(${m * 28}px)` };
    }
    case 'zoom':
      return side === 'in' ? { transform: `scale(${1 + (1 - k) * 0.35})`, filter: `blur(${(1 - k) * 10}px)` } : { transform: `scale(${1 + (1 - k) * 0.15})` };
    case 'smash':
      return side === 'in' ? { transform: `scale(${1 + (1 - k) * 0.08}) translate(${noise(k * 40, 2) * 22 * (1 - k)}px, ${noise(k * 40, 5) * 22 * (1 - k)}px)` } : {};
    case 'glitch':
      return { transform: `translateX(${noise(k * 60, 1) * 40 * (1 - k)}px)`, filter: `hue-rotate(${(1 - k) * 90}deg) saturate(${1 + (1 - k) * 2})` };
    default:
      return {};
  }
}

/** Мат в субтитрах всегда со звёздочкой, даже если звучит в озвучке. */
const MASK: Record<string, string> = { блять: 'бл*ть', нетфликс: 'Netflix', двести: '200' };
const OUTLINE = [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `${(Math.cos((a * Math.PI) / 180) * 6).toFixed(1)}px ${(Math.sin((a * Math.PI) / 180) * 6).toFixed(1)}px 0 #111`).concat(['0 8px 18px rgba(0,0,0,0.6)']).join(', ');

function Captions({ tl, now, pos, accent }: { tl: Timeline; now: number; pos: 'low' | 'mid' | 'high'; accent: string[] }) {
  // страницы субтитров: до 3 слов / 20 символов, не через границу фразы
  const pages: { words: Timeline['words']; start: number; end: number }[] = [];
  let cur: Timeline['words'] = [];
  const flush = () => {
    if (cur.length) pages.push({ words: cur, start: cur[0]!.start, end: cur[cur.length - 1]!.end });
    cur = [];
  };
  for (const w of tl.words) {
    const len = cur.reduce((a, x) => a + x.w.length + 1, 0);
    if (cur.length && (cur[0]!.p !== w.p || cur.length >= 3 || len + w.w.length > 20 || /[,.?!—]$/.test(cur[cur.length - 1]!.w) && cur.length >= 2)) flush();
    cur.push(w);
  }
  flush();
  const idx = pages.findIndex((p, i) => now >= p.start - 0.06 && now < (pages[i + 1] ? Math.min(pages[i + 1]!.start - 0.06, p.end + 0.5) : p.end + 0.6));
  if (idx < 0) return null;
  const page = pages[idx]!;
  const age = now - (page.start - 0.06);
  const y = pos === 'high' ? 290 : pos === 'mid' ? 1060 : 1420;
  const pop = ease.back(age / 0.18);
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', left: 60, right: 60, top: y, textAlign: 'center', lineHeight: 1.12, fontFamily: 'Montserrat', fontWeight: 800, fontSize: 82, transform: `scale(${0.86 + 0.14 * pop})`, opacity: clamp(age / 0.08) }}>
        {page.words.map((w, i) => {
          const clean = w.w.replace(/[«»,.?!—]/g, '');
          const active = now >= w.start - 0.03 && now < w.end - 0.01;
          const done = now >= w.end;
          const acc = accent.some((a) => clean.toLowerCase().startsWith(a.toLowerCase()));
          const k = active ? ease.back(clamp((now - w.start + 0.03) / 0.14)) : 0;
          if (!clean) return null;
          return (
            <React.Fragment key={i}>
            {i > 0 && ' '}
            <span
              style={{
                fontFamily: 'Montserrat',
                fontWeight: 800,
                fontSize: 82,
                lineHeight: 1.05,
                textTransform: 'uppercase',
                color: acc ? '#fff' : active ? '#FFD23F' : done ? '#ffffff' : 'rgba(255,255,255,0.92)',
                padding: acc ? '2px 18px 6px' : 0,
                borderRadius: 14,
                background: acc ? '#C8232C' : 'transparent',
                textShadow: acc ? '0 6px 18px rgba(0,0,0,0.5)' : OUTLINE,
                display: 'inline-block',
                whiteSpace: 'nowrap',
                transform: `translateY(${-k * 8}px)`,
              }}
            >
              {MASK[clean.toLowerCase()] ?? clean}
            </span>
            </React.Fragment>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

export function Reel({ def, tl }: { def: ReelDef; tl: Timeline }) {
  ensureFonts();
  const frame = useCurrentFrame();
  const now = frame / FPS;
  const shots = def.shots(tl);
  const total = Math.max(tl.duration, shots[shots.length - 1]!.at + 1);
  let i = 0;
  for (let k = 0; k < shots.length; k++) if (shots[k]!.at <= now) i = k;
  const sh = shots[i]!;
  const next = shots[i + 1];
  const endOf = (k: number) => (shots[k + 1]?.at ?? total);
  const layers: React.ReactNode[] = [];
  const renderShot = (k: number, style: React.CSSProperties, key: string) => {
    const s = shots[k]!;
    const t = now - s.at;
    return (
      <AbsoluteFill key={key} style={{ ...style, overflow: 'hidden' }}>
        {s.render(t, endOf(k) - s.at, now)}
      </AbsoluteFill>
    );
  };
  // вход текущего плана
  const inTr = sh.tr ?? 'cut';
  const inD = TR_D[inTr];
  const sinceIn = now - sh.at;
  const outTr = next?.tr ?? 'cut';
  const outD = TR_D[outTr];
  const toOut = next ? next.at - now : 99;
  if (inTr === 'fade' && sinceIn < inD && i > 0) {
    layers.push(renderShot(i - 1, {}, 'prev'));
    layers.push(renderShot(i, { opacity: ease.io(sinceIn / inD) }, 'cur'));
  } else {
    let style: React.CSSProperties = {};
    if (sinceIn < inD && i > 0) style = wrapStyle(inTr, 'in', sinceIn / inD);
    else if (toOut < outD && outTr !== 'fade' && outTr !== 'flash') style = wrapStyle(outTr, 'out', toOut / outD);
    // под сдвинутым кадром «вжуха» лежит он же без сдвига: вместо чёрной полосы у края — смазанный фон
    if (style.transform?.startsWith('translate') && style.filter) layers.push(renderShot(i, { filter: 'blur(30px)', transform: 'scale(1.08)' }, 'under'));
    layers.push(renderShot(i, style, 'cur'));
  }
  const flash = Math.max(inTr === 'flash' && i > 0 ? 1 - sinceIn / 0.16 : 0, outTr === 'flash' ? 1 - toOut / 0.06 : 0);
  return (
    <TL.Provider value={tl}>
      <AbsoluteFill style={{ background: '#000' }}>
        {layers}
        {flash > 0 && <AbsoluteFill style={{ background: '#fff', opacity: clamp(flash) }} />}
        <Grain o={def.grain ?? 0.06} />
        {(sh.cap ?? 'low') !== 'none' && <Captions tl={tl} now={now} pos={(sh.cap ?? 'low') as 'low'} accent={def.accent ?? ['сервис']} />}
      </AbsoluteFill>
    </TL.Provider>
  );
}

export function reelFrames(tl: Timeline): number {
  return Math.ceil((tl.duration + 0.0) * FPS);
}
export { H };
