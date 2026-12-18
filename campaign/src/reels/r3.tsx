import React from 'react';
import { AbsoluteFill } from 'remotion';
import { appear, BowTie, Boutonniere, Bokeh, Cam, ease, Frame, Gena, Grade, hash, kf, ln, lt, noise, P, ph, Speedlines, type Costume, type Timeline, type XPose } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { CommentBubble, Label, LinGrad, RadGrad, Rays, TimelineUI, wordAt } from '../scenes.js';

// ------------------------------------------------------------------ студия

function Studio({ t, hue = 0 }: { t: number; hue?: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="st3" stops={[[0, '#1a1033'], [1, '#07060f']]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={3200} fill="url(#st3)" />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={-100 + i * 360} y={200} width={18} height={1300} fill={i % 2 ? '#ff3fa4' : '#3ff2ff'} opacity={0.6 + 0.2 * Math.sin(t * 2 + i + hue)} />
      ))}
      <Bokeh t={t} n={16} seed={31} color="#ff3fa4" area={[-200, 100, 1500, 900]} o={0.18} />
      <Bokeh t={t} n={12} seed={32} color="#3ff2ff" area={[-200, 100, 1500, 900]} o={0.15} />
      <rect x={-600} y={1600} width={2400} height={1000} fill="#0d0a18" />
      <ellipse cx={540} cy={1640} rx={560} ry={90} fill="#ff3fa4" opacity={0.12} />
    </g>
  );
}

/** Манипулятор робота-монтажёра. a — подъём, g — раскрытие захвата, blush — смущение. */
function RobotArm({ x, y, a = 0, g = 0.5, blush = 0, s = 1, flip = false }: { x: number; y: number; a?: number; g?: number; blush?: number; s?: number; flip?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <rect x={-90} y={-40} width={180} height={80} rx={20} fill="#d8dde6" {...ln} />
      <g transform={`rotate(${-40 - a * 30})`}>
        <rect x={-30} y={-420} width={60} height={420} rx={30} fill="#f2f4f8" {...ln} />
        <circle cx={0} cy={0} r={44} fill="#C8232C" {...ln} />
        <g transform={`translate(0 -420) rotate(${70 + a * 40})`}>
          <circle r={36} fill="#C8232C" {...ln} />
          <rect x={-26} y={-330} width={52} height={330} rx={26} fill="#f2f4f8" {...ln} />
          <g transform="translate(0 -330)">
            <rect x={-50} y={-40} width={100} height={60} rx={14} fill="#d8dde6" {...ln} />
            <path d={`M -36 -40 L ${-50 - g * 30} -110 L ${-20 - g * 20} -116 L -12 -40 Z`} fill="#9aa3b2" {...lt} />
            <path d={`M 36 -40 L ${50 + g * 30} -110 L ${20 + g * 20} -116 L 12 -40 Z`} fill="#9aa3b2" {...lt} />
            {blush > 0 && <ellipse cx={0} cy={-10} rx={60} ry={30} fill="#ff6fa8" opacity={blush * 0.7} />}
          </g>
        </g>
      </g>
    </g>
  );
}

