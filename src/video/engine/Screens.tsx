import { PALETTE as P, FONT_FAMILY, STROKE } from '../style/tokens.js';
import { wrapText } from '../props/Props.js';
import type { SceneT } from './schema.js';

/**
 * Вставки экранов от первого лица (GENNADY VISUAL 2.0): смартфон в лапах героя и ноутбук.
 * Экран занимает центр кадра, фон затемняется; уведомления появляются по одному «пружинкой», срочные — красные,
 * телефон вздрагивает при вибрации. Субтитры остаются ниже экрана, в безопасной зоне Shorts/Reels.
 */

type Screen = NonNullable<SceneT['screens']>[number];
type Item = Screen['items'][number];

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const pop = (age: number) => (age < 0 ? 0 : age > 0.35 ? 1 : 1 + Math.sin((age / 0.35) * Math.PI) * 0.12 * (1 - age / 0.35) - (1 - ease(age / 0.18)) * 0.4);

/** Вибрация: телефон вздрагивает 0,45 с после срочного уведомления, будильника или явной отметки vibrate. */
function shake(screen: Screen, t: number): number {
  const marks = [...screen.items.filter((i) => i.kind === 'urgent' || i.kind === 'alarm').map((i) => i.t), ...(screen.vibrate ?? [])];
  for (const m of marks) if (t >= m && t < m + 0.45) return Math.sin((t - m) * 90) * 9 * (1 - (t - m) / 0.45);
  return 0;
}

function Paw({ x, y, flip }: { x: number; y: number; flip: boolean }) {
  // лапа Геннадия держит устройство: рукав костюма уходит за нижний край кадра, серая лапа с подушечками на корпусе
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -1 : 1} 1)`}>
      <path d="M -150 900 L -70 60 Q -60 10 -10 0 L 60 0 Q 100 10 96 60 L 60 900 Z" fill={P.suit} stroke={P.ink} strokeWidth={STROKE.main} strokeLinejoin="round" />
      <rect x={-76} y={40} width={176} height={36} rx={14} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.thin} />
      <path d="M -60 40 Q -70 -60 0 -78 Q 70 -90 92 -20 Q 100 20 90 40 Z" fill={P.grey500} stroke={P.ink} strokeWidth={STROKE.main} strokeLinejoin="round" />
      <path d="M 14 -76 Q 36 -110 64 -84" fill={P.grey500} stroke={P.ink} strokeWidth={STROKE.thin} strokeLinecap="round" />
      <path d="M -12 -60 L -4 -20 M 28 -66 L 30 -24 M 62 -54 L 56 -16" stroke={P.grey700} strokeWidth={STROKE.thin} strokeLinecap="round" />
    </g>
  );
}

function PhoneItem({ item, y, age, w }: { item: Item; y: number; age: number; w: number }) {
  const s = pop(age);
  if (s <= 0) return null;
  if (item.kind === 'alarm') {
    return (
      <g transform={`translate(0 ${y}) scale(${s})`}>
        <rect x={-w / 2} y={-10} width={w} height={250} rx={28} fill={P.red} stroke={P.ink} strokeWidth={STROKE.main} />
        <text x={0} y={110} textAnchor="middle" fontSize={96} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
          {item.from ?? '07:00'}
        </text>
        {wrapText(item.text, 20)
          .slice(0, 2)
          .map((l, i, arr) => (
            <text key={i} x={0} y={(arr.length > 1 ? 160 : 176) + i * 40} textAnchor="middle" fontSize={34} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.creamLight}>
              {l}
            </text>
          ))}
      </g>
    );
  }
  if (item.kind === 'dnd') {
    const on = ease(age / 0.4);
    return (
      <g transform={`translate(0 ${y}) scale(${s})`}>
        <rect x={-w / 2} y={0} width={w} height={120} rx={24} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
        <path d={`M${-w / 2 + 56} 46 a26 26 0 1 0 30 34 a20 20 0 1 1 -30 -34 Z`} fill={P.ink} />
        <text x={-w / 2 + 104} y={74} fontSize={30} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
          {item.text}
        </text>
        <rect x={w / 2 - 150} y={34} width={110} height={56} rx={28} fill={on > 0.5 ? P.red : P.grey300} stroke={P.ink} strokeWidth={STROKE.thin} />
        <circle cx={w / 2 - 122 + on * 54} cy={62} r={22} fill={P.creamLight} stroke={P.ink} strokeWidth={STROKE.thin} />
      </g>
    );
  }
  const urgent = item.kind === 'urgent';
  const lines = wrapText(item.text, 24).slice(0, 3);
  const h = 70 + lines.length * 46;
  return (
    <g transform={`translate(0 ${y}) scale(${s})`}>
      <rect x={-w / 2} y={0} width={w} height={h} rx={24} fill={urgent ? P.red : P.creamLight} stroke={P.ink} strokeWidth={STROKE.main} />
      {item.from && (
        <text x={-w / 2 + 30} y={46} fontSize={30} fontWeight={800} fontFamily={FONT_FAMILY} fill={urgent ? P.creamLight : P.red}>
          {item.from}
        </text>
      )}
      {lines.map((l, i) => (
        <text key={i} x={-w / 2 + 30} y={92 + i * 46} fontSize={38} fontWeight={800} fontFamily={FONT_FAMILY} fill={urgent ? P.creamLight : P.ink}>
          {l}
        </text>
      ))}
    </g>
  );
}

function PhoneScreen({ screen, t }: { screen: Screen; t: number }) {
  const W = 600;
  const H = 1060;
  const cx = 540 + shake(screen, t);
  const top = 250;
  const visible = screen.items.filter((i) => t >= i.t);
  // последние уведомления видны; старые уходят вверх
  let y = 290;
  const heights = visible.map((i) => (i.kind === 'alarm' ? 270 : i.kind === 'dnd' ? 140 : 90 + Math.min(3, wrapText(i.text, 24).length) * 46));
  const total = heights.reduce((a, b) => a + b, 0);
  if (total > H - 360) y -= total - (H - 360);
  const night = screen.theme !== 'day';
  return (
    <g>
      <g transform={`translate(${cx} ${top})`}>
        <rect x={-W / 2} y={0} width={W} height={H} rx={64} fill={P.ink} stroke={P.ink} strokeWidth={STROKE.main} />
        <rect x={-W / 2 + 22} y={22} width={W - 44} height={H - 44} rx={48} fill={night ? P.suitLight : P.cream} />
        <rect x={-60} y={38} width={120} height={22} rx={11} fill={P.ink} />
        {screen.header && (
          <text x={0} y={200} textAnchor="middle" fontSize={120} fontWeight={800} fontFamily={FONT_FAMILY} fill={night ? P.creamLight : P.ink}>
            {screen.header}
          </text>
        )}
        <clipPath id={`clip-${screen.t}`}>
          <rect x={-W / 2 + 22} y={240} width={W - 44} height={H - 270} rx={30} />
        </clipPath>
        <g clipPath={`url(#clip-${screen.t})`}>
          {visible.map((item, i) => {
            const at = y;
            y += heights[i]!;
            return <PhoneItem key={i} item={item} y={at} age={t - item.t} w={W - 90} />;
          })}
        </g>
      </g>
      <Paw x={cx - W / 2 + 30} y={top + H - 150} flip={false} />
      <Paw x={cx + W / 2 - 30} y={top + H - 150} flip={true} />
    </g>
  );
}

