import type React from 'react';
import { wrapText } from '../props/Props.js';
import { FONT_FAMILY, PALETTE as P, STROKE } from '../style/tokens.js';
import { montserrat800Width } from '../style/montserrat800.js';
import type { SceneT } from './schema.js';

/**
 * Графические блоки GENNADY 3.0 (типографика, инфографика, демонстрация, инструкции).
 * Рисуются поверх сцены в координатах экрана 1080×1920: камера их не сдвигает, поэтому они не обрезаются при наезде.
 * Каждый блок появляется в b.t, элементы раскрываются по своим временам — новый визуальный акцент каждые 1,5–3 с.
 */

export type BlockT = SceneT['blocks'][number];
type Item = BlockT['items'][number];

const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (x: number) => {
  const c = clamp(x);
  return c * c * (3 - 2 * c);
};
/** «Пружинка» появления: 0 → 1 с небольшим перелётом. */
const spring = (age: number, dur = 0.35) => (age <= 0 ? 0 : age >= dur ? 1 : 1 - Math.cos((age / dur) * Math.PI * 1.5) * (1 - age / dur) * 0.9 - (1 - ease(age / (dur * 0.5))) * 0.1);
/** Средняя ширина символа Montserrat 800 (кириллица) в долях кегля — с запасом, чтобы текст не выходил за карточки. */
const charW = 0.66;

export function blockBox(b: BlockT): { x: number; y: number; w: number; h: number } {
  const h = b.type === 'headline' ? b.h : Math.max(b.h, fittedBlockHeight(b) ?? 0);
  return { x: b.x - b.w / 2, y: b.y - h / 2, w: b.w, h };
}

/** Активна ли подсветка и какой индекс подсвечен в момент t. */
function highlightAt(b: BlockT, t: number): number {
  let idx = -1;
  for (const h of b.highlight) if (t >= h.t) idx = h.index;
  return idx;
}

function fitFont(lines: string[], w: number, max: number, min: number): number {
  const longest = Math.max(1, ...lines.map((l) => [...l].length));
  return Math.max(min, Math.min(max, w / (longest * charW)));
}

/** Строка с акцентными словами (красным). */
function AccentText({ text, accents, x, y, fs, fill, anchor = 'middle', weight = 800, revealT, age }: { text: string; accents: string[]; x: number; y: number; fs: number; fill: string; anchor?: 'middle' | 'start'; weight?: number; revealT?: number; age?: number }) {
  const words = text.split(' ');
  const low = accents.map((a) => a.toLowerCase());
  const isAccent = (w: string) => low.some((a) => a.split(' ').some((p) => p && w.toLowerCase().replace(/[.,!?:;«»"—]/g, '').startsWith(p.replace(/[.,!?:;«»"—]/g, ''))));
  return (
    <text x={x} y={y} textAnchor={anchor} fontSize={fs} fontWeight={weight} fontFamily={FONT_FAMILY} fill={fill}>
      {words.map((w, i) => {
        const vis = revealT === undefined || age === undefined ? 1 : clamp((age - i * revealT) / 0.12);
        return (
          <tspan key={i} fill={isAccent(w) ? P.red : fill} opacity={vis}>
            {i ? ' ' : ''}
            {w}
          </tspan>
        );
      })}
    </text>
  );
}

// ---------------------------------------------------------------- иконки

