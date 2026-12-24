// Библиотека моушн-графики (экранное пространство 1080×1920). Каждый компонент полностью
// настраивается данными cf-scene/1 (graphics[].props); GPT выбирает и заполняет, а не пишет код.
import React from 'react';
import { animK } from './scene.js';
import type { z } from 'zod';
import type { GraphicSchema, WordSchema } from './scene.js';

type G = z.infer<typeof GraphicSchema>;
type Word = z.infer<typeof WordSchema>;
export const FONT = 'Inter, "DejaVu Sans", sans-serif'; export const MONO = '"JetBrains Mono", "DejaVu Sans Mono", monospace';
export const THEME = { ink: '#2b1a10', paper: '#fff8ec', accent: '#f6c453', accent2: '#7fd36b', hot: '#e8553d', teal: '#2f6f6a', shadow: '0 14px 0 rgba(43,26,16,0.85)' };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (x: number) => { const k = clamp(x, 0, 1); return 1 - Math.pow(1 - k, 3); };
const s = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const n = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

const box: React.CSSProperties = { background: THEME.paper, border: `6px solid ${THEME.ink}`, borderRadius: 28, boxShadow: THEME.shadow, color: THEME.ink, fontFamily: FONT };

/** Заголовок: слова появляются по одному; акцентные слова выделены цветом. */
const Title: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const words = s(g.props.text).split(' '); const accent = new Set(arr<string>(g.props.accent)); const step = n(g.props.step, 0.12);
  return (
    <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: n(g.props.size, 92), lineHeight: 1.05, color: '#fff', textAlign: 'center', textTransform: 'uppercase', WebkitTextStroke: `10px ${THEME.ink}`, paintOrder: 'stroke fill', letterSpacing: -1 }}>
      {words.map((w, i) => { const k = ease((t - i * step) / 0.25); return <span key={i} style={{ display: 'inline-block', margin: '0 12px', opacity: k, transform: `translateY(${(1 - k) * 40}px) scale(${0.8 + 0.2 * k})`, color: accent.has(w.replace(/[^\p{L}\d]/gu, '')) ? THEME.accent : '#fff' }}>{w}</span>; })}
    </div>
  );
};

/** Бейдж-плашка («ШАГ 1», «1 СТРОКА»). */
const Badge: React.FC<{ g: G }> = ({ g }) => (
  <div style={{ ...box, display: 'inline-block', padding: '14px 34px', borderRadius: 999, background: s(g.props.color, THEME.accent), fontWeight: 900, fontSize: n(g.props.size, 56), textTransform: 'uppercase', transform: `rotate(${n(g.props.tilt, -4)}deg)` }}>{s(g.props.text)}</div>
);

/** Карточка: иконка-эмодзи не используется — только текст и цветной маркер. */
const Card: React.FC<{ g: G }> = ({ g }) => (
  <div style={{ ...box, padding: '30px 36px', width: g.w ?? 600 }}>
    {s(g.props.kicker) ? <div style={{ fontFamily: MONO, fontSize: 30, color: THEME.hot, marginBottom: 10 }}>{s(g.props.kicker)}</div> : null}
    <div style={{ fontWeight: 800, fontSize: n(g.props.size, 52), lineHeight: 1.1 }}>{s(g.props.text)}</div>
  </div>
);

/** Поле ввода с печатью текста и мигающим курсором; кнопка «отправить» нажимается в конце. */
const InputBox: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const text = s(g.props.text); const cps = n(g.props.cps, 16); const shown = text.slice(0, Math.floor(clamp(t - n(g.props.delay, 0.3), 0, 99) * cps));
  const done = shown.length >= text.length; const press = done ? clamp((t - (n(g.props.delay, 0.3) + text.length / cps)) / 0.25, 0, 1) : 0;
  return (
    <div style={{ ...box, width: g.w ?? 900, padding: '34px 40px', display: 'flex', alignItems: 'flex-end', gap: 24, borderRadius: 34 }}>
      <div style={{ flex: 1, fontWeight: 700, fontSize: n(g.props.size, 54), minHeight: 140, lineHeight: 1.15 }}>{shown}<span style={{ opacity: Math.floor(t * 2.4) % 2 && !done ? 0 : 1, color: THEME.hot }}>|</span></div>
      <div style={{ width: 96, height: 96, borderRadius: 24, background: THEME.hot, border: `5px solid ${THEME.ink}`, display: 'grid', placeItems: 'center', color: '#fff', fontSize: 60, fontWeight: 900, transform: `scale(${1 - Math.sin(press * Math.PI) * 0.18})` }}>↑</div>
    </div>
  );
};

