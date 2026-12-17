import React from 'react';
import { Img } from 'remotion';
import { fraction, type Item, type Layer } from './model.js';
import { themes } from './graphics.js';

type GraphicItem = Extract<Item, { kind: 'graphic' }>;
type Align = 'left' | 'center' | 'right';
const clamp = (k: number) => Math.min(1, Math.max(0, k));
const icons = {
  cup: 'M15 32H70V56A25 25 0 0 1 45 81H40A25 25 0 0 1 15 56Z M70 38H80A12 12 0 0 1 80 62H70 M9 90H85 M32 20Q24 12 32 5M52 20Q44 12 52 5',
  ticket: 'M16 12H84V88L67 78L50 88L33 78L16 88Z M32 34H68M32 52H55',
  check: 'M10 53L38 81L89 20',
  clock: 'M50 8A42 42 0 1 0 50.1 8 M50 24V51L68 63',
  spark: 'M50 5Q52 47 95 50Q52 53 50 95Q48 53 5 50Q48 47 50 5Z',
};
function symbol(
  name: keyof typeof icons | 'sun' | 'moon',
  x: number,
  y: number,
  s: number,
  color: string,
  k: number,
  phase = 0.5,
) {
  return (
    <g
      transform={`translate(${x} ${y}) scale(${s / 100})`}
      fill="none"
      stroke={color}
      strokeWidth={6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'sun' ? (
        <g transform={`rotate(${k * 40} 50 50)`}>
          <circle cx={50} cy={50} r={26} fill={color} />
          {Array.from({ length: 12 }, (_, i) => (
            <path key={i} d="M50 4V12" transform={`rotate(${30 * i} 50 50)`} />
          ))}
        </g>
      ) : name === 'moon' ? (
        <g stroke="none">
          <circle cx={50} cy={50} r={47} fill="#454871" />
          <path
            d={`M50 3 A47 47 0 0 1 50 97 A${Math.abs(1 - 2 * phase) * 47} 47 0 0 ${phase > 0.5 ? 1 : 0} 50 3`}
            fill={color}
          />
          {[
            [68, 37, 9],
            [36, 68, 11],
            [77, 59, 4],
            [38, 25, 5],
            [59, 79, 4],
          ].map(([cx, cy, r], i) => (
            <circle key={i} cx={cx} cy={cy} r={r} fill="#242342" opacity={0.14} />
          ))}
        </g>
      ) : (
        <path d={icons[name]} pathLength={1} strokeDasharray={1} strokeDashoffset={1 - k} />
      )}
    </g>
  );
}