export function Icon({ name, size = 80, color = P.ink, bg = P.creamLight, onRed = false }: { name: Item['icon']; size?: number; color?: string; bg?: string; onRed?: boolean }) {
  const s = size / 100;
  // акцентные значки красные; на красной подложке — светлые, иначе их не видно
  const red = onRed ? P.creamLight : P.red;
  const st = { stroke: color, strokeWidth: 7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  let g: React.ReactNode;
  switch (name) {
    case 'person':
      g = (
        <>
          <circle cx={0} cy={-18} r={18} {...st} fill={bg} />
          <path d="M -32 38 Q -32 6 0 6 Q 32 6 32 38 Z" {...st} fill={bg} />
        </>
      );
      break;
    case 'boss':
      g = (
        <>
          <circle cx={0} cy={-18} r={18} {...st} fill={bg} />
          <path d="M -32 38 Q -32 6 0 6 Q 32 6 32 38 Z" {...st} fill={bg} />
          <path d="M -6 8 L 0 30 L 6 8 Z" fill={red} />
          <path d="M -20 -40 L -12 -50 L 0 -42 L 12 -50 L 20 -40 Z" fill={red} />
        </>
      );
      break;
    case 'money':
      g = (
        <>
          <rect x={-40} y={-24} width={80} height={48} rx={8} {...st} fill={bg} />
          <circle cx={0} cy={0} r={12} {...st} />
        </>
      );
      break;
    case 'doc':
    case 'task':
      g = (
        <>
          <path d="M -28 -40 L 14 -40 L 28 -26 L 28 40 L -28 40 Z" {...st} fill={bg} />
          {name === 'doc' ? <path d="M -14 -14 L 14 -14 M -14 2 L 14 2 M -14 18 L 6 18" {...st} strokeWidth={5} /> : <path d="M -14 0 L -4 12 L 16 -12" {...st} stroke={red} />}
        </>
      );
      break;
    case 'time':
      g = (
        <>
          <circle cx={0} cy={0} r={36} {...st} fill={bg} />
          <path d="M 0 -20 L 0 0 L 16 10" {...st} />
        </>
      );
      break;
    case 'chart':
      g = <path d="M -36 36 L -36 -36 M -36 36 L 36 36 M -24 20 L -6 0 L 8 12 L 30 -18" {...st} />;
      break;
    case 'ai':
      g = (
        <>
          <rect x={-34} y={-30} width={68} height={60} rx={14} {...st} fill={bg} />
          <circle cx={-12} cy={-2} r={6} fill={red} />
          <circle cx={12} cy={-2} r={6} fill={red} />
          <path d="M 0 -30 L 0 -42" {...st} />
        </>
      );
      break;
    case 'check':
      g = <path d="M -28 2 L -8 24 L 30 -22" {...st} stroke={red} strokeWidth={10} />;
      break;
    case 'cross':
      g = <path d="M -24 -24 L 24 24 M 24 -24 L -24 24" {...st} stroke={red} strokeWidth={10} />;
      break;
    case 'up':
      g = <path d="M 0 32 L 0 -30 M -22 -8 L 0 -30 L 22 -8" {...st} stroke={red} strokeWidth={9} />;
      break;
    case 'down':
      g = <path d="M 0 -32 L 0 30 M -22 8 L 0 30 L 22 8" {...st} stroke={red} strokeWidth={9} />;
      break;
    case 'question':
      g = <path d="M -16 -16 Q -16 -36 4 -36 Q 22 -36 22 -18 Q 22 -4 2 4 L 2 14 M 2 30 L 2 32" {...st} stroke={red} strokeWidth={9} />;
      break;
    case 'bell':
      g = (
        <>
          <path d="M -30 22 Q -26 -30 0 -32 Q 26 -30 30 22 Z" {...st} fill={bg} />
          <path d="M -38 22 L 38 22" {...st} />
          <circle cx={0} cy={34} r={8} fill={red} />
        </>
      );
      break;
    case 'bookmark':
      g = <path d="M -24 -38 L 24 -38 L 24 40 L 0 20 L -24 40 Z" {...st} fill={bg} />;
      break;
    case 'comment':
      g = (
        <>
          <path d="M -38 -28 L 38 -28 L 38 18 L -6 18 L -24 36 L -22 18 L -38 18 Z" {...st} fill={bg} />
          <path d="M -22 -8 L 22 -8 M -22 4 L 8 4" {...st} strokeWidth={5} />
        </>
      );
      break;
    case 'mail':
      g = (
        <>
          <rect x={-38} y={-26} width={76} height={52} rx={6} {...st} fill={bg} />
          <path d="M -38 -24 L 0 6 L 38 -24" {...st} />
        </>
      );
      break;
    default:
      return null;
  }
  return <g transform={`scale(${s})`}>{g}</g>;
}

// ---------------------------------------------------------------- блоки

interface Ctx {
  b: BlockT;
  t: number;
  age: number;
  dark: boolean;
  ink: string;
  card: string;
  sub: string;
}

function measuredLines(text: string, width: number, fontSize: number, letterSpacing = 0): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.trim().split(/[ \t\n]+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && montserrat800Width(next, fontSize, letterSpacing) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function headlineLayout(b: BlockT) {
  const width = b.w - 40;
  const text = b.text ?? '';
  const longestWord = Math.max(1, ...text.split(/[ \t\n]+/).map((word) => montserrat800Width(word, 1)));
  const fs = Math.max(56, Math.min(128, Math.floor(width / 8), Math.floor(width / longestWord)));
  const lines = measuredLines(text, width, fs);
  const title = measuredLines((b.title ?? '').toUpperCase(), width, 40, 4);
  const lh = fs * 1.16;
  const titleH = title.length ? title.length * 48 + 12 : 0;
  return { lines, title, width, fs, lh, titleH, height: 28 + titleH + lines.length * lh };
}

function iconsLayout(b: BlockT) {
  const cols = Math.min(b.items.length > 6 ? 3 : 4, Math.max(1, b.items.length));
  const cell = Math.min(200, b.w / cols);
  const rows = Math.ceil(b.items.length / cols);
  // Верхние и нижние подписи входят в footprint, включая небольшой перелёт пружинки.
  const height = rows * cell + (b.title ? 100 : 0) + (b.items.some((item) => item.label) ? 78 : 24);
  return { cols, cell, rows, height };
}

function tipCardLayout(b: BlockT) {
  const lines = measuredLines(b.text ?? '', b.w - 100, 46);
  const fs = 46;
  const height = 146 + lines.length * fs * 1.2;
  return { lines, fs, height };
}

export function fittedBlockHeight(b: BlockT): number | undefined {
  if (b.type === 'headline') return Math.ceil(headlineLayout(b).height);
  if (b.type === 'icons') return Math.ceil(iconsLayout(b).height);
  if (b.type === 'card') return Math.ceil(tipCardLayout(b).height);
  return undefined;
}

export function textLayoutProblems(b: BlockT): string[] {
  if (b.type === 'icons') {
    const { cell: width } = iconsLayout(b);
    const problems: string[] = [];
    const title = b.title ? b.title + (b.suffix ? ` ${b.items.length}${b.suffix}` : '') : '';
    if (montserrat800Width(title, 50) > b.w) problems.push('заголовок иконок шире блока');
    if (b.items.some((item) => [...(item.label ?? '')].length * 28 * charW > width)) problems.push('подпись иконки шире своей ячейки');
    if (b.items.length > 0 && width < 90) problems.push('не хватает места для читаемых иконок');
    return problems;
  }
  if (b.type === 'card') {
    const { lines, fs } = tipCardLayout(b);
    return lines.some((line) => montserrat800Width(line, fs) > b.w - 100) ||
      montserrat800Width((b.title ?? '').toUpperCase(), 36, 2) > b.w - 100 ? ['строка карточки шире блока'] : [];
  }
  if (b.type !== 'headline') return [];
  const { lines, title, width, fs, height } = headlineLayout(b);
  const problems: string[] = [];
  if (lines.some((line) => montserrat800Width(line, fs) > width) || title.some((line) => montserrat800Width(line, 40, 4) > width)) problems.push('строка шире блока');
  if (height > b.h) problems.push('строки не помещаются по высоте');
  return problems;
}

function Headline({ b, age, ink }: Ctx) {
  const { lines, title, fs, lh, titleH, height } = headlineLayout(b);
  const top = b.y - height / 2 + 14;
  let wi = 0;
  return (
    <g>
      {title.map((line, i) => (
        <text key={i} x={b.x} y={top + 40 + i * 48} textAnchor="middle" fontSize={40} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red} letterSpacing={4}>
          {line}
        </text>
      ))}
      {lines.map((l, i) => {
        const start = wi;
        wi += l.split(' ').length;
        return <AccentText key={i} text={l} accents={b.accents} x={b.x} y={top + titleH + fs + i * lh} fs={fs} fill={ink} revealT={0.07} age={age - start * 0.07} />;
      })}
    </g>
  );
}

const fmt = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

function BigNumber({ b, age, ink, sub }: Ctx) {
  const from = b.from ?? 0;
  const to = b.to ?? 0;
  const v = from + (to - from) * ease(age / b.dur);
  const label = `${b.prefix}${fmt(v)}${b.suffix}`;
  const final = `${b.prefix}${fmt(to)}${b.suffix}`;
  const fs = Math.min(220, b.w / (Math.max([...label].length, [...final].length) * 0.62));
  return (
    <g>
      <text x={b.x} y={b.y + fs * 0.32} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={to < from ? P.red : ink}>
        {label}
      </text>
      {b.title && (
        <text x={b.x} y={b.y + fs * 0.32 + 70} textAnchor="middle" fontSize={44} fontWeight={700} fontFamily={FONT_FAMILY} fill={sub}>
          {b.title}
        </text>
      )}
    </g>
  );
}

function Bars({ b, t, ink, sub }: Ctx) {
  const n = Math.max(1, b.items.length);
  const max = Math.max(1e-9, ...b.items.map((i) => i.value ?? 0));
  const gap = 30;
  const bw = (b.w - gap * (n - 1)) / n;
  const base = b.y + b.h / 2 - 70;
  const hmax = b.h - 170;
  const hl = highlightAt(b, t);
  return (
    <g>
      {b.title && (
        <text x={b.x} y={b.y - b.h / 2 + 40} textAnchor="middle" fontSize={44} fontWeight={800} fontFamily={FONT_FAMILY} fill={ink}>
          {b.title}
        </text>
      )}
      <line x1={b.x - b.w / 2} y1={base} x2={b.x + b.w / 2} y2={base} stroke={sub} strokeWidth={STROKE.thin} />
      {b.items.map((it, i) => {
        const k = ease((t - it.t) / 0.6);
        if (t < it.t) return null;
        const h = ((it.value ?? 0) / max) * hmax * k;
        const x = b.x - b.w / 2 + i * (bw + gap);
        const red = it.accent || hl === i;
        return (
          <g key={i}>
            <rect x={x} y={base - h} width={bw} height={h} rx={10} fill={red ? P.red : sub} />
            <text x={x + bw / 2} y={base - h - 18} textAnchor="middle" fontSize={44} fontWeight={800} fontFamily={FONT_FAMILY} fill={red ? P.red : ink} opacity={k}>
              {it.text ?? fmt(it.value ?? 0)}
            </text>
            {it.label && (
              <text x={x + bw / 2} y={base + 50} textAnchor="middle" fontSize={34} fontWeight={700} fontFamily={FONT_FAMILY} fill={ink}>
                {it.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function LineChart({ b, t, ink, sub }: Ctx) {
  const n = b.items.length;
  if (n < 2) return null;
  const max = Math.max(1e-9, ...b.items.map((i) => i.value ?? 0));
  const pts = b.items.map((it, i) => [b.x - b.w / 2 + (i / (n - 1)) * b.w, b.y + b.h / 2 - 60 - ((it.value ?? 0) / max) * (b.h - 140)] as const);
  const shown = b.items.filter((it) => t >= it.t).length;
  const last = b.items[shown]?.t;
  const prev = b.items[shown - 1]?.t ?? b.t;
  const part = last === undefined ? 0 : clamp((t - prev) / Math.max(0.01, last - prev));
  const path = pts.slice(0, Math.max(1, shown)).map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ');
  const tail = shown >= 1 && shown < n ? ` L ${pts[shown - 1]![0] + (pts[shown]![0] - pts[shown - 1]![0]) * part} ${pts[shown - 1]![1] + (pts[shown]![1] - pts[shown - 1]![1]) * part}` : '';
  return (
    <g>
      <line x1={b.x - b.w / 2} y1={b.y + b.h / 2 - 60} x2={b.x + b.w / 2} y2={b.y + b.h / 2 - 60} stroke={sub} strokeWidth={STROKE.thin} />
      <path d={path + tail} fill="none" stroke={P.red} strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" />
      {pts.slice(0, shown).map((p, i) => (
        <g key={i}>
          <circle cx={p[0]} cy={p[1]} r={14} fill={P.red} stroke={ink} strokeWidth={STROKE.thin} />
          {b.items[i]!.label && (
            <text x={p[0]} y={b.y + b.h / 2 - 10} textAnchor="middle" fontSize={32} fontWeight={700} fontFamily={FONT_FAMILY} fill={ink}>
              {b.items[i]!.label}
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

function Card({ x, y, w, h, fill, stroke, children, scale = 1, opacity = 1 }: { x: number; y: number; w: number; h: number; fill: string; stroke: string; children?: React.ReactNode; scale?: number; opacity?: number }) {
  return (
    <g opacity={opacity} transform={`translate(${x + w / 2} ${y + h / 2}) scale(${scale}) translate(${-x - w / 2} ${-y - h / 2})`}>
      <rect x={x} y={y} width={w} height={h} rx={28} fill={fill} stroke={stroke} strokeWidth={STROKE.main} />
      {children}
    </g>
  );
}

function BeforeAfter({ b, t, ink, card }: Ctx) {
  const [a, c] = b.items;
  const cw = (b.w - 120) / 2;
  const top = b.y - b.h / 2;
  const cell = (it: Item | undefined, x: number, red: boolean) => {
    if (!it || t < it.t) return null;
    const s = spring(t - it.t);
    const fs = Math.min(110, (cw - 40) / (Math.max(1, [...(it.text ?? '')].length) * 0.6));
    return (
      <Card x={x} y={top} w={cw} h={b.h} fill={red ? P.red : card} stroke={P.ink} scale={s}>
        <text x={x + cw / 2} y={top + 70} textAnchor="middle" fontSize={40} fontWeight={800} fontFamily={FONT_FAMILY} fill={red ? P.creamLight : ink} letterSpacing={2}>
          {(it.label ?? '').toUpperCase()}
        </text>
        <text x={x + cw / 2} y={top + b.h / 2 + fs * 0.45} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={red ? P.creamLight : ink}>
          {it.text}
        </text>
        {it.icon && (
          <g transform={`translate(${x + cw / 2} ${top + b.h - 70})`}>
            <Icon name={it.icon} size={70} color={red ? P.creamLight : ink} bg={red ? P.red : card} onRed={red} />
          </g>
        )}
      </Card>
    );
  };
  const arrowK = c ? ease((t - c.t) / 0.3) : 0;
  return (
    <g>
      {cell(a, b.x - b.w / 2, !!a?.accent)}
      {arrowK > 0 && <path d={`M ${b.x - 40} ${b.y} L ${b.x - 40 + 70 * arrowK} ${b.y} M ${b.x + 10} ${b.y - 24} L ${b.x + 34} ${b.y} L ${b.x + 10} ${b.y + 24}`} stroke={P.red} strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={arrowK} />}
      {cell(c, b.x + 60, c?.accent ?? true)}
    </g>
  );
}

function Timer({ b, age, ink, sub }: Ctx) {
  const from = b.from ?? 3600;
  const to = b.to ?? 0;
  const v = from + (to - from) * ease(age / b.dur);
  const r = Math.min(b.w, b.h) / 2 - 20;
  const frac = clamp(v / Math.max(from, to, 1));
  const a = frac * Math.PI * 2;
  const mm = Math.floor(v / 60);
  const ss = Math.floor(v % 60);
  const label = mm >= 60 ? `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  const ex = b.x + Math.sin(a) * r;
  const ey = b.y - Math.cos(a) * r;
  return (
    <g>
      <circle cx={b.x} cy={b.y} r={r} fill="none" stroke={sub} strokeWidth={26} />
      {frac > 0.001 && <path d={`M ${b.x} ${b.y - r} A ${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${ex} ${ey}`} fill="none" stroke={P.red} strokeWidth={26} strokeLinecap="round" />}
      <text x={b.x} y={b.y + r * 0.16} textAnchor="middle" fontSize={r * 0.5} fontWeight={800} fontFamily={FONT_FAMILY} fill={ink}>
        {label}
      </text>
      {b.title && (
        <text x={b.x} y={b.y + r * 0.52} textAnchor="middle" fontSize={r * 0.17} fontWeight={700} fontFamily={FONT_FAMILY} fill={sub}>
          {b.title}
        </text>
      )}
    </g>
  );
}

function Flow({ b, t, ink, card }: Ctx) {
  const n = Math.max(1, b.items.length);
  const gap = 70;
  const nh = Math.min(200, (b.h - gap * (n - 1)) / n);
  const top = b.y - (n * nh + (n - 1) * gap) / 2;
  return (
    <g>
      {b.items.map((it, i) => {
        if (t < it.t) return null;
        const s = spring(t - it.t);
        const y = top + i * (nh + gap);
        const red = !!it.accent;
        const lines = wrapText(it.text ?? it.label ?? '', Math.floor((b.w - 200) / (50 * charW)));
        const fs = Math.min(54, fitFont(lines, b.w - 200, 54, 34));
        return (
          <g key={i}>
            {i > 0 && <path d={`M ${b.x} ${y - gap + 8} L ${b.x} ${y - 10} M ${b.x - 18} ${y - 30} L ${b.x} ${y - 10} L ${b.x + 18} ${y - 30}`} stroke={P.red} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={ease((t - it.t) / 0.25)} />}
            <Card x={b.x - b.w / 2} y={y} w={b.w} h={nh} fill={red ? P.red : card} stroke={P.ink} scale={s}>
              {it.icon && (
                <g transform={`translate(${b.x - b.w / 2 + 80} ${y + nh / 2})`}>
                  <Icon name={it.icon} size={84} color={red ? P.creamLight : ink} bg={red ? P.red : card} onRed={red} />
                </g>
              )}
              {lines.map((l, k) => (
                <text key={k} x={b.x - b.w / 2 + (it.icon ? 150 : 50)} y={y + nh / 2 + fs * 0.35 + (k - (lines.length - 1) / 2) * fs * 1.15} fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={red ? P.creamLight : ink} textDecoration={it.cross ? 'line-through' : undefined}>
                  {l}
                </text>
              ))}
            </Card>
          </g>
        );
      })}
    </g>
  );
}

function Icons({ b, t, ink, card, sub }: Ctx) {
  const shown = b.items.filter((it) => t >= it.t);
  const { cols, cell, rows } = iconsLayout(b);
  const top = b.y - (rows * cell) / 2 + (b.title ? 40 : 0);
  return (
    <g>
      {b.title && (
        <text x={b.x} y={top - 40} textAnchor="middle" fontSize={50} fontWeight={800} fontFamily={FONT_FAMILY} fill={ink}>
          {b.title}
          {b.suffix ? ` ${shown.length}${b.suffix}` : ''}
        </text>
      )}
      {b.items.map((it, i) => {
        if (t < it.t) return null;
        const s = spring(t - it.t);
        const cx = b.x - ((cols - 1) * cell) / 2 + (i % cols) * cell;
        const cy = top + Math.floor(i / cols) * cell + cell / 2;
        return (
          <g key={i} transform={`translate(${cx} ${cy}) scale(${s})`}>
            <circle cx={0} cy={0} r={cell * 0.42} fill={it.accent ? P.red : card} stroke={P.ink} strokeWidth={STROKE.thin} />
            <Icon name={it.icon ?? 'task'} size={cell * 0.7} color={it.accent ? P.creamLight : ink} bg={it.accent ? P.red : card} onRed={!!it.accent} />
            {it.label && (
              <text x={0} y={cell * 0.62} textAnchor="middle" fontSize={28} fontWeight={700} fontFamily={FONT_FAMILY} fill={sub}>
                {it.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function AiChat({ b, t, card, sub }: Ctx) {
  const x0 = b.x - b.w / 2;
  const y0 = b.y - b.h / 2;
  let y = y0 + 130;
  return (
    <g>
      <rect x={x0} y={y0} width={b.w} height={b.h} rx={34} fill={card} stroke={P.ink} strokeWidth={STROKE.main} />
      <rect x={x0} y={y0} width={b.w} height={90} rx={34} fill={P.ink} />
      <rect x={x0} y={y0 + 56} width={b.w} height={34} fill={P.ink} />
      <g transform={`translate(${x0 + 60} ${y0 + 46})`}>
        <Icon name="ai" size={56} color={P.creamLight} bg={P.ink} />
      </g>
      <text x={x0 + 110} y={y0 + 60} fontSize={38} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
        {b.title ?? 'ИИ-ассистент'}
      </text>
      {b.items.map((it, i) => {
        if (t < it.t) return null;
        const user = (it.label ?? '').toLowerCase() !== 'ии';
        const cps = user ? 32 : 45;
        const chars = [...(it.text ?? '')];
        const n = Math.min(chars.length, Math.floor((t - it.t) * cps));
        const maxC = Math.floor((b.w - 160) / (36 * charW));
        const full = wrapText(it.text ?? '', maxC);
        const lines = wrapText(chars.slice(0, n).join(''), maxC);
        const bh = 60 + full.length * 46;
        const at = y;
        y += bh + 30;
        const bx = user ? x0 + 120 : x0 + 40;
        const cursor = n < chars.length && Math.floor(t * 3) % 2 === 0;
        return (
          <g key={i}>
            <rect x={bx} y={at} width={b.w - 160} height={bh} rx={24} fill={user ? P.grey200 : P.creamLight} stroke={user ? P.grey400 : P.red} strokeWidth={STROKE.thin} />
            <text x={bx + 24} y={at + 34} fontSize={26} fontWeight={800} fontFamily={FONT_FAMILY} fill={user ? sub : P.red}>
              {user ? 'ЗАПРОС' : 'ОТВЕТ ИИ'}
            </text>
            {lines.map((l, k) => (
              <text key={k} x={bx + 24} y={at + 76 + k * 46} fontSize={36} fontWeight={600} fontFamily={FONT_FAMILY} fill={P.ink}>
                {l}
                {cursor && k === lines.length - 1 ? '▌' : ''}
              </text>
            ))}
          </g>
        );
      })}
    </g>
  );
}

function Table({ b, t, ink, card, sub }: Ctx) {
  const x0 = b.x - b.w / 2;
  const n = Math.max(1, b.items.length);
  const head = b.title ? 90 : 0;
  const rh = Math.min(120, (b.h - head) / n);
  const y0 = b.y - (n * rh + head) / 2;
  return (
    <g>
      <rect x={x0} y={y0} width={b.w} height={n * rh + head} rx={24} fill={card} stroke={P.ink} strokeWidth={STROKE.main} />
      {b.title && (
        <text x={x0 + 40} y={y0 + 60} fontSize={42} fontWeight={800} fontFamily={FONT_FAMILY} fill={ink}>
          {b.title}
        </text>
      )}
      {b.items.map((it, i) => {
        const y = y0 + head + i * rh;
        const k = ease((t - it.t) / 0.3);
        return (
          <g key={i} opacity={t < it.t ? 0 : k}>
            <line x1={x0} y1={y} x2={x0 + b.w} y2={y} stroke={sub} strokeWidth={2.5} />
            <text x={x0 + 40} y={y + rh / 2 + 13} fontSize={36} fontWeight={700} fontFamily={FONT_FAMILY} fill={sub}>
              {it.label}
            </text>
            <text x={x0 + b.w - 40} y={y + rh / 2 + 15} textAnchor="end" fontSize={44} fontWeight={800} fontFamily={FONT_FAMILY} fill={it.accent ? P.red : ink}>
              {it.text}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function Steps({ b, t, ink, card, sub }: Ctx) {
  const n = Math.max(1, b.items.length);
  const gap = 26;
  const sh = Math.min(190, (b.h - gap * (n - 1)) / n);
  const top = b.y - (n * sh + (n - 1) * gap) / 2;
  const hl = highlightAt(b, t);
  return (
    <g>
      {b.items.map((it, i) => {
        if (t < it.t) return null;
        const cur = hl === i;
        const past = hl > i;
        const s = spring(t - it.t);
        const y = top + i * (sh + gap);
        const lines = wrapText(it.text ?? '', Math.floor((b.w - 220) / (44 * charW)));
        const fs = fitFont(lines, b.w - 220, 46, 32);
        return (
          <Card key={i} x={b.x - b.w / 2} y={y} w={b.w} h={sh} fill={cur ? P.creamLight : card} stroke={cur ? P.red : P.ink} scale={s} opacity={past ? 0.55 : 1}>
            <circle cx={b.x - b.w / 2 + 90} cy={y + sh / 2} r={50} fill={cur ? P.red : past ? sub : P.ink} />
            {past ? (
              <g transform={`translate(${b.x - b.w / 2 + 90} ${y + sh / 2})`}>
                <Icon name="check" size={70} color={P.creamLight} onRed />
              </g>
            ) : (
              <text x={b.x - b.w / 2 + 90} y={y + sh / 2 + 22} textAnchor="middle" fontSize={62} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
                {i + 1}
              </text>
            )}
            {lines.map((l, k) => (
              <text key={k} x={b.x - b.w / 2 + 170} y={y + sh / 2 + fs * 0.35 + (k - (lines.length - 1) / 2) * fs * 1.15} fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={cur ? P.ink : ink}>
                {l}
              </text>
            ))}
          </Card>
        );
      })}
    </g>
  );
}

function Checklist({ b, t, ink, card }: Ctx) {
  const n = Math.max(1, b.items.length);
  const gap = 24;
  const ih = Math.min(170, (b.h - gap * (n - 1)) / n);
  const top = b.y - (n * ih + (n - 1) * gap) / 2;
  return (
    <g>
      {b.items.map((it, i) => {
        if (t < it.t) return null;
        const y = top + i * (ih + gap);
        const done = it.done !== undefined && t >= it.done;
        const lines = wrapText(it.text ?? '', Math.floor((b.w - 190) / (44 * charW)));
        const fs = fitFont(lines, b.w - 190, 46, 32);
        return (
          <Card key={i} x={b.x - b.w / 2} y={y} w={b.w} h={ih} fill={card} stroke={P.ink} scale={spring(t - it.t)}>
            <rect x={b.x - b.w / 2 + 40} y={y + ih / 2 - 34} width={68} height={68} rx={12} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.thin} />
            {done && (
              <g transform={`translate(${b.x - b.w / 2 + 74} ${y + ih / 2})`}>
                <Icon name={it.cross ? 'cross' : 'check'} size={80} />
              </g>
            )}
            {lines.map((l, k) => (
              <text key={k} x={b.x - b.w / 2 + 140} y={y + ih / 2 + fs * 0.35 + (k - (lines.length - 1) / 2) * fs * 1.15} fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={done && it.cross ? P.grey500 : ink} textDecoration={done && it.cross ? 'line-through' : undefined}>
                {l}
              </text>
            ))}
          </Card>
        );
      })}
    </g>
  );
}

function TipCard({ b, age, ink, card }: Ctx) {
  const { lines, fs, height } = tipCardLayout(b);
  const h = Math.max(b.h, height);
  const y0 = b.y - h / 2;
  return (
    <Card x={b.x - b.w / 2} y={y0} w={b.w} h={h} fill={card} stroke={P.ink} scale={spring(age)}>
      <rect x={b.x - b.w / 2} y={y0} width={16} height={h} rx={8} fill={P.red} />
      {b.title && (
        <text x={b.x - b.w / 2 + 50} y={y0 + 66} fontSize={36} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red} letterSpacing={2}>
          {b.title.toUpperCase()}
        </text>
      )}
      {lines.map((l, k) => (
        <AccentText key={k} text={l} accents={b.accents} x={b.x - b.w / 2 + 50} y={y0 + (b.title ? 130 : 80) + k * fs * 1.2} fs={fs} fill={ink} anchor="start" />
      ))}
    </Card>
  );
}

function Note({ b, ink }: Ctx) {
  return (
    <text x={b.x} y={b.y} textAnchor="middle" fontSize={30} fontWeight={700} fontFamily={FONT_FAMILY} fill={ink} opacity={0.75}>
      {b.text}
    </text>
  );
}

function Stamp({ b, age }: Ctx) {
  const s = 1.6 - 0.6 * ease(age / 0.18);
  const text = b.text ?? 'НЕТ';
  const fs = Math.min(220, b.w / ([...text].length * 0.68));
  const w = [...text].length * fs * 0.68 + 80;
  return (
    <g transform={`translate(${b.x} ${b.y}) rotate(-8) scale(${s})`} opacity={clamp(age / 0.08)}>
      <rect x={-w / 2} y={-fs * 0.72} width={w} height={fs * 1.2} rx={18} fill="none" stroke={P.red} strokeWidth={16} />
      <text x={0} y={fs * 0.28} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red} letterSpacing={6}>
        {text}
      </text>
    </g>
  );
}

/**
 * Финальный призыв (CF-03.3.3): иконка действия и крупные строки, каждая появляется в момент, когда Геннадий её
 * произносит (items[].t). Ключевое действие (accent) — красным, с мягкой пульсацией, чтобы взгляд остановился на нём.
 */
function Callout({ b, t, age, ink }: Ctx) {
  const n = Math.max(1, b.items.length);
  const icon = b.items.find((i) => i.icon)?.icon;
  const lineFs = b.items.map((it) => Math.min(it.accent ? 160 : 104, (b.w - 40) / (Math.max(1, [...(it.text ?? '')].length) * charW)));
  const gap = 22;
  const iconH = icon ? 170 : 0;
  const total = iconH + lineFs.reduce((a, f) => a + f * 1.1, 0) + gap * (n - 1);
  let y = b.y - total / 2;
  const els: React.ReactNode[] = [];
  if (icon) {
    const s = spring(age, 0.4);
    els.push(
      <g key="icon" transform={`translate(${b.x} ${y + 70}) scale(${s})`}>
        <circle cx={0} cy={0} r={74} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
        <Icon name={icon} size={92} color={P.creamLight} bg={P.red} onRed />
      </g>,
    );
    y += iconH;
  }
  b.items.forEach((it, i) => {
    const fs = lineFs[i]!;
    const at = y + fs * 0.9;
    y += fs * 1.1 + gap;
    if (t < it.t) return;
    const k = spring(t - it.t, 0.3);
    const pulse = it.accent ? 1 + Math.sin(Math.max(0, t - it.t - 0.4) * 5) * 0.025 * Math.min(1, Math.max(0, t - it.t - 0.4)) : 1;
    const w = [...(it.text ?? '')].length * fs * charW + 60;
    els.push(
      <g key={i} transform={`translate(${b.x} ${at - fs * 0.35}) scale(${k * pulse}) translate(${-b.x} ${-(at - fs * 0.35)})`}>
        {it.accent && <rect x={b.x - w / 2} y={at - fs * 0.92} width={w} height={fs * 1.2} rx={fs * 0.24} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />}
        <text x={b.x} y={at} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily={FONT_FAMILY} fill={it.accent ? P.creamLight : ink}>
          {it.text}
        </text>
      </g>,
    );
  });
  return <g>{els}</g>;
}

const RENDER: Record<BlockT['type'], (c: Ctx) => React.ReactNode> = {
  callout: Callout,
  headline: Headline,
  bigNumber: BigNumber,
  bars: Bars,
  line: LineChart,
  beforeAfter: BeforeAfter,
  timer: Timer,
  flow: Flow,
  icons: Icons,
  aiChat: AiChat,
  table: Table,
  steps: Steps,
  checklist: Checklist,
  card: TipCard,
  note: Note,
  stamp: Stamp,
};

export function blockActive(b: BlockT, t: number, sceneDuration: number): boolean {
  return t >= b.t && t <= (b.d !== undefined ? b.t + b.d : sceneDuration + 1);
}

/** Блоки сцены в момент t (поверх сцены, под субтитрами). */
export function BlockLayer({ scene, t, dark }: { scene: SceneT; t: number; dark: boolean }) {
  return (
    <>
      {scene.blocks.map((b) => {
        if (!blockActive(b, t, scene.duration)) return null;
        const age = t - b.t;
        const end = b.d !== undefined ? b.t + b.d - t : Infinity;
        const out = end < 0.2 ? ease(end / 0.2) : 1;
        const d = b.theme ? b.theme === 'dark' : dark;
        const ctx: Ctx = { b, t, age, dark: d, ink: d ? P.creamLight : P.ink, card: d ? P.suitLight : P.creamLight, sub: d ? P.grey400 : P.grey700 };
        let tr = '';
        let op = out;
        const k = ease(age / 0.3);
        if (b.anim === 'slide') tr = `translate(${(1 - k) * 160} 0)`;
        else if (b.anim === 'fade') op *= k;
        else if (b.anim === 'pop' && !['headline', 'stamp', 'beforeAfter', 'flow', 'steps', 'checklist', 'icons', 'callout'].includes(b.type)) {
          const s = spring(age);
          tr = `translate(${b.x} ${b.y}) scale(${s}) translate(${-b.x} ${-b.y})`;
        }
        return (
          <g key={b.id} opacity={op} transform={tr}>
            {RENDER[b.type](ctx)}
          </g>
        );
      })}
    </>
  );
}