/** Кисть-захват робота, входящая в кадр справа (предплечье уходит за край). */
function RobotHand({ x, y, rot = 0, g = 0.3, blush = 0 }: { x: number; y: number; rot?: number; g?: number; blush?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot})`}>
      <rect x={60} y={-34} width={900} height={68} rx={34} fill="#f2f4f8" {...ln} />
      <circle cx={430} cy={0} r={46} fill="#C8232C" {...ln} />
      <rect x={0} y={-52} width={80} height={104} rx={16} fill="#d8dde6" {...ln} />
      <path d={`M 0 -40 L -70 ${-46 - g * 30} L -76 ${-20 - g * 20} L 0 -14 Z`} fill="#9aa3b2" {...lt} />
      <path d={`M 0 40 L -70 ${46 + g * 30} L -76 ${20 + g * 20} L 0 14 Z`} fill="#9aa3b2" {...lt} />
      {blush > 0 && <ellipse cx={40} cy={0} rx={70} ry={40} fill="#ff6fa8" opacity={blush * 0.7} />}
    </g>
  );
}

function Hearts({ t0, t, x, y, n = 5 }: { t0: number; t: number; x: number; y: number; n?: number }) {
  const a = t - t0;
  if (a < 0 || a > 1.6) return null;
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const k = a - i * 0.12;
        if (k < 0) return null;
        const hx = x + (hash(`hx${i}`) - 0.5) * 260 + Math.sin(k * 5 + i) * 20;
        const hy = y - k * 380;
        const sc = Math.min(1, k * 4) * (1 - Math.max(0, k - 1.1) * 2);
        return <path key={i} transform={`translate(${hx} ${hy}) scale(${sc * (1 + hash(`hs${i}`))})`} d="M 0 12 C -30 -10 -24 -36 0 -22 C 24 -36 30 -10 0 12 Z" fill="#ff4f8b" stroke="#111" strokeWidth={4} />;
      })}
    </g>
  );
}

const s1: Shot['render'] = (t, _d, now) => {
  // хук: поцелуй «руки» робота
  const kiss = kf(t, [[0.25, 0], [0.6, 1], [1.1, 1], [1.35, 0.3]]);
  return (
    <>
      <Frame bg="#07060f">
        <Cam t={t} z={kf(t, [[0, 1.9], [1.5, 2.15]])} x={kf(t, [[0, 640], [1.5, 660]])} y={950} r={-3}>
          <Studio t={now} />
          <RobotHand x={kf(t, [[0, 980], [0.5, 790]])} y={kf(t, [[0, 1010], [0.5, 990]])} rot={-8} g={kf(t, [[0.9, 0.2], [1.1, 0.9]])} blush={kf(t, [[0.7, 0], [1.0, 1]])} />
          <Gena t={t} x={kf(t, [[0, 480], [0.6, 540]])} y={1760} s={1.05} costume="suit" pose={[[0, 'stand'], [0.15, 'kiss']]} emo={[[0, 'pleased'], [0.5, 'asleep'], [1.1, 'pleased']]}
            face={{ smile: -0.2 * kiss, mouthOpen: 0 }} mouth={0} headTurn={0.6 * kiss} lookX={0.8} blink={kiss > 0.6 ? 1 : undefined} />
          <Hearts t0={0.65} t={t} x={820} y={900} />
        </Cam>
      </Frame>
      <Grade vignette={0.7} glow={{ x: 820, y: 900, r: 500, c: '#ff3fa4', o: 0.35 }} />
    </>
  );
};

const s2 = (tl: Timeline): Shot['render'] => (t, _d, now) => (
  <>
    <Frame bg="#07060f">
      <Cam t={t} z={kf(t, [[0, 1.25], [3, 1.38]])} x={540} y={1020}>
        <Studio t={now} />
        <g transform="translate(760 820)">
          <rect x={-260} y={-160} width={520} height={320} rx={16} fill="#11131c" stroke="#3ff2ff" strokeWidth={6} />
          <g transform="scale(0.55) translate(-440 -260)">
            <TimelineUI x={0} y={0} w={880} h={520} t={t} cursorX={(t * 0.3) % 1} night={0} />
          </g>
        </g>
        <RobotArm x={1080} y={1560} a={Math.sin(t * 4) * 0.4} g={0.5 + Math.sin(t * 8) * 0.3} s={0.9} />
        <Gena t={t} x={420} y={1760} s={1.05} costume="suit" pose={[[0, 'stand'], [0.4, 'point'], [2.2, 'explain']]} emo={[[0, 'pleased'], [1.2, 'confident']]} talk now={now} headTurn={0.1} />
      </Cam>
    </Frame>
    <Grade vignette={0.65} glow={{ x: 760, y: 820, r: 500, c: '#3ff2ff', o: 0.25 }} />
  </>
);

const s3 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // флешбэк Ч/Б: ночь, 10 роликов вручную, засыпает лицом в стол
  const k = t / d;
  const n = Math.min(10, 1 + Math.floor(k * 10));
  const drop = kf(t, [[d - 0.7, 0], [d - 0.4, 1]], ease.in);
  return (
    <AbsoluteFill style={{ filter: 'grayscale(1) contrast(1.15)' }}>
      <Frame bg="#0b0b0b">
        <Cam t={t} z={kf(t, [[0, 1.2], [d, 1.45]])} x={540} y={1050}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#1a1a1a" />
          <rect x={120} y={150} width={420} height={300} fill="#2a2a2a" stroke="#444" strokeWidth={14} />
          <circle cx={430} cy={240} r={40} fill="#ddd" />
          <g transform="translate(840 320)">
            <circle r={110} fill="#eee" stroke="#111" strokeWidth={8} />
            <path d={`M 0 0 L 0 -80`} stroke="#111" strokeWidth={10} transform={`rotate(${t * 720})`} strokeLinecap="round" />
            <path d={`M 0 0 L 55 0`} stroke="#111" strokeWidth={12} transform={`rotate(${t * 60})`} strokeLinecap="round" />
          </g>
          <Gena t={t} x={400} y={1680} s={1.1} costume="suit" pose="computer" emo={[[0, 'tired'], [d * 0.6, 'despair']]} face={{ bags: 1 }} lookY={0.7}
            rot={drop * 0} poseFix={{ lean: drop * 14, headTilt: drop * 6 }} blink={drop > 0.6 ? 1 : undefined} />
          <rect x={-300} y={1330} width={1700} height={900} fill="#333" stroke="#111" strokeWidth={8} />
          {Array.from({ length: n }, (_, i) => (
            <g key={i} transform={`translate(${i < 5 ? 60 + i * 12 : 860 + (i - 5) * 12} ${1300 - (i % 5) * 70})`}>
              <rect x={-70} y={-60} width={140} height={60} rx={8} fill="#888" stroke="#111" strokeWidth={5} />
              <circle cx={44} cy={-30} r={8} fill="#ccc" />
            </g>
          ))}
          <TimelineUI x={640} y={1060} w={400} h={250} t={t} cursorX={k} />
        </Cam>
      </Frame>
      <Grade vignette={0.85} />
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', top: 250, width: '100%', textAlign: 'center', fontFamily: 'Montserrat', fontWeight: 800, fontSize: 96, color: '#fff', textShadow: '0 4px 16px #000' }}>
          {n}/10
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const TAKES: { c: Costume; p: XPose; e: 'confident' | 'pleased' | 'sarcastic' | 'surprised' | 'outraged'; bg: string }[] = [
  { c: 'suit', p: 'explain', e: 'confident', bg: '#ff3fa4' },
  { c: 'turtleneck', p: 'point', e: 'sarcastic', bg: '#3ff2ff' },
  { c: 'robe', p: 'shrug', e: 'pleased', bg: '#ffd23f' },
  { c: 'tux', p: 'welcome', e: 'surprised', bg: '#7b5bff' },
  { c: 'vest', p: 'thumb', e: 'confident', bg: '#2fb36b' },
  { c: 'shirt', p: 'crossArms', e: 'sarcastic', bg: '#ff7a1a' },
  { c: 'suit', p: 'armsUp', e: 'outraged', bg: '#C8232C' },
  { c: 'turtleneck', p: 'present', e: 'pleased', bg: '#3ff2ff' },
  { c: 'robe', p: 'fist', e: 'confident', bg: '#ffd23f' },
  { c: 'tux', p: 'thumb', e: 'pleased', bg: '#ff3fa4' },
];

const s4: Shot['render'] = (t, d) => {
  // десять дублей: хлопушка и смены образов в ритм
  const per = d / 10;
  const i = Math.min(9, Math.floor(t / per));
  const lt0 = t - i * per;
  const tk = TAKES[i]!;
  const clap = kf(lt0, [[0, 1], [0.08, 0]]);
  return (
    <>
      <Frame bg={tk.bg}>
        <defs>
          <RadGrad id={`tk${i}`} stops={[[0, '#ffffff', 0.5], [1, tk.bg, 0]]} />
        </defs>
        <rect x={0} y={0} width={1080} height={1920} fill={tk.bg} />
        <circle cx={540} cy={900} r={800} fill={`url(#tk${i})`} />
        <Speedlines t={t} o={0.25} />
        <Cam t={t} z={1.15 + (i % 3) * 0.12} x={540 + ((i % 2) * 2 - 1) * 30} y={1050} r={((i % 3) - 1) * 3}>
          <Gena t={lt0 + 1} x={540} y={1800} s={1.1} costume={tk.c} pose={tk.p} emo={tk.e} squash={clap * 0.12} extra={tk.c === 'tux' ? { body: <BowTie /> } : undefined} />
        </Cam>
        <g transform={`translate(830 460) rotate(-8) scale(0.85)`}>
          <rect x={-150} y={-20} width={300} height={190} rx={10} fill="#111" stroke="#fff" strokeWidth={5} />
          <g transform={`rotate(${-clap * 28} -150 -20)`}>
            <rect x={-150} y={-70} width={300} height={50} fill="#111" stroke="#fff" strokeWidth={5} />
            {[0, 1, 2, 3, 4].map((k) => (
              <path key={k} d={`M ${-130 + k * 60} -70 L ${-100 + k * 60} -20`} stroke="#fff" strokeWidth={14} />
            ))}
          </g>
          <Label x={0} y={70} text="ДУБЛЬ" size={40} c="#fff" />
          <Label x={0} y={150} text={`${i + 1}`} size={80} c="#FFD23F" />
        </g>
      </Frame>
      <Grade vignette={0.4} />
      {clap > 0.6 && <AbsoluteFill style={{ background: '#fff', opacity: (clap - 0.6) * 1.5 }} />}
    </>
  );
};

