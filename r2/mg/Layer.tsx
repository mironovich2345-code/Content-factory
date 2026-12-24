import { Background, glassStyle, Outline } from './EffectLayer.js';
import { sceneStyle, accents } from './presets.js';
import { Graphic } from './Graphic.js';
import React from 'react';
import {
  chromeHeight,
  fraction,
  layout,
  pose,
  terminalText,
  leafText,
  type Layer,
  type Item,
  type Leaf,
} from './model.js';

const mono = 'DejaVu Sans Mono';
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 20 };
const line: React.CSSProperties = {
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
  minWidth: 0,
};
function Wave({ time, seed, color }: { time: number; seed: number; color: string }) {
  return (
    <svg width="100%" height="100%" viewBox="0 0 600 100" preserveAspectRatio="none">
      {Array.from({ length: 75 }, (_, i) => {
        const h =
          5 +
          42 *
            Math.abs(Math.sin(i * 0.12 + time * 1.8 + seed) * Math.cos(i * 0.47 + seed + time * 0.7)) *
            (0.4 + 0.6 * Math.sin(i * 0.17 + seed) ** 2);
        return <rect key={i} x={i * 8} y={50 - h} width={5} height={h * 2} rx={2.5} fill={color} />;
      })}
    </svg>
  );
}
function Bar({ k, color }: { k: number; color: string }) {
  return (
    <div style={{ width: '100%', height: 16, borderRadius: 20, background: '#9895b944', overflow: 'hidden' }}>
      <div style={{ width: k * 100 + '%', height: '100%', background: color, borderRadius: 20 }} />
    </div>
  );
}
// Array.sort is stable. Copy first so equal z values retain JSON order.
function inPaintOrder(items: Item[]) {
  return [...items].sort((a, b) => a.z - b.z);
}
export function MotionLayer({ layer: l, time: t }: { layer: Layer; time: number }) {
  const a = layout(l, t);
  function status(s: Leaf['state'], fallback: string) {
    return s === 'success' ? l.success : s === 'error' ? l.error : fallback;
  }
  function mark(s: Leaf['state']) {
    return s === 'idle' ? null : (
      <span
        style={{
          color: status(s, l.accent),
          display: 'inline-block',
          transform: s === 'loading' ? 'rotate(' + t * 300 + 'deg)' : undefined,
        }}
      >
        {s === 'loading' ? '◔' : s === 'error' ? '×' : '✓'}
      </span>
    );
  }
  function content(n: Item) {
    if (n.kind === 'graphic') return <Graphic n={n} layer={l} time={t} />;
    const fg = n.color ?? l.ink;
    if (n.kind === 'browser') {
      const nav = n.navigation.filter((v) => v.t <= t).at(-1) ?? n;
      const tabWidth = 72 / n.tabs.length + '%';
      return (
        <>
          <div style={{ height: chromeHeight, background: '#dedee9', fontSize: 30, color: fg }}>
            <div style={{ ...row, height: 84, padding: '0 32px', gap: 12 }}>
              {['#ff785e', '#ffbf48', '#54c799'].map((c) => (
                <i key={c} style={{ background: c, width: 21, height: 21, borderRadius: 20 }} />
              ))}
              {n.tabs.map((tab, i) => (
                <div
                  key={i}
                  style={{
                    ...line,
                    width: tabWidth,
                    background: i === nav.active ? 'white' : undefined,
                    padding: '10px 22px',
                    borderRadius: 18,
                    fontWeight: 600,
                  }}
                >
                  {tab}
                </div>
              ))}
            </div>
            <div style={{ ...row, padding: '0 32px', fontSize: 39 }}>
              ‹&emsp;›&emsp;↻
              <div
                data-address=""
                style={{
                  ...line,
                  background: 'white',
                  fontSize: 29,
                  borderRadius: 40,
                  padding: '8px 25px',
                  flex: 1,
                }}
              >
                ●&emsp;{nav.address}
              </div>
            </div>
          </div>
          <div style={{ position: 'relative', height: n.h - chromeHeight, overflow: 'hidden' }}>
            <div style={{ transform: 'translateY(' + -a.scrolls.get(n.id)! + 'px)' }}>
              {inPaintOrder(n.children).map(draw)}
            </div>
          </div>
        </>
      );
    }
    if (n.kind === 'terminal')
      return (
        <div style={{ height: '100%', color: n.color ?? '#fafaff', fontFamily: n.font ?? mono }}>
          <div style={{ ...row, height: 108, padding: '0 40px', borderBottom: '2px solid #ffffff30' }}>
            <b style={{ color: l.accent }}>❯_</b>
            <span style={line}>{n.title}</span>
          </div>
          {n.lines.map((v, i) => {
            if (t < v.t) return null;
            const k = fraction(t, { t: v.t, dur: 0.24, ease: 'out' });
            return (
              <div
                key={i}
                style={{
                  position: 'absolute',
                  left: 42,
                  right: 42,
                  top: 154 + i * n.gap + 16 * (1 - k),
                  opacity: k,
                  color: status(v.state, n.color ?? '#fafaff'),
                }}
              >
                <div style={row}>
                  {mark(v.state)}
                  <span style={line} data-typing={v.typing ? i : undefined}>
                    {terminalText(v, t)}
                  </span>
                </div>
                {v.progress && (
                  <div style={{ marginTop: 24 }}>
                    <Bar k={fraction(t, v.progress)} color={l.accent} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      );
    const k = n.progress ? fraction(t, n.progress) : 0;
    if (n.kind === 'wave') return <Wave time={t} seed={n.seed} color={fg} />;
    if (n.kind === 'progress')
      return (
        <div style={{ ...row, height: '100%' }}>
          <Bar k={k} color={status(n.state, n.color ?? l.accent)} />
        </div>
      );
    const card = n.kind === 'card';
    return (
      <div
        style={{
          ...row,
          height: '100%',
          justifyContent: n.kind === 'button' ? 'center' : 'flex-start',
          padding: n.kind === 'label' ? 0 : '0 28px',
          fontWeight: n.kind === 'input' ? 500 : 700,
          letterSpacing: '-.035em',
        }}
      >
        {card && (
          <div
            style={{ width: 112, height: 112, flexShrink: 0, borderRadius: 22, background: fg, padding: 10 }}
          >
            <Wave time={t} seed={n.seed} color={n.fill ?? l.accent} />
          </div>
        )}
        {mark(n.state)}
        <div style={{ ...line, flex: card ? 1 : undefined }}>
          <div style={line} data-typing={n.typing ? 0 : undefined}>
            {leafText(n, t)}
          </div>
          {n.detail && (
            <div
              style={{
                ...line,
                opacity: 0.72,
                fontSize: '.73em',
                fontWeight: 500,
                letterSpacing: 0,
                marginTop: 6,
              }}
            >
              {n.detail}
            </div>
          )}
        </div>
        {card && (
          <svg width="52" height="52" viewBox="0 0 52 52" style={{ flexShrink: 0 }}>
            <circle cx="26" cy="26" r="26" fill={fg} />
            <path d="M21 15L38 26L21 37Z" fill={n.fill ?? l.accent} />
          </svg>
        )}
      </div>
    );
  }
  function draw(n: Item) {
    const { dy, opacity, scale } = pose(n, t);
    if (!opacity) return null;
    const fx = l.motion && l.items.includes(n) ? accents(l, n, t) : undefined;
    if (fx?.opacity === 0) return null;
    const zoom = scale * (fx?.scale ?? 1);
    const hover = a.hover === n.id && n.kind !== 'wave' && n.kind !== 'label',
      d = a.offsets.get(n.id);
    const press = hover && a.click >= 0 && a.click < 0.22 ? Math.sin((a.click / 0.22) * Math.PI) : 0;
    const radius =
      n.kind === 'label' ||
      n.kind === 'wave' ||
      (n.kind === 'graphic' && !n.fill && n.visual.type !== 'image')
        ? 0
        : (n.radius ?? l.radius);
    const panel = n.kind === 'browser' || n.kind === 'terminal';
    return (
      <div
        key={n.id}
        data-id={n.id}
        style={{
          position: 'absolute',
          left: n.x + (d?.x ?? 0) + (fx?.dx ?? 0),
          top: n.y + dy + (d?.y ?? 0) + (fx?.dy ?? 0),
          width: n.w,
          height: n.h,
          opacity: opacity * (fx?.opacity ?? 1),
          clipPath: fx?.clipPath,
          overflow: 'hidden',
          color: n.color ?? l.ink,
          background:
            n.fill ?? (n.kind === 'browser' ? '#fafafa' : n.kind === 'terminal' ? '#141321' : undefined),
          fontSize: n.size ?? l.size,
          fontFamily: n.font ?? l.font,
          borderRadius: radius,
          ...glassStyle(l.effects, n.id),
          boxShadow: panel
            ? l.motion
              ? '0 14px 22px #05051b26'
              : '0 35px 85px #05051b66'
            : hover
              ? '0 0 0 6px ' + l.accent
              : n.kind === 'input'
                ? 'inset 0 0 0 3px #15152433'
                : undefined,
          zIndex: a.drag === n.id ? 5 : undefined,
          transformOrigin: press
            ? a.p.x - a.rects.get(n.id)!.x + 'px ' + (a.p.y - a.rects.get(n.id)!.y) + 'px'
            : undefined,
          transform: press || zoom !== 1 ? 'scale(' + zoom * (1 - 0.045 * press) + ')' : undefined,
        }}
      >
        {content(n)}
        {l.effects && <Outline effects={l.effects} n={n} radius={radius} t={t} />}
        {fx?.shadows.length ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 'inherit',
              boxShadow: fx.shadows.join(','),
              pointerEvents: 'none',
            }}
          />
        ) : null}
      </div>
    );
  }
  function compose(n: Item) {
    if (!l.motion) return draw(n);
    const style = sceneStyle(l, n.id, t);
    if (style.opacity === 0) return null;
    return (
      <div
        key={n.id}
        style={{
          position: 'absolute',
          inset: 0,
          isolation: 'isolate',
          zIndex: a.drag === n.id ? 5 : undefined,
          ...style,
        }}
      >
        {draw(n)}
      </div>
    );
  }
  const pulse = a.click / 0.36;
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: l.background }}>
      {l.background && !l.theme && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(ellipse at 80% 38%, ' + l.accent + '25, transparent 68%)',
          }}
        />
      )}
      {l.effects && <Background effects={l.effects} t={t} />}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          clipPath:
            l.motion && l.safe
              ? 'inset(' + l.safe.top + 'px ' + l.safe.x + 'px ' + l.safe.bottom + 'px)'
              : undefined,
        }}
      >
        {inPaintOrder(l.items).map(compose)}
        {l.cursor && (
          <div data-r3-cursor=""
            style={{
              opacity:
                l.cursor.end === undefined
                  ? 1
                  : 1 - fraction(t, { t: l.cursor.end - 0.25, dur: 0.25, ease: 'smooth' }),
              position: 'absolute',
              left: a.p.x,
              top: a.p.y,
              zIndex: 10,
            }}
          >
            {pulse >= 0 && pulse < 1 && (
              <div
                style={{
                  position: 'absolute',
                  width: 140,
                  height: 140,
                  left: -70,
                  top: -70,
                  opacity: 1 - pulse,
                  border: '7px solid ' + l.accent,
                  borderRadius: '50%',
                  transform: 'scale(' + pulse + ')',
                }}
              />
            )}
            <svg
              width={l.cursor.size}
              height={l.cursor.size * 1.2}
              viewBox="0 0 60 72"
              style={{
                position: 'absolute',
                left: -l.cursor.size / 15,
                top: -l.cursor.size / 15,
                filter: 'drop-shadow(0 5px 6px #0006)',
              }}
            >
              <path
                d="M4 4 L54 37 L33 40 L45 62 L33 68 L21 46 L6 60 Z"
                fill={l.ink}
                stroke="white"
                strokeWidth="5"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