function LaptopScreen({ screen, t }: { screen: Screen; t: number }) {
  const W = 960;
  const H = 640;
  const x0 = 540 - W / 2;
  const y0 = 330;
  let y = y0 + 150;
  return (
    <g>
      <rect x={x0} y={y0} width={W} height={H} rx={28} fill={P.ink} />
      <rect x={x0 + 22} y={y0 + 22} width={W - 44} height={H - 44} rx={14} fill={P.creamLight} />
      <rect x={x0 + 22} y={y0 + 22} width={W - 44} height={70} rx={14} fill={P.grey200} />
      {[0, 1, 2].map((i) => (
        <circle key={i} cx={x0 + 62 + i * 34} cy={y0 + 57} r={11} fill={i === 0 ? P.red : P.grey400} />
      ))}
      {screen.header && (
        <text x={x0 + 180} y={y0 + 70} fontSize={34} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
          {screen.header}
        </text>
      )}
      {screen.items.map((item, i) => {
        if (t < item.t) return null;
        // набор текста: символы появляются по ~28 в секунду
        const chars = [...item.text];
        const n = Math.min(chars.length, Math.floor((t - item.t) * 28));
        const shown = chars.slice(0, n).join('');
        const lines = wrapText(shown, 34).slice(0, 2);
        const at = y;
        y += 40 + Math.max(1, wrapText(item.text, 34).length) * 50;
        const cursor = n < chars.length && Math.floor(t * 3) % 2 === 0;
        return (
          <g key={i}>
            {item.from && (
              <text x={x0 + 60} y={at} fontSize={28} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red}>
                {item.from}
              </text>
            )}
            {lines.map((l, k) => (
              <text key={k} x={x0 + 60} y={at + 46 + k * 50} fontSize={40} fontWeight={item.kind === 'urgent' ? 800 : 600} fontFamily={FONT_FAMILY} fill={item.kind === 'urgent' ? P.red : P.ink}>
                {l}
                {cursor && k === lines.length - 1 ? '▌' : ''}
              </text>
            ))}
          </g>
        );
      })}
      <path d={`M${x0 - 60} ${y0 + H} L${x0 + W + 60} ${y0 + H} L${x0 + W + 20} ${y0 + H + 60} L${x0 - 20} ${y0 + H + 60} Z`} fill={P.grey700} stroke={P.ink} strokeWidth={STROKE.main} strokeLinejoin="round" />
      <Paw x={x0 + 200} y={y0 + H + 150} flip={false} />
      <Paw x={x0 + W - 200} y={y0 + H + 150} flip={true} />
    </g>
  );
}

/** Активные вставки экранов сцены (поверх сцены, под субтитрами). */
export function ScreenInserts({ scene, t }: { scene: SceneT; t: number }) {
  const active = (scene.screens ?? []).filter((s) => t >= s.t && t <= s.t + s.d);
  return (
    <>
      {active.map((s, i) => {
        const age = t - s.t;
        const out = s.t + s.d - t;
        const k = Math.min(ease(age / 0.18), ease(out / 0.18));
        const slide = (1 - ease(age / 0.25)) * 420;
        return (
          <g key={i} opacity={k}>
            <rect x={0} y={0} width={1080} height={1920} fill={P.ink} opacity={0.55} />
            <g transform={`translate(0 ${slide})`}>{s.kind === 'phone' ? <PhoneScreen screen={s} t={t} /> : <LaptopScreen screen={s} t={t} />}</g>
          </g>
        );
      })}
    </>
  );
}

/** Есть ли вставка экрана в момент t (субтитры поднимаются/опускаются, чтобы не перекрыть экран). */
export function screenAt(scene: SceneT, t: number): Screen | undefined {
  return (scene.screens ?? []).find((s) => t >= s.t && t <= s.t + s.d);
}