const s5: Shot['render'] = (t, _d, now) => (
  // остальные согласовывают монтаж
  <>
    <Frame bg="#cfd6df">
      <Cam t={t} z={kf(t, [[0, 1.05], [2.3, 1.15]])} x={kf(t, [[0, 460], [2.3, 620]])} y={1080}>
        <rect x={-300} y={-300} width={1700} height={2600} fill="#dfe5ec" />
        <rect x={120} y={260} width={840} height={520} fill="#fff" stroke="#9aa3b2" strokeWidth={10} />
        {['v3_правки', 'v5_финал?', 'v7_ОК?!', 'v7_final_2', 'согласовать'].map((s, i) => (
          <g key={i} transform={`translate(${200 + (i % 3) * 260} ${330 + Math.floor(i / 3) * 200}) rotate(${(hash(`st${i}`) - 0.5) * 14})`}>
            <rect width={220} height={150} fill={['#ffe36e', '#ffb3c7', '#b8f0c8', '#ffe36e', '#bde3ff'][i]} />
            <Label x={110} y={88} text={s} size={30} c="#333" weight={700} />
          </g>
        ))}
        <g transform="translate(860 210)">
          <circle r={60} fill="#fff" stroke="#111" strokeWidth={6} />
          <path d="M 0 0 L 0 -40" stroke="#111" strokeWidth={6} transform={`rotate(${now * 200})`} />
        </g>
        <Gena t={t} who="boss" x={200} y={1700} s={0.9} pose={[[0, 'explain'], [1.2, 'point']]} emo={[[0, 'outraged'], [1, 'annoyed']]} mouth={0.4 + Math.abs(Math.sin(t * 9)) * 0.5} uid="b1" />
        <Gena t={t} who="sales" x={540} y={1700} s={0.9} pose="crossArms" emo="suspicious" uid="b2" headTurn={-0.5} />
        <Gena t={t} who="employee" x={880} y={1700} s={0.85} pose="sit" emo="asleep" blink={1} uid="b3" />
        <text x={950} y={880 - ((t * 80) % 120)} fontFamily="Montserrat" fontWeight={800} fontSize={60} fill="#5b6b80" opacity={0.8}>
          z
        </text>
        <rect x={-300} y={1360} width={1700} height={900} fill="#8c6a4a" stroke="#111" strokeWidth={8} />
      </Cam>
    </Frame>
    <Grade vignette={0.5} warm={-0.5} />
  </>
);