/** Схема-путь: узлы с подписями, соединённые рисующимися стрелками. */
const Steps: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const items = arr<string>(g.props.items); const step = n(g.props.step, 0.55); const active = Math.floor(t / step);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0, width: g.w ?? 760 }}>
      {items.map((it, i) => { const k = ease((t - i * step) / 0.35); return (
        <React.Fragment key={i}>
          {i > 0 ? <div style={{ height: 56, marginLeft: 58, borderLeft: `8px dashed ${THEME.ink}`, transformOrigin: 'top', transform: `scaleY(${k})` }} /> : null}
          <div style={{ display: 'flex', alignItems: 'center', gap: 26, opacity: k, transform: `translateX(${(1 - k) * -60}px)` }}>
            <div style={{ width: 124, height: 124, borderRadius: '50%', background: i <= active ? THEME.accent : '#d8cdbd', border: `7px solid ${THEME.ink}`, display: 'grid', placeItems: 'center', fontFamily: FONT, fontWeight: 900, fontSize: 64, color: THEME.ink, boxShadow: '0 8px 0 rgba(43,26,16,0.85)' }}>{i + 1}</div>
            <div style={{ ...box, padding: '18px 30px', fontWeight: 800, fontSize: 50, background: i === active ? '#fff' : THEME.paper }}>{it}</div>
          </div>
        </React.Fragment>
      ); })}
    </div>
  );
};

/** Прогресс-бар с подписью и процентом. */
const Progress: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const to = n(g.props.to, 100); const v = ease(t / n(g.props.time, 1.6)) * to;
  return (
    <div style={{ ...box, width: g.w ?? 820, padding: '28px 34px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 900, fontSize: 50, marginBottom: 18 }}><span>{s(g.props.label)}</span><span>{Math.round(v)}%</span></div>
      <div style={{ height: 54, borderRadius: 30, border: `6px solid ${THEME.ink}`, background: '#efe3cf', overflow: 'hidden' }}><div style={{ height: '100%', width: `${v}%`, background: v >= 100 ? THEME.accent2 : THEME.accent, borderRight: v > 0 && v < 100 ? `6px solid ${THEME.ink}` : 'none' }} /></div>
    </div>
  );
};

/** Столбчатая диаграмма. */
const BarChart: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const bars = arr<{ label: string; value: number; hot?: boolean }>(g.props.bars); const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <div style={{ ...box, width: g.w ?? 820, padding: '28px 34px' }}>
      {s(g.props.title) ? <div style={{ fontWeight: 900, fontSize: 48, marginBottom: 20 }}>{s(g.props.title)}</div> : null}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 30, height: 380, borderBottom: `6px solid ${THEME.ink}` }}>
        {bars.map((b, i) => { const k = ease((t - i * 0.15) / 0.6); return <div key={i} style={{ flex: 1, textAlign: 'center' }}><div style={{ fontWeight: 900, fontSize: 38, opacity: k }}>{Math.round(b.value * k)}</div><div style={{ height: (b.value / max) * 300 * k, background: b.hot ? THEME.hot : THEME.teal, border: `5px solid ${THEME.ink}`, borderBottom: 'none', borderRadius: '14px 14px 0 0' }} /></div>; })}
      </div>
      <div style={{ display: 'flex', gap: 30, marginTop: 12 }}>{bars.map((b, i) => <div key={i} style={{ flex: 1, textAlign: 'center', fontFamily: MONO, fontSize: 28 }}>{b.label}</div>)}</div>
    </div>
  );
};

/** Сравнение «было / стало». */
const Compare: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const L = (g.props.left ?? {}) as { title?: string; text?: string }; const R = (g.props.right ?? {}) as { title?: string; text?: string };
  const k2 = ease((t - 0.4) / 0.4);
  const col = (c: { title?: string; text?: string }, good: boolean, k: number) => <div style={{ ...box, flex: 1, padding: 26, opacity: k, transform: `translateY(${(1 - k) * 40}px)`, background: good ? '#e9f8e2' : '#fbe3dc' }}><div style={{ fontWeight: 900, fontSize: 44, color: good ? '#2f7a33' : THEME.hot }}>{c.title}</div><div style={{ fontWeight: 700, fontSize: 38, marginTop: 10 }}>{c.text}</div></div>;
  return <div style={{ display: 'flex', gap: 26, width: g.w ?? 900 }}>{col(L, false, ease(t / 0.4))}{col(R, true, k2)}</div>;
};

/** Чек-лист: пункты отмечаются галочками по очереди. */
const Checklist: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const items = arr<string>(g.props.items); const step = n(g.props.step, 0.45);
  return (
    <div style={{ ...box, width: g.w ?? 760, padding: '26px 34px' }}>
      {items.map((it, i) => { const k = ease((t - i * step) / 0.3); return <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 22, fontWeight: 800, fontSize: 46, padding: '10px 0' }}><div style={{ width: 62, height: 62, borderRadius: 16, border: `6px solid ${THEME.ink}`, background: k > 0.5 ? THEME.accent2 : '#fff', display: 'grid', placeItems: 'center', fontSize: 44, transform: `scale(${1 + Math.sin(k * Math.PI) * 0.25})` }}>{k > 0.5 ? '✓' : ''}</div><span style={{ opacity: 0.4 + 0.6 * k }}>{it}</span></div>; })}
    </div>
  );
};