// SVG line boxes use the same installed fonts as Chromium. Measure the final
// string, not its currently visible prefix, so revealing words never shifts it.
export function Graphic({ n, layer, time }: { n: GraphicItem; layer: Layer; time: number }) {
  const v = n.visual,
    { w, h } = n,
    theme = themes[layer.theme ?? 'technology'];
  const fg = n.color ?? layer.ink,
    accent = n.accent ?? layer.accent,
    font = n.font ?? layer.font;
  const k = fraction(time, { t: n.t, dur: n.animate, ease: n.easing ?? 'smooth' });
  const size = n.size ?? Math.min(layer.size * 1.5, h * 0.65);
  const ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  function fit(str: string, width: number, height: number, max: number, weight: string) {
    if (ctx) ctx.font = weight + ' 100px "' + font + '"';
    const measured = ctx ? ctx.measureText(str).width / 100 : str.length * 0.68;
    return Math.min(max, height * 0.75, (width * 0.965) / Math.max(0.01, measured));
  }
  function line(
    str: string,
    x: number,
    y: number,
    width: number,
    height: number,
    max = size,
    color = fg,
    align: Align = 'left',
    weight: string = n.weight,
  ) {
    return (
      <text
        x={x + width * (align === 'center' ? 0.5 : align === 'right' ? 1 : 0)}
        y={y + height / 2}
        dominantBaseline="central"
        textAnchor={align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start'}
        fill={color}
        fontSize={fit(str, width, height, max, weight)}
        fontWeight={weight}
      >
        {str}
      </text>
    );
  }
  const stage = (i: number, count: number) => clamp(k * (1 + (count - 1) * 0.65) - i * 0.65);
  function body() {
    switch (v.type) {
      case 'heading': {
        const lines = v.text.split('\n');
        if (lines.length === 1 && fit(v.text, w, h, size, n.weight) < size * 0.78 && h > size * 1.5) {
          const words = v.text.split(/\s+/);
          lines.length = 0;
          let current = '';
          for (const word of words) {
            const next = current ? current + ' ' + word : word;
            if (current && fit(next, w, h, size, n.weight) < size * 0.88) {
              lines.push(current);
              current = word;
            } else current = next;
          }
          lines.push(current);
        }
        const lh = h / lines.length;
        const fs = Math.min(...lines.map((s) => fit(s, w, lh, size, n.weight)));
        let index = 0;
        const count = v.text.split(/\s+/).length;
        return lines.map((s, j) => (
          <text
            key={j}
            x={v.align === 'center' ? w / 2 : v.align === 'right' ? w : 0}
            y={lh * (j + 0.5)}
            fontSize={fs}
            fontWeight={n.weight}
            textAnchor={v.align === 'center' ? 'middle' : v.align === 'right' ? 'end' : 'start'}
            dominantBaseline="central"
          >
            {s
              .trim()
              .split(/\s+/)
              .map((word, i) => {
                const id = index++,
                  p = stage(id, count);
                return (
                  <tspan key={i} opacity={p} fill={v.highlight.includes(id) ? accent : fg}>
                    {i ? ' ' : ''}
                    {word}
                  </tspan>
                );
              })}
          </text>
        ));
      }
      case 'counter': {
        const format = (value: number) => value.toFixed(v.decimals).replace('.', ',') + v.unit;
        const max = Math.min(...[v.from, v.to].map((val) => fit(format(val), w, h, size, n.weight)));
        return line(format(v.from + (v.to - v.from) * k), 0, 0, w, h, max, fg, v.align);
      }
      case 'info': {
        const pad = Math.min(w * 0.06, h * 0.16),
          s = v.icon ? Math.min(h * 0.61, w * 0.2) : 0;
        const x = v.icon ? s + pad * 2 : pad;
        return (
          <>
            {v.icon && symbol(v.icon, pad, (h - s) / 2, s, accent, k)}
            {line(v.title, x, v.detail ? h * 0.12 : 0, w - x - pad, v.detail ? h * 0.42 : h)}
            {v.detail && line(v.detail, x, h * 0.53, w - x - pad, h * 0.34, size * 0.7, fg, 'left', '400')}
          </>
        );
      }
      case 'sequence': {
        if (v.mode === 'timeline') {
          const col = w / v.steps.length;
          const y = h * 0.3;
          return (
            <>
              <line x1={col / 2} x2={col / 2 + (w - col) * k} y1={y} y2={y} stroke={accent} strokeWidth={6} />
              {v.steps.map((step, i) => (
                <g key={i} opacity={stage(i, v.steps.length)}>
                  <circle cx={(i + 0.5) * col} cy={y} r={Math.min(h * 0.1, col * 0.1)} fill={accent} />
                  {line(step.title, i * col, h * 0.45, col, h * 0.29, size, fg, 'center')}
                  {step.detail &&
                    line(step.detail, i * col, h * 0.74, col, h * 0.25, size * 0.6, fg, 'center', '400')}
                </g>
              ))}
            </>
          );
        }
        const rh = h / v.steps.length,
          s = Math.min(rh * 0.5, w * 0.16),
          x = s + 30;
        return v.steps.map((step, i) => {
          const p = stage(i, v.steps.length),
            y = i * rh,
            cy = y + rh / 2;
          return (
            <g key={i}>
              {i < v.steps.length - 1 && v.mode !== 'checklist' && (
                <line
                  x1={s / 2}
                  x2={s / 2}
                  y1={cy + s * 0.56}
                  y2={cy + s * 0.56 + (rh - s * 1.12) * p}
                  stroke={accent}
                  strokeWidth={5}
                />
              )}
              <g opacity={0.12 + 0.88 * p}>
                <rect
                  x={1}
                  y={cy - s / 2}
                  width={s - 2}
                  height={s}
                  rx={v.mode === 'checklist' ? s * 0.25 : s / 2}
                  fill={accent}
                />
                {v.mode === 'checklist' || step.icon
                  ? symbol(
                      v.mode === 'checklist' ? 'check' : step.icon!,
                      s * 0.22,
                      cy - s * 0.28,
                      s * 0.56,
                      theme.paper,
                      p,
                    )
                  : line(String(i + 1), 0, cy - s / 2, s, s, s * 0.55, theme.paper, 'center')}
                {line(step.title, x, step.detail ? y + rh * 0.15 : y, w - x, step.detail ? rh * 0.4 : rh)}
                {step.detail &&
                  line(step.detail, x, y + rh * 0.53, w - x, rh * 0.31, size * 0.68, fg, 'left', '400')}
              </g>
            </g>
          );
        });
      }
      case 'compare':
        return [v.before, v.after].map((entry, i) => {
          const cw = w * 0.484,
            p = stage(i, 2);
          return (
            <g key={i} opacity={p} transform={`translate(${i * w * 0.516} 0)`}>
              <rect width={cw} height={h} rx={layer.radius} fill={i ? accent : theme.panel} />
              {line(v.labels[i]!, cw * 0.08, h * 0.07, cw * 0.84, h * 0.22, size * 0.62, i ? theme.paper : fg)}
              {line(entry.title, cw * 0.08, h * 0.32, cw * 0.84, h * 0.34, size, i ? theme.paper : fg)}
              {entry.detail &&
                line(
                  entry.detail,
                  cw * 0.08,
                  h * 0.68,
                  cw * 0.84,
                  h * 0.22,
                  size * 0.55,
                  i ? theme.paper : fg,
                  'left',
                  '400',
                )}
            </g>
          );
        });
      case 'connection': {
        const vertical = ['down', 'up'].includes(v.direction),
          len = vertical ? h : w,
          half = Math.min(22, (vertical ? w : h) * 0.34, len * 0.2);
        const angle = { right: 0, down: 90, left: 180, up: -90 }[v.direction];
        const end = (len - 12) * k;
        return (
          <g
            transform={`translate(${w / 2} ${h / 2}) rotate(${angle}) translate(${6 - len / 2} 0)`}
            stroke={fg}
            strokeWidth={7}
            strokeLinecap="round"
            fill="none"
          >
            <path d={`M0 0 H${end}`} strokeDasharray={v.dashed ? '14 18' : undefined} />
            {v.arrow && end > half && <path d={`M${end - half} -${half}L${end} 0l-${half} ${half}`} />}
          </g>
        );
      }
      case 'icon': {
        const s = Math.min(w, h),
          phase = v.fromPhase ?? v.phase;
        return symbol(v.name, (w - s) / 2, (h - s) / 2, s, fg, k, phase + (v.phase - phase) * k);
      }
      case 'chart': {
        const pts = v.points,
          max = Math.max(...pts.map((p) => p.value)) || 1;
        if (v.mode === 'comparison')
          return pts.map((p, i) => {
            const rh = h / 2,
              y = i * rh;
            return (
              <g key={i}>
                {line(p.label, 0, y, w * 0.56, rh * 0.45)}
                {line(p.value + v.unit, w * 0.56, y, w * 0.44, rh * 0.45, size, p.color ?? accent, 'right')}
                <rect y={y + rh * 0.52} width={w} height={rh * 0.23} rx={10} fill={fg} opacity={0.12} />
                <rect
                  y={y + rh * 0.52}
                  width={((w * p.value) / max) * k}
                  height={rh * 0.23}
                  rx={10}
                  fill={p.color ?? accent}
                />
              </g>
            );
          });
        const col = w / pts.length;
        const xy = pts.map((p, i) => ({ x: (i + 0.5) * col, y: h * (0.82 - (0.6 * p.value) / max) }));
        return (
          <>
            {[0.22, 0.52, 0.82].map((y) => (
              <line key={y} x2={w} y1={y * h} y2={y * h} stroke={fg} opacity={0.22} strokeWidth={2} />
            ))}
            {v.mode === 'line' && (
              <polyline
                points={xy.map((p) => p.x + ',' + p.y).join(' ')}
                fill="none"
                stroke={accent}
                strokeWidth={9}
                strokeLinejoin="round"
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - k}
              />
            )}
            {pts.map((p, i) => {
              const { x, y } = xy[i]!,
                color = p.color ?? accent;
              const valueHeight = (0.82 * h - y) * k;
              return (
                <g key={i}>
                  {v.mode === 'bar' ? (
                    <rect
                      x={x - col * 0.32}
                      y={0.82 * h - valueHeight}
                      width={col * 0.64}
                      height={valueHeight}
                      fill={color}
                      rx={12}
                    />
                  ) : (
                    <circle cx={x} cy={y} r={13 * stage(i, pts.length)} fill={color} />
                  )}
                  <g opacity={stage(i, pts.length)}>
                    {line(p.value + v.unit, col * i, y - h * 0.18, col, h * 0.15, size, color, 'center')}
                  </g>
                  {line(p.label, col * i, h * 0.84, col, h * 0.16, size * 0.83, fg, 'center', '400')}
                </g>
              );
            })}
          </>
        );
      }
      case 'image':
        return null;
    }
  }
  if (v.type === 'image')
    return (
      <Img
        src={v.src}
        alt={v.alt}
        style={{
          width: '100%',
          height: '100%',
          objectFit: v.fit,
          transform: 'scale(' + (1 + k * (v.zoom - 1)) + ')',
        }}
      />
    );
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${w} ${h}`}
      fontFamily={font}
      style={{ display: 'block', fontVariantNumeric: 'tabular-nums' }}
    >
      {body()}
    </svg>
  );
}