function MiniReel({ x, y, w, h, t, seed }: { x: number; y: number; w: number; h: number; t: number; seed: number }) {
  const c1 = ['#ff3fa4', '#3ff2ff', '#ffd23f', '#7b5bff', '#2fb36b', '#ff7a1a'][seed % 6]!;
  const c2 = ['#7b5bff', '#ff7a1a', '#2fb36b', '#ff3fa4', '#3ff2ff', '#ffd23f'][seed % 6]!;
  const ph0 = (t * (0.6 + hash(`mr${seed}`) * 0.6) + hash(`mp${seed}`)) % 1;
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx={10} fill={c1} stroke="#111" strokeWidth={5} />
      <circle cx={w * (0.2 + ph0 * 0.6)} cy={h * 0.45} r={w * 0.22} fill={c2} />
      <rect x={w * 0.12} y={h * 0.78} width={w * 0.76} height={h * 0.07} rx={4} fill="#fff" opacity={0.85} />
      <rect x={0} y={h - 8} width={w * ph0} height={8} fill="#fff" />
    </g>
  );
}

const s6: Shot['render'] = (t, _d, now) => (
  // пульт: стена готовых роликов, Геннадий тестирует гипотезы
  <>
    <Frame bg="#06070d">
      <Cam t={t} z={kf(t, [[0, 1.35], [2, 1.15]])} x={540} y={kf(t, [[0, 1150], [2, 1050]])}>
        <rect x={-300} y={-300} width={1700} height={2600} fill="#07080f" />
        {Array.from({ length: 12 }, (_, i) => (
          <MiniReel key={i} x={70 + (i % 4) * 240} y={240 + Math.floor(i / 4) * 380} w={200} h={340} t={now} seed={i + (t > 1.1 && i === 5 ? 7 : 0)} />
        ))}
        <ellipse cx={540} cy={800} rx={700} ry={500} fill="#3ff2ff" opacity={0.08} />
        <Gena t={t} x={540} y={1800} s={1.12} costume="turtleneck" pose={[[0, 'sit'], [0.4, 'point'], [1.3, 'present']]} emo={[[0, 'confident'], [1.0, 'pleased']]} talk now={now} rim="#3ff2ff" />
        <rect x={-300} y={1470} width={1700} height={800} fill="#151826" stroke="#2a3050" strokeWidth={6} />
        {Array.from({ length: 10 }, (_, i) => (
          <circle key={i} cx={120 + i * 90} cy={1530} r={14} fill={['#ff3fa4', '#3ff2ff', '#ffd23f'][i % 3]} opacity={0.5 + 0.5 * Math.sin(now * 4 + i)} />
        ))}
      </Cam>
    </Frame>
    <Grade vignette={0.65} glow={{ x: 540, y: 700, r: 700, c: '#3ff2ff', o: 0.2 }} />
  </>
);