/** Счётчик чисел (например «60 c»). */
const Counter: React.FC<{ g: G; t: number }> = ({ g, t }) => (
  <div style={{ fontFamily: FONT, fontWeight: 900, fontSize: n(g.props.size, 160), color: THEME.accent, WebkitTextStroke: `12px ${THEME.ink}`, paintOrder: 'stroke fill' }}>{Math.round(ease(t / n(g.props.time, 1)) * n(g.props.to, 100))}{s(g.props.suffix)}</div>
);

/** Стрелка (SVG), рисуется от начала к концу. */
const Arrow: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  const dx = n(g.props.dx, 200); const dy = n(g.props.dy, 0); const bend = n(g.props.bend, 60); const k = ease(t / 0.5);
  const L = Math.hypot(dx, dy) * 1.3; const ang = Math.atan2(dy, dx) * 180 / Math.PI;
  return (
    <svg width={Math.abs(dx) + 120} height={Math.abs(dy) + 160} style={{ overflow: 'visible' }}>
      <path d={`M0 0 Q${dx / 2} ${dy / 2 - bend} ${dx} ${dy}`} fill="none" stroke={THEME.ink} strokeWidth={14} strokeLinecap="round" strokeDasharray={L} strokeDashoffset={L * (1 - k)} />
      <path d={`M0 0 Q${dx / 2} ${dy / 2 - bend} ${dx} ${dy}`} fill="none" stroke={THEME.accent} strokeWidth={7} strokeLinecap="round" strokeDasharray={L} strokeDashoffset={L * (1 - k)} />
      {k > 0.95 ? <path d="M-30 -22 L0 0 L-30 22" transform={`translate(${dx} ${dy}) rotate(${ang + 20})`} fill="none" stroke={THEME.ink} strokeWidth={14} strokeLinecap="round" strokeLinejoin="round" /> : null}
    </svg>
  );
};

const REGISTRY: Record<G['component'], React.FC<{ g: G; t: number }>> = { title: Title, badge: Badge, card: Card, inputBox: InputBox, steps: Steps, progress: Progress, barChart: BarChart, compare: Compare, checklist: Checklist, counter: Counter, arrow: Arrow };

/** Один рендерер для всей графики: позиция, появление/исчезновение, компонент. */
export const GraphicView: React.FC<{ g: G; t: number }> = ({ g, t }) => {
  if (t < g.t || t > g.t + g.dur) return null;
  const a = animK(t, g.enter ?? { type: 'pop', at: g.t, dur: 0.35 }, g.exit ?? { type: 'fade', at: g.t + g.dur - 0.25, dur: 0.25 });
  const C = REGISTRY[g.component];
  return (
    <div style={{ position: 'absolute', left: g.x, top: g.y, transform: `translate(-50%, -50%) translate(${a.dx}px, ${a.dy}px) scale(${a.s})`, opacity: a.o }}>
      <C g={g} t={t - g.t} />
    </div>
  );
};

/** Караоке-подписи: фраза из 3–4 слов, произнесённое слово подсвечено, ключевые — цветом. */
export const Captions: React.FC<{ plate?:boolean; words: Word[]; t: number; y: number; accent: string[] }> = ({ words, t, y, accent,plate }) => {
  if (!words.length) return null;
  const groups: Word[][] = []; let cur: Word[] = [];
  for (const w of words) { cur.push(w); if (cur.length >= 3 || /[.!?,—:]$/.test(w.w)) { groups.push(cur); cur = []; } }
  if (cur.length) groups.push(cur);
  const g = groups.find((x) => t >= x[0]!.t0 - 0.05 && t <= x.at(-1)!.t1 + 0.25); if (!g) return null;
  const acc = new Set(accent.map((a) => a.toLowerCase()));
  return (
    <div data-captions="" style={{ position: 'absolute', left: 60, right: 60, top: y, textAlign: 'center', fontFamily: FONT, fontWeight: 900, fontSize: plate?70:84, ...(plate?{background:'#101c35ed',borderRadius:32,padding:'20px 16px',lineHeight:1.26}:{lineHeight:1.12}), textTransform: 'lowercase' }}>
      {g.map((w, i) => { const spoken = t >= w.t0; const key = w.w.toLowerCase().replace(/[^\p{L}\d]/gu, ''); const pop = clamp((t - w.t0) / 0.12, 0, 1);
        return <span key={i} style={{ display: 'inline-block', margin: '0 14px', color: plate ? (spoken ? (acc.has(key)?'#64f5c4':'#fff'):'#acb6c9') : spoken ? (acc.has(key) ? THEME.accent2 : '#fff') : 'rgba(255,255,255,0.45)', WebkitTextStroke: plate?'0':`11px ${THEME.ink}`, paintOrder: 'stroke fill', transform: `scale(${1 + Math.sin(pop * Math.PI) * 0.08})` }}>{w.w}</span>; })}
    </div>
  );
};
