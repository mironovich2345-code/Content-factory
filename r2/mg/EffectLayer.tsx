import React from 'react';
import { cycle, sequence, type Effect } from './effects.js';
import type { Item } from './model.js';

const tau = 2 * Math.PI;
function plane(e: Effect, t: number) {
  if ('target' in e) return null;
  const k = cycle(e, t),
    a = tau * k;
  const dx = e.parallax?.x ?? 0,
    dy = e.parallax?.y ?? 0;
  const x = Math.abs(dx),
    y = Math.abs(dy);
  const style: React.CSSProperties = {
    position: 'absolute',
    inset: `-${y}px -${x}px`,
    transform: `translate(${dx * Math.sin(a)}px,${dy * Math.cos(a)}px)`,
    opacity: e.opacity,
  };
  switch (e.type) {
    case 'gradient':
      return (
        <div
          style={{ ...style, background: `linear-gradient(${e.angle + 360 * k}deg,${e.colors.join(',')})` }}
        />
      );
    case 'grid': {
      const s = e.spacing;
      const line = e.color + ' 1px, transparent 1px';
      return (
        <div
          style={{
            ...style,
            backgroundImage: e.dots
              ? `radial-gradient(circle,${e.color} 2px,transparent 2px)`
              : `linear-gradient(90deg,${line}),linear-gradient(0deg,${line})`,
            backgroundSize: s + 'px ' + s + 'px',
            backgroundPosition: s * k + 'px ' + s * k + 'px',
          }}
        />
      );
    }
    case 'particles': {
      const rand = sequence(e.seed);
      return (
        <svg style={style} width={1080 + 2 * x} height={1920 + 2 * y}>
          {Array.from({ length: e.count }, (_, i) => {
            const u = (rand() + k) % 1;
            return (
              <circle
                key={i}
                fill={e.color}
                r={e.size * (0.2 + 0.8 * rand())}
                cx={rand() * (1080 + 2 * x) + 18 * Math.sin(tau * u)}
                cy={(1 - u) * (1920 + 2 * y)}
                opacity={Math.sin(Math.PI * u) ** 2}
              />
            );
          })}
        </svg>
      );
    }
    case 'ridge': {
      const rand = sequence(e.seed);
      const points = Array.from({ length: 161 }, (_, i) => {
        const h =
          0.45 + 0.26 * Math.sin(i * 0.08 + e.seed) + 0.16 * Math.cos(i * 0.23 + e.seed) + 0.13 * rand();
        return ((1080 + 2 * x) * i) / 160 + ',' + (y + e.y - e.height * h);
      });
      return (
        <svg style={style} width={1080 + 2 * x} height={1920 + 2 * y}>
          <polygon
            fill={e.color}
            points={`0,${1920 + 2 * y} ${points.join(' ')} ${1080 + 2 * x},${1920 + 2 * y}`}
          />
        </svg>
      );
    }
    case 'radial':
      return (
        <svg style={style} width={1080 + 2 * x} height={1920 + 2 * y}>
          <g
            transform={`translate(${x + e.x} ${y + e.y}) rotate(${k * 360})`}
            stroke={e.color}
            strokeWidth={(e.radius * 3) / e.count}
          >
            {Array.from({ length: e.count }, (_, i) => {
              const angle = (tau * i) / e.count;
              return (
                <line
                  key={i}
                  transform={`rotate(${(360 * i) / e.count})`}
                  y1={e.radius * 0.65}
                  y2={
                    e.radius * (0.82 + 0.11 * Math.cos(angle * 5 + a) + 0.06 * Math.sin(angle * 13 - 2 * a))
                  }
                />
              );
            })}
          </g>
        </svg>
      );
    case 'glow':
    case 'flare': {
      const r = e.radius;
      const spot = { ...style, inset: undefined, left: e.x - r, top: e.y - r, width: 2 * r, height: 2 * r };
      if (e.type === 'glow')
        return (
          <div
            style={{
              ...spot,
              opacity: e.opacity * (1 - (e.pulse * (1 - Math.cos(a))) / 2),
              background: `radial-gradient(closest-side,${e.color} ${100 * e.core}%,${e.color}00 100%)`,
            }}
          />
        );
      return (
        <div
          style={{
            ...spot,
            transform: style.transform + ` rotate(${e.angle + 180 * k}deg)`,
            background: `radial-gradient(closest-side,${e.color},transparent 60%)`,
          }}
        >
          {[0, 90].map((angle) => (
            <div
              key={angle}
              style={{
                position: 'absolute',
                inset: 0,
                transform: `rotate(${angle}deg)`,
                background: `radial-gradient(50% 2% at center,white,${e.color}00)`,
              }}
            />
          ))}
        </div>
      );
    }
  }
}
export function Background({ effects, t }: { effects: Effect[]; t: number }) {
  if (!effects.some((e) => !('target' in e))) return null;
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      {effects.map((e, i) => (
        <React.Fragment key={i}>{plane(e, t)}</React.Fragment>
      ))}
    </div>
  );
}
export function glassStyle(effects: Effect[] | undefined, id: string): React.CSSProperties | undefined {
  const e = effects?.find((v) => v.type === 'glass' && v.target === id);
  if (e?.type === 'glass')
    return {
      backdropFilter: `blur(${e.blur}px)`,
      background:
        e.color +
        Math.round(e.opacity * 255)
          .toString(16)
          .padStart(2, '0'),
      backgroundImage: 'linear-gradient(130deg,#ffffff20,transparent 60%)',
    };
}
export function Outline({
  effects,
  n,
  radius,
  t,
}: {
  effects: Effect[];
  n: Item;
  radius: number;
  t: number;
}) {
  const e = effects.find((v) => v.type === 'outline' && v.target === n.id);
  if (e?.type !== 'outline') return null;
  const d = e.width / 2;
  return (
    <svg width={n.w} height={n.h} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <rect
        x={d}
        y={d}
        width={n.w - e.width}
        height={n.h - e.width}
        rx={Math.max(0, Math.min(radius, n.w / 2, n.h / 2) - d)}
        fill="none"
        stroke={e.color}
        opacity={e.opacity}
        strokeWidth={e.width}
        pathLength={1}
        strokeDasharray={`${e.span} ${1 - e.span}`}
        strokeDashoffset={-cycle(e, t)}
      />
    </svg>
  );
}