const s7: Shot['render'] = (t) => (
  // конвейер готовых роликов (вид сверху)
  <>
    <Frame bg="#1b1e2a">
      <Cam t={t} z={1} x={540} y={960} r={-12}>
        <rect x={-400} y={-400} width={1900} height={2800} fill="#23273a" />
        <rect x={140} y={-400} width={800} height={2800} fill="#3a3f55" />
        {Array.from({ length: 40 }, (_, i) => (
          <rect key={i} x={140} y={-400 + ((i * 70 + t * 900) % 2800)} width={800} height={8} fill="#2a2e42" />
        ))}
        {Array.from({ length: 8 }, (_, i) => (
          <g key={i} transform={`translate(${300 + (i % 2) * 300} ${-400 + ((i * 360 + t * 900) % 2880)})`}>
            <rect x={-90} y={-160} width={180} height={320} rx={24} fill="#111" />
            <MiniReel x={-78} y={-148} w={156} h={296} t={t} seed={i} />
            <circle cx={60} cy={-120} r={26} fill="#2fb36b" stroke="#fff" strokeWidth={4} />
            <path d="M 48 -120 l 8 8 l 16 -18" stroke="#fff" strokeWidth={6} fill="none" />
          </g>
        ))}
      </Cam>
    </Frame>
    <Grade vignette={0.6} />
  </>
);

const s8: Shot['render'] = (t) => {
  // кошелёк застёгивается
  const z = kf(t, [[0.15, 0], [0.55, 1]], ease.in);
  return (
    <>
      <Frame bg="#2a1810">
        <Cam t={t} z={kf(t, [[0, 1.3], [1, 1.45]])} x={540} y={960} shake={kf(t, [[0.55, 1], [0.75, 0]])}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#3b2418" />
          <g transform="translate(540 1000)">
            <rect x={-380} y={-260} width={760} height={520} rx={60} fill="#7a3b1e" stroke="#111" strokeWidth={10} />
            <path d="M -380 -40 L 380 -40" stroke="#4a2410" strokeWidth={6} strokeDasharray="20 14" />
            <path d={`M -360 -120 L ${-360 + z * 720} -120`} stroke="#c9a24a" strokeWidth={26} />
            <path d={`M ${-360 + z * 720} -120 L 360 -120`} stroke="#111" strokeWidth={30} />
            <g transform={`translate(${-360 + z * 720} -120)`}>
              <rect x={-26} y={-34} width={52} height={68} rx={10} fill="#e2c26a" stroke="#111" strokeWidth={6} />
              <rect x={-14} y={30} width={28} height={70} rx={12} fill="#e2c26a" stroke="#111" strokeWidth={6} />
            </g>
            <g opacity={1 - z}>
              {[0, 1, 2].map((i) => (
                <rect key={i} x={-260 + i * 160} y={-220 - i * 10} width={220} height={120} rx={10} fill="#2fb36b" stroke="#111" strokeWidth={5} transform={`translate(0 ${z * 140})`} />
              ))}
            </g>
          </g>
          <g transform="translate(540 1000)">
            <circle r={0} />
          </g>
        </Cam>
      </Frame>
      <Grade vignette={0.6} warm={0.6} />
    </>
  );
};

const s9: Shot['render'] = (t) => {
  // секундомер: щелчок, стрелка срывается
  const press = kf(t, [[0.1, 0], [0.2, 1], [0.32, 0]]);
  const spin = kf(t, [[0.2, 0], [1.1, 1]], ease.out);
  return (
    <>
      <Frame bg="#0c1424">
        <defs>
          <RadGrad id="sw" stops={[[0, '#2d4a7a'], [1, '#0c1424']]} />
        </defs>
        <rect x={0} y={0} width={1080} height={1920} fill="url(#sw)" />
        <Speedlines t={t} o={spin * 0.5} c="#9fd8ff" cx={540} cy={1000} />
        <Cam t={t} z={kf(t, [[0, 1.25], [1.2, 1.5]])} x={540} y={1000} shake={press}>
          <g transform="translate(540 1000)">
            <rect x={-40} y={-470 + press * 30} width={80} height={90} rx={14} fill="#bfc6cf" stroke="#111" strokeWidth={8} />
            <circle r={380} fill="#e9eef5" stroke="#111" strokeWidth={14} />
            <circle r={330} fill="#fff" stroke="#9aa3b2" strokeWidth={6} />
            {Array.from({ length: 60 }, (_, i) => (
              <line key={i} x1={0} y1={-320} x2={0} y2={i % 5 ? -300 : -280} stroke="#111" strokeWidth={i % 5 ? 4 : 8} transform={`rotate(${i * 6})`} />
            ))}
            <line x1={0} y1={40} x2={0} y2={-300} stroke="#C8232C" strokeWidth={12} strokeLinecap="round" transform={`rotate(${spin * 1440})`} />
            <circle r={26} fill="#C8232C" stroke="#111" strokeWidth={6} />
          </g>
        </Cam>
      </Frame>
      <Grade vignette={0.6} />
    </>
  );
};

function Veil() {
  return (
    <g>
      <path d="M -150 -960 C -260 -900 -280 -700 -230 -560 L 230 -560 C 280 -700 260 -900 150 -960 Z" fill="#fff" opacity={0.55} stroke="#ccc" strokeWidth={4} />
      {[-90, -45, 0, 45, 90].map((x) => (
        <circle key={x} cx={x} cy={-960} r={16} fill="#fff" stroke="#111" strokeWidth={4} />
      ))}
    </g>
  );
}

function Hall({ t }: { t: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="hall" stops={[[0, '#f7e9e4'], [1, '#e8cfc6']]} />
      </defs>
      <rect x={-300} y={-300} width={1700} height={2600} fill="url(#hall)" />
      <Rays x={540} y={-100} angle={0} c="#fff" o={0.3} n={6} />
      <path d="M 200 1650 L 200 700 C 200 380 880 380 880 700 L 880 1650" fill="none" stroke="#fff" strokeWidth={40} />
      {Array.from({ length: 26 }, (_, i) => {
        const a = Math.PI + (i / 25) * Math.PI;
        return <circle key={i} cx={540 + Math.cos(a) * 345} cy={700 + Math.sin(a) * 320} r={30 + hash(`fl${i}`) * 14} fill={i % 3 ? '#ffb3c7' : '#fff'} stroke="#c97a8f" strokeWidth={3} />;
      })}
      <rect x={-300} y={1600} width={1700} height={900} fill="#d9b9ae" />
      <path d="M 420 1600 L 660 1600 L 820 2400 L 260 2400 Z" fill="#C8232C" />
      <Bokeh t={t} n={10} seed={40} color="#fff" o={0.3} />
    </g>
  );
}

const s10 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // свадьба: «невеста»-монтажёр с ноутбуком; на ph11 — крупно Геннадий
  const close = now >= ph(tl, 11) - 0.1;
  return (
    <>
      <Frame bg="#f3e2dc">
        <Cam t={t} z={close ? kf(now - ph(tl, 11), [[0, 1.9], [2, 2.1]]) : kf(t, [[0, 1.0], [0.8, 1.08]])} x={close ? 400 : 540} y={close ? 1140 : 1080}>
          <Hall t={now} />
          <Gena t={t} who="client" x={540} y={1580} s={0.7} pose="explain" emo="pleased" uid="owl" extra={{ handR: <rect x={-50} y={-40} width={100} height={130} rx={8} fill="#8E161D" stroke="#111" strokeWidth={5} /> }} />
          <Gena t={t} x={380} y={1790} s={1.0} costume="tux" pose={close ? 'explain' : 'stand'} emo={close ? [[0, 'confident'], [ph(tl, 12) - (now - t), 'sarcastic']] : 'pleased'} talk={close} now={now} extra={{ body: <><BowTie /><Boutonniere /></> }} headTurn={close ? 0 : 0.3} lookX={close ? 0 : 0.6} />
          <Gena t={t} who="sales" x={720} y={1790} s={0.95} pose="computer" emo="pleased" uid="bride" flip extra={{ head: <Veil /> }} lookY={0.6} specFix={{ jacket: '#fbf7ef', jacketLapel: '#fff', shirt: '#fff', tie: null, trousers: '#fbf7ef', shoes: '#fff' }} />
          <g transform="translate(720 1620)">
            <rect x={-150} y={-10} width={300} height={20} rx={6} fill="#9aa3b2" stroke="#111" strokeWidth={5} />
            <path d="M -130 -10 L -110 -190 L 110 -190 L 130 -10 Z" fill="#1b1e26" stroke="#111" strokeWidth={6} />
            <g transform="translate(-100 -175) scale(0.23)">
              <TimelineUI x={0} y={0} w={870} h={600} t={t} cursorX={(t * 0.4) % 1} night={0} />
            </g>
          </g>
          <Hearts t0={0.3} t={t} x={720} y={900} n={4} />
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.45} glow={{ x: 540, y: 500, r: 700, c: '#fff', o: 0.35 }} />
    </>
  );
};

const s11: Shot['render'] = (t, d, now) => {
  // скрип пластинки: пятится и убегает, невеста продолжает монтировать
  const run = kf(t, [[0.55, 0], [d - 0.1, 1]], ease.in);
  return (
    <>
      <Frame bg="#f3e2dc">
        <Cam t={t} z={1.0} x={540} y={1080} shake={kf(t, [[0, 0.8], [0.25, 0]])}>
          <Hall t={now} />
          <Gena t={t} who="client" x={540} y={1580} s={0.7} pose="shrug" emo="surprised" uid="owl" />
          <Gena t={t} x={380 - run * 900} y={1790} s={1.0} costume="tux" pose={[[0, 'stand'], [0.25, 'shrug'], [0.55, 'run']]} emo={[[0, 'scared'], [0.5, 'nervousLaugh']]} extra={{ body: <BowTie /> }} poseFix={{ lean: -run * 10 }} />
          <Gena t={t} who="sales" x={720} y={1790} s={0.95} pose="computer" emo="pleased" uid="bride" flip extra={{ head: <Veil /> }} lookY={0.6} specFix={{ jacket: '#fbf7ef', jacketLapel: '#fff', shirt: '#fff', tie: null, trousers: '#fbf7ef', shoes: '#fff' }} />
          <g transform="translate(720 1620)">
            <rect x={-150} y={-10} width={300} height={20} rx={6} fill="#9aa3b2" stroke="#111" strokeWidth={5} />
            <path d="M -130 -10 L -110 -190 L 110 -190 L 130 -10 Z" fill="#1b1e26" stroke="#111" strokeWidth={6} />
          </g>
          {t < 0.5 && <Label x={300} y={700} text="?!" size={160} c="#C8232C" stroke="#111" />}
          {run > 0.2 && Array.from({ length: 5 }, (_, i) => <circle key={i} cx={420 - run * 900 + 120 + i * 50} cy={1770 - (i % 2) * 30} r={30 - i * 4} fill="#fff" opacity={0.7 - i * 0.1} />)}
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.45} />
    </>
  );
};

const s12 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 13, 'сервис');
  const bub = ease.back(kf(now, [[sw - 0.1, 0], [sw + 0.25, 1]], ease.lin));
  const wink = kf(t, [[d - 1.0, 0], [d - 0.88, 1], [d - 0.5, 1], [d - 0.38, 0]]);
  return (
    <>
      <Frame bg="#07060f">
        <Cam t={t} z={kf(t, [[0, 1.7], [d, 1.9]])} x={540} y={1000}>
          <Studio t={now} hue={2} />
          <Gena t={t} x={540} y={1790} s={1.05} costume="tux" pose={[[0, 'fist'], [0.6, 'thumb']]} emo={[[0, 'tired'], [0.5, 'confident'], [1.2, 'sarcastic']]} talk now={now} extra={{ body: <BowTie /> }} face={{ lidL: wink }} brow={0.3} />
          {t < 0.8 && Array.from({ length: 3 }, (_, i) => <ellipse key={i} cx={720 + i * 20} cy={700 + i * 40 + t * 80} rx={8} ry={14} fill="#9fd8ff" />)}
        </Cam>
        <CommentBubble x={540} y={380} k={bub} s={0.95} />
      </Frame>
      <Grade vignette={0.65} glow={{ x: 540, y: 900, r: 600, c: '#ff3fa4', o: 0.25 }} />
    </>
  );
};

export const R3: ReelDef = {
  accent: ['сервис'],
  cover: { at: 0.95, title: ['Я БУДУ', 'РУКИ ЦЕЛОВАТЬ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 1) - 0.05, tr: 'smash', render: s2(tl), cap: 'low' },
    { at: ph(tl, 2) - 0.2, tr: 'fade', render: s3(tl), cap: 'low' },
    { at: ph(tl, 4) - 0.15, tr: 'flash', render: s4, cap: 'low' },
    { at: ph(tl, 5) - 0.15, tr: 'whip', render: s5, cap: 'low' },
    { at: ph(tl, 6) - 0.1, tr: 'zoom', render: s6, cap: 'low' },
    { at: ph(tl, 7) - 0.1, tr: 'smash', render: s7, cap: 'mid' },
    { at: ph(tl, 8) - 0.1, tr: 'smash', render: s8, cap: 'low' },
    { at: ph(tl, 9) - 0.1, tr: 'smash', render: s9, cap: 'low' },
    { at: ph(tl, 10) - 0.2, tr: 'flash', render: s10(tl), cap: 'low' },
    { at: ph(tl, 12, 'end') + 0.15, tr: 'smash', render: s11, cap: 'low' },
    { at: ph(tl, 13) - 0.2, tr: 'whip', render: s12(tl), cap: 'low' },
  ],
};

export const _r3 = { appear, lt, P, noise };
