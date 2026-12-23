import React from 'react';
import { BowTie, Cam, clamp, ease, FlatCap, Frame, Gena, Grade, kf, ln, lt, noise, ph, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { Beret, Counter, Moth, rnd, ServicePhone, Confetti } from '../props2.js';
import { BotChip, bubble, Cactus, Clapper, Curtain, DirectorChair, FilmStage, Megaphone, Operator, Popcorn, SeatRow, Spot, uiFont } from '../props3.js';
import { City, CommentBubble, Label, LinGrad, wordAt } from '../scenes.js';

const Scarf = () => (
  <g>
    <path d="M -86 -716 Q 0 -668 86 -716 L 92 -672 Q 0 -622 -92 -672 Z" fill="#E8B93C" {...ln} />
    <path d="M 40 -662 L 82 -520 L 34 -514 L 6 -650 Z" fill="#E8B93C" {...ln} />
  </g>
);
const dir = { costume: 'turtleneck' as const };
const dirHead = <Beret c="#C8232C" />;

/** Плита «Netflix-уровня» требований: стопка правок в лапах монтажёра. */
function PaperTower({ n, t }: { n: number; t: number }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => (
        <g key={i} transform={`translate(${noise(t * 2, 5) * i * 1.6 + (rnd(i, 4) - 0.5) * 30} ${-i * 34}) rotate(${(rnd(i, 5) - 0.5) * 7})`}>
          <rect x={-130} y={-34} width={260} height={36} rx={5} fill={i % 3 ? '#fffdf6' : '#ffe9a8'} {...lt} />
          {i % 4 === 1 && <Label x={0} y={-6} text={`ПРАВКИ ${i * 3 + 2}`} size={26} c="#C8232C" />}
        </g>
      ))}
    </g>
  );
}

const s1 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // хук: орёт в мегафон прямо в зрителя; камера отлетает — гигантская площадка снимает кактус
  const w = wordAt(tl, 0, 'двести');
  const c = bubble(now, w + 0.1);
  const shout = Math.max(0, Math.sin(t * 13)) * (t < 0.9 ? 1 : 0.4);
  return (
    <>
      <Frame bg="#1a1633">
        <Cam t={t} z={kf(t, [[0, 2.5], [0.35, 2.3], [1.25, 0.92], [d, 0.98]])} x={540} y={kf(t, [[0, 560], [0.35, 560], [1.25, 940]])} r={kf(t, [[0, -7], [1.2, 0]])} shake={kf(t, [[0, 0.8], [0.4, 0]])}>
          <FilmStage t={now} />
          <path d="M 560 960 L 1250 1500" stroke="#20232b" strokeWidth={54} />
          <path d="M 560 960 L 1250 1500" stroke="#E8B93C" strokeWidth={34} strokeDasharray="60 34" />
          <DirectorChair x={540} y={930} s={0.62} />
          <Gena t={t} x={540} y={1010} s={0.68} {...dir} pose={[[0, 'fist'], [1.0, 'present']]} emo={[[0, 'outraged'], [0.9, 'confident']]} talk now={now} poseFix={{ sit: 1 }}
            extra={{ head: dirHead, body: <Scarf />, uprightR: t < 1.05 ? <g transform="translate(-40 -20) scale(0.9)"><Megaphone blast={shout} /></g> : undefined }} />
          <DirectorChair x={540} y={930} s={0.62} front />
          <Operator who="employee" x={60} y={1500} s={0.6} t={t} uid="o1" />
          <Operator who="sales" x={1020} y={1500} s={0.6} t={t} flip uid="o2" />
          <rect x={440} y={1370} width={200} height={300} rx={12} fill="#f4ede2" {...ln} />
          <Cactus x={540} y={1290} s={0.8} t={now} />
          <path d={`M 1300 700 L ${640 + noise(t, 3) * 14} ${1010}`} stroke="#14161b" strokeWidth={14} />
          <ellipse cx={620 + noise(t, 3) * 14} cy={1024} rx={64} ry={30} fill="#8d95a3" transform="rotate(-24 620 1024)" {...ln} />
        </Cam>
        {c > 0 && <Counter x={540} y={330} label="ПРОСМОТРЫ" value="200" s={1.05 * c} c="#ff5b5b" />}
      </Frame>
      <Grade warm={0.5} vignette={0.6} />
    </>
  );
};

const s2: Shot['render'] = (t, d, now) => {
  // «требования как у Netflix»: щёлкает пальцами, у монтажёра растёт башня правок
  const n = Math.round(kf(t, [[0.2, 2], [d - 0.3, 19]], ease.lin));
  const sweep = Math.sin(t * 2) * 10;
  return (
    <>
      <Frame bg="#1a0a10">
        <Cam t={t} z={kf(t, [[0, 1.22], [d, 1.05]])} x={540} y={1000} r={-3}>
          <defs><LinGrad id="r7red" stops={[[0, '#2a0b12'], [1, '#7a1522']]} /></defs>
          <rect x={-600} y={-600} width={2300} height={3300} fill="url(#r7red)" />
          {[0, 1, 2].map((i) => <Spot key={i} x={140 + i * 400} y={60} rot={sweep * (i - 1) + (i - 1) * 8} c="#ff9a7a" o={0.16} len={1700} w={260} />)}
          <rect x={-600} y={1560} width={2300} height={1000} fill="#2a0b12" />
          <Gena who="employee" t={t} x={850} y={1790} s={0.86} pose="holdCup" poseFix={{ lRaise: 14, lBend: 104 }} emo={[[0, 'surprised'], [0.8, 'scared'], [1.7, 'despair']]} lookY={-0.9} uid="r7ed" />
          <g transform={`translate(850 1330) rotate(${noise(t * 2, 8) * 3})`}><PaperTower n={n} t={t} /></g>
          <DirectorChair x={330} y={1610} s={0.98} />
          <Gena t={t} x={330} y={1720} s={1.06} {...dir} pose={[[0, 'lounge'], [0.45, 'explain'], [1.1, 'point'], [d - 0.6, 'explain']]} emo={[[0, 'confident'], [0.9, 'annoyed']]} talk now={now} headTurn={0.25} lookX={0.5} poseFix={{ sit: 1 }} extra={{ head: dirHead, body: <Scarf /> }} />
          <DirectorChair x={330} y={1610} s={0.98} front />
        </Cam>
        <rect x={0} y={0} width={1080} height={kf(t, [[0, 0], [0.3, 170]])} fill="#000" />
      </Frame>
      <Grade warm={0.5} vignette={0.7} glow={{ x: 330, y: 700, r: 700, c: '#ff8a5c', o: 0.35 }} />
    </>
  );
};

const FONTS: [string, string, number, string?][] = [['Montserrat', 'Аа', 800], ['DejaVu Serif', 'Аа', 400], ['FreeMono', 'Аа', 700], ['FreeSerif', 'Аа', 700, 'italic'], ['Inter Display', 'Аа', 900], ['Carlito', 'Аа', 400, 'italic'], ['DejaVu Sans Mono', 'Аа', 700], ['Inter Display', 'Аа', 100], ['FreeSans', 'Аа', 700, 'italic']];
const s3: Shot['render'] = (t, d, now) => {
  // стена шрифтов: лупа ползёт, всё забраковано; день 1 → 2 → 3
  const step = Math.min(8, Math.floor(t / (d / 9)));
  const day = 1 + Math.min(2, Math.floor((t / d) * 3));
  const px = 190 + (step % 3) * 350;
  const py = 330 + Math.floor(step / 3) * 262;
  return (
    <>
      <Frame bg="#efe3cc">
        <Cam t={t} z={kf(t, [[0, 1.12], [d, 1.0]])} x={540} y={960}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#e9d9b8" />
          {Array.from({ length: 12 }, (_, i) => <rect key={i} x={-300 + i * 150} y={-300} width={70} height={2600} fill="#fff" opacity={0.18} />)}
          {FONTS.map(([f, s, w, st], i) => (
            <g key={i} transform={`translate(${190 + (i % 3) * 350} ${330 + Math.floor(i / 3) * 262}) rotate(${(rnd(i, 6) - 0.5) * 6})`}>
              <rect x={-150} y={-125} width={300} height={250} rx={14} fill="#fffdf6" {...ln} />
              <text x={0} y={56} textAnchor="middle" fontFamily={f} fontWeight={w} fontStyle={st} fontSize={156} fill="#1b1e26">{s}</text>
              {step > i && <path d="M -110 -86 L 110 86 M 110 -86 L -110 86" stroke="#C8232C" strokeWidth={22} strokeLinecap="round" />}
            </g>
          ))}
          <Gena t={t} x={760} y={1880} s={1.0} {...dir} pose="explain" emo={[[0, 'suspicious'], [d * 0.6, 'annoyed']]} talk now={now} lookY={-0.8} lookX={(px - 760) / 500} headTurn={(px - 760) / 1200} extra={{ head: dirHead, body: <Scarf /> }} />
          <g transform={`translate(${px + noise(t * 5, 1) * 14 + 20} ${py + 10})`}>
            <path d="M 90 90 L 220 250" stroke="#5b3a20" strokeWidth={36} strokeLinecap="round" />
            <circle r={126} fill="#bfe6ff" opacity={0.3} /><circle r={126} fill="none" stroke="#23262e" strokeWidth={22} />
          </g>
        </Cam>
        <g transform={`translate(240 1150) rotate(-7) scale(${1 + 0.25 * Math.max(0, 1 - ((t / d) * 3 % 1) * 5)})`}>
          <rect x={-180} y={-70} width={360} height={140} rx={20} fill="#C8232C" {...ln} /><Label x={0} y={30} text={`ДЕНЬ ${day}`} size={86} />
        </g>
      </Frame>
      <Grade warm={0.4} vignette={0.45} />
    </>
  );
};

/** Один и тот же кактус через разные переходы. */
function Wipe({ kind, k, t }: { kind: number; k: number; t: number }) {
  const shape = [
    <circle key="a" cx={0} cy={0} r={k * 560} />,
    <g key="b">{Array.from({ length: 6 }, (_, i) => <rect key={i} x={-430 + i * 145} y={-250} width={k * 146} height={500} />)}</g>,
    <path key="c" transform={`scale(${k * 5}) rotate(${k * 80})`} d="M 0 -120 L 30 -38 L 116 -36 L 48 16 L 72 100 L 0 50 L -72 100 L -48 16 L -116 -36 L -30 -38 Z" />,
    <path key="d" d={`M -430 -250 L ${-430 + k * 1400} -250 L ${-930 + k * 1400} 250 L -430 250 Z`} />,
  ][kind % 4];
  return (
    <g>
      <clipPath id="scr"><rect x={-420} y={-240} width={840} height={480} rx={10} /></clipPath>
      <clipPath id="wip">{shape!.type === 'g' ? (shape as React.ReactElement<{ children: React.ReactNode }>).props.children : shape}</clipPath>
      <g clipPath="url(#scr)">
        <rect x={-430} y={-250} width={860} height={500} fill={kind % 2 ? '#ff9a4c' : '#3b8fd0'} />
        <Cactus x={0} y={130} s={1.25} t={t} />
        <g clipPath="url(#wip)">
          <rect x={-430} y={-250} width={860} height={500} fill={kind % 2 ? '#7b5bff' : '#2fb36b'} />
          <Cactus x={0} y={130} s={1.25} t={t} />
        </g>
      </g>
    </g>
  );
}
const s4: Shot['render'] = (t, d, now) => {
  const P0 = 0.52;
  const i = Math.floor(t / P0);
  const k = clamp(((t % P0) / P0) * 1.5);
  const mins = Math.round(kf(t, [[0, 7], [d, 120]], ease.lin));
  return (
    <>
      <Frame bg="#101522">
        <Cam t={t} z={kf(t, [[0, 1.0], [d, 1.1]])} x={540} y={950}>
          <defs><LinGrad id="r7suite" stops={[[0, '#1b2338'], [1, '#0d111c']]} /></defs>
          <rect x={-300} y={-300} width={1700} height={2700} fill="url(#r7suite)" />
          <rect x={130} y={320} width={820} height={490} rx={26} fill="#06070b" {...ln} />
          <g transform="translate(540 565) scale(0.9)"><Wipe kind={i} k={k} t={now} /></g>
          <g transform={`translate(760 440) rotate(-12) scale(${k > 0.75 ? 1 : 0})`}><rect x={-170} y={-62} width={340} height={124} rx={16} fill="none" stroke="#ff3b3b" strokeWidth={14} /><Label x={0} y={30} text="НЕ ТО" size={88} c="#ff3b3b" stroke="#111" /></g>
          <Gena who="employee" t={t} x={240} y={1690} s={0.78} pose="computer" emo={[[0, 'tired'], [0.7, 'asleep']]} blink={t > 0.8 ? 1 : undefined} rot={kf(t, [[0.7, 0], [1.1, 9]])} uid="r7e2" />
          <Gena t={t} x={750} y={1750} s={0.94} {...dir} pose={[[0, 'crossArms'], [d - 0.9, 'explain']]} emo={[[0, 'thoughtful'], [0.6, 'annoyed']]} talk now={now} headTurn={Math.sin(t * 9) * 0.35} lookY={-0.5} extra={{ head: dirHead, body: <Scarf /> }} />
          <rect x={-300} y={1390} width={1700} height={1000} fill="#23293a" {...ln} />
        </Cam>
        <g transform="translate(540 250)"><rect x={-190} y={-62} width={380} height={116} rx={22} fill="#06070b" stroke="#ff5b5b" strokeWidth={7} /><Label x={0} y={30} text={`${Math.floor(mins / 60)} ч ${String(mins % 60).padStart(2, '0')} м`} size={78} c="#ff5b5b" /></g>
      </Frame>
      <Grade warm={-0.6} vignette={0.6} glow={{ x: 540, y: 620, r: 760, c: '#7db4ff', o: 0.3 }} />
    </>
  );
};

function Hall({ t, open, title = 1 }: { t: number; open: number; title?: number }) {
  return (
    <g>
      <rect x={-900} y={-700} width={2900} height={3500} fill="#160a12" />
      <rect x={60} y={170} width={960} height={620} fill="#fff6dc" stroke="#050507" strokeWidth={26} />
      <defs><LinGrad id="r7scr" stops={[[0, '#ff8a4c'], [1, '#ffe6a8']]} /></defs>
      <rect x={74} y={184} width={932} height={592} fill="url(#r7scr)" />
      <circle cx={540} cy={520} r={230} fill="#fff3cf" />
      <Cactus x={540} y={690} s={1.35} t={t} hat={undefined} />
      <g transform={`translate(540 280) scale(${title})`}><Label x={0} y={0} text="КАКТУС. НАЧАЛО" size={66} stroke="#5E1620" /></g>
      <Curtain open={open} />
    </g>
  );
}

const s5: Shot['render'] = (t, d, now) => {
  // торжественная премьера: занавес, свет… и два зрителя
  const pull = kf(t, [[0.9, 0], [2.0, 1]]);
  const cn = bubble(t, 2.15);
  return (
    <>
      <Frame bg="#160a12">
        <Cam t={t} z={1.5 - pull * 0.55} x={540} y={600 + pull * 400}>
          <Hall t={now} open={kf(t, [[0.1, 0], [1.0, 1]])} title={bubble(t, 0.55)} />
          {[-1, 1].map((sd) => <Spot key={sd} x={540 + sd * 560} y={-40} rot={sd * (26 + Math.sin(t * 3 + sd) * 8)} o={0.16 * (1 - pull * 0.6)} len={1300} w={170} />)}
          <SeatRow y={900} s={0.62} n={13} c="#3d0f17" />
          <SeatRow y={1010} s={0.78} n={11} c="#4b121b" />
          {/* зрители спиной: сова и моль */}
          <g transform={`translate(400 1190) rotate(${Math.sin(t * 2) * 2})`}>
            <ellipse cx={0} cy={-60} rx={104} ry={112} fill="#8a8d94" {...ln} /><path d="M -92 -120 L -84 -206 L -34 -160 Z M 92 -120 L 84 -206 L 34 -160 Z" fill="#8a8d94" {...ln} />
          </g>
          <Moth x={690} y={1070} s={0.95} t={Math.floor(now * 3) * 0.05} />
          <SeatRow y={1150} s={1.02} n={7} c="#5E1620" />
          <SeatRow y={1390} s={1.35} n={7} c="#2c0a10" />
        </Cam>
        {cn > 0 && <Counter x={540} y={1520} label="ЗРИТЕЛЕЙ" value="2" s={1.05 * cn} c="#FFD23F" />}
      </Frame>
      <Grade warm={0.6} vignette={0.75} glow={{ x: 540, y: 620, r: 900, c: '#ffcf8a', o: 0.3 * (1 - pull * 0.4) }} />
    </>
  );
};

const s6: Shot['render'] = (t, d, now) => (
  // на сцене в смокинге, в луче: наклоняется к зрителю
  <>
    <Frame bg="#160a12">
      <Cam t={t} z={kf(t, [[0, 1.2], [d, 1.55]], ease.in)} x={540} y={1010}>
        <Hall t={now} open={0.32} title={0} />
        <rect x={-900} y={1500} width={2900} height={1300} fill="#5b3220" />
        <Spot x={540} y={-40} o={0.3} len={1900} w={420} />
        <ellipse cx={540} cy={1800} rx={420} ry={80} fill="#fff3cf" opacity={0.25} />
        <Gena t={t} x={540} y={1840} s={1.12} costume="tux" pose={[[0, 'bow'], [0.25, 'hipsDown'], [0.7, 'explain']]} emo={[[0, 'surprised'], [0.25, 'suspicious']]} talk now={now} lookX={kf(t, [[0, 0.8], [0.35, 0]])} extra={{ body: <BowTie /> }} />
      </Cam>
    </Frame>
    <Grade warm={0.5} vignette={0.8} />
  </>
);

const s7: Shot['render'] = (t, d, now) => {
  // «интересно людям»: зрители отвернулись от экрана и ржут над простым видео в телефоне
  const j = (p: number) => -Math.abs(Math.sin(t * 9 + p)) * 26;
  return (
    <>
      <Frame bg="#160a12">
        <Cam t={t} z={kf(t, [[0, 1.05], [d, 1.18]])} x={540} y={1150}>
          <rect x={-900} y={-700} width={2900} height={3500} fill="#1d0d16" />
          <Spot x={540} y={-260} o={0.12} c="#cfe6ff" len={2300} w={760} />
          <SeatRow y={760} s={0.9} n={9} c="#4b121b" />
          <SeatRow y={900} s={1.35} n={5} c="#7a1d2a" />
          <Gena who="client" t={t} x={250} y={1790 + j(0)} s={0.95} pose="fist" poseFix={{ sit: 1 }} emo="pleased" mouth={0.6 + 0.4 * Math.sin(t * 22)} lookX={0.8} lookY={0.7} headTurn={0.4} uid="v1" rot={Math.sin(t * 9) * 3} />
          <Gena who="boss" t={t} x={835} y={1790 + j(1.4)} s={0.95} pose="fist" poseFix={{ sit: 1 }} emo="nervousLaugh" mouth={0.6 + 0.4 * Math.sin(t * 20 + 1)} lookX={-0.8} lookY={0.7} headTurn={-0.4} uid="v2" rot={-Math.sin(t * 9 + 1) * 3} />
          <g transform={`translate(540 1310) rotate(${Math.sin(t * 7) * 2}) scale(1.22)`}>
            <circle r={300} fill="#bfe6ff" opacity={0.16} />
            <rect x={-118} y={-200} width={236} height={400} rx={34} fill="#0b0c10" {...ln} />
            <clipPath id="r7ph"><rect x={-100} y={-182} width={200} height={364} rx={20} /></clipPath>
            <g clipPath="url(#r7ph)">
              <rect x={-100} y={-182} width={200} height={364} fill="#8fd0f0" /><rect x={-100} y={90} width={200} height={100} fill="#6FA65A" />
              {/* простое видео: Геннадий падает со стула */}
              <g transform={`rotate(${kf((t * 1.1) % 1.1, [[0.25, 0], [0.55, 84]], ease.in)} 0 40)`}><rect x={-34} y={96} width={68} height={12} fill="#7a4a2c" /><Gena t={t} x={0} y={110} s={0.25} costume="shirt" pose="armsUp" emo="surprised" uid="mini" /></g>
            </g>
          </g>
          {Array.from({ length: 9 }, (_, i) => {
            const a = (t * 0.9 + rnd(i, 2)) % 1.2;
            return <text key={i} x={300 + rnd(i, 3) * 480 + noise(t * 2, i) * 30} y={1120 - a * 620} fontSize={90 + rnd(i, 4) * 50} textAnchor="middle" fill="#ff4d6d" stroke="#111" strokeWidth={6} paintOrder="stroke" opacity={clamp(1.2 - a)}>♥</text>;
          })}
        </Cam>
      </Frame>
      <Grade warm={0.4} vignette={0.6} glow={{ x: 540, y: 1200, r: 700, c: '#bfe6ff', o: 0.35 }} />
    </>
  );
};

const s8: Shot['render'] = (t, d, now) => {
  // телефон с сервисом выкатывают на площадку под прожекторы
  const u = uiFont('done-r7', d);
  const inn = ease.back(kf(t, [[0, 0], [0.45, 1]], ease.lin));
  return (
    <>
      <Frame bg="#0B131D">
        <Cam t={t} z={1.05} x={540} y={960} hand={0.5}>
          <FilmStage t={now} hue={1} />
          <rect x={-900} y={-900} width={3000} height={3600} fill="#07101a" opacity={0.55} />
          {[-1, 1].map((sd) => <Spot key={sd} x={540 + sd * 520} y={60} rot={sd * (22 + noise(t, sd) * 5)} c="#d8ff9a" o={0.16} len={1500} w={240} />)}
        </Cam>
        <Cam t={t} z={kf(t, [[0, 1], [d, 1.04]])} x={540} y={960} hand={0.5}>
          <ServicePhone t={t} {...u} x={540} y={730 + (1 - inn) * 1300} s={0.98} rot={(1 - inn) * 14} />
          <BotChip k={bubble(t, 0.6)} />
        </Cam>
      </Frame>
      <Grade vignette={0.3} />
    </>
  );
};

const IDEAS = ['?', '!', '♥', '★', '♪', '☀', '?', '!', '★', '♥'];
const s9: Shot['render'] = (t, d, now) => {
  // свободен: бежит по городу с телефоном, над ним вспыхивают идеи
  const run = t * 760;
  return (
    <>
      <Frame bg="#ffcf8a">
        <Cam t={t} z={kf(t, [[0, 1.2], [d, 1.0]])} x={540} y={1000} r={Math.sin(t * 9) * 0.8}>
          <defs><LinGrad id="r7sun" stops={[[0, '#4ab2e8'], [0.7, '#ffe0a3'], [1, '#ffc27a']]} /></defs>
          <rect x={-700} y={-700} width={2500} height={3400} fill="url(#r7sun)" />
          <circle cx={820} cy={420} r={130} fill="#fff6dc" />
          <g transform={`translate(${-(run * 0.18) % 500} 0)`}><City y={1330} c="#c77d6b" win="#fff1c9" seed={9} night={0.3} x0={-600} x1={2400} /></g>
          <g transform={`translate(${-(run * 0.45) % 600} 0)`}>{Array.from({ length: 6 }, (_, i) => (
            <g key={i} transform={`translate(${-500 + i * 600} 1440)`}><rect x={-16} y={-230} width={32} height={240} fill="#7a4a2c" {...lt} /><circle cy={-330} r={150} fill="#5aa860" {...ln} /><circle cx={-60} cy={-290} r={80} fill="#4c9553" /></g>
          ))}</g>
          <rect x={-700} y={1430} width={2500} height={1300} fill="#8f8a94" />
          <g transform={`translate(${-run % 300} 0)`}>{Array.from({ length: 12 }, (_, i) => <rect key={i} x={-700 + i * 300} y={1700} width={150} height={20} rx={10} fill="#fff" />)}</g>
          <ellipse cx={520} cy={1650} rx={190} ry={30} fill="#000" opacity={0.2} />
          <Gena t={t} x={520} y={1650 - Math.abs(Math.sin(t * 11)) * 46} s={0.9} {...dir} pose={[[0, 'phone'], [0.6, 'present'], [1.5, 'armsUp']]} emo="pleased" talk now={now} walk={t * 1.9} rot={7} headTurn={0.2} extra={{ head: dirHead, body: <Scarf /> }} />
          {IDEAS.map((q, i) => {
            const a = t - 0.1 - i * (d - 0.5) / IDEAS.length;
            if (a < 0) return null;
            return (
              <g key={i} transform={`translate(${[540, 180, 880, 360, 720, 110, 960, 540, 250, 820][i]} ${[330, 420, 440, 250, 260, 640, 680, 520, 640, 640][i]! - a * 26}) scale(${ease.back(clamp(a / 0.3)) * 0.92})`}>
                <circle r={120} fill="#fff3a8" opacity={0.4} />
                <path d="M -44 40 Q -84 0 -70 -40 Q -50 -90 0 -90 Q 50 -90 70 -40 Q 84 0 44 40 Z" fill="#FFD23F" {...ln} />
                <rect x={-34} y={42} width={68} height={42} rx={10} fill="#9aa3b2" {...lt} />
                <Label x={0} y={8} text={q} size={84} c="#7a1016" />
              </g>
            );
          })}
        </Cam>
      </Frame>
      <Grade warm={0.7} vignette={0.35} />
    </>
  );
};

const s10 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 8, 'сервис');
  const clap = kf(now, [[sw - 0.35, 1], [sw - 0.02, 0]], ease.in);
  const bub = bubble(now, sw + 0.05);
  const end = d - 1.15;
  return (
    <>
      <Frame bg="#1a1633">
        <Cam t={t} z={kf(t, [[0, 1.12], [d, 1.2]])} x={540} y={1000} shake={kf(now, [[sw, 0.5], [sw + 0.25, 0]])}>
          <FilmStage t={now} />
          <Gena t={t} x={400} y={1830} s={1.08} {...dir} pose={[[0, 'explain'], [ph(tl, 9) - ph(tl, 8), 'thumb']]} emo={[[0, 'confident'], [end, 'surprised'], [end + 0.5, 'pleased']]} talk now={now} headTurn={kf(t, [[end, 0], [end + 0.25, 0.4]])} lookX={kf(t, [[end, 0], [end + 0.2, 0.9]])} extra={{ head: t < end ? dirHead : null, body: <Scarf /> }} />
          <rect x={790} y={1420} width={210} height={700} rx={12} fill="#f4ede2" {...ln} />
          {/* финал: берет перекочевал к кактусу, тот подмигивает */}
          <Cactus x={895} y={1330} s={1.05} t={now} wink={t > end + 0.45 && t < end + 0.8 ? 1 : 0} hat={t > end ? <g transform={`translate(0 ${676 - (1 - ease.back(clamp((t - end) / 0.3))) * 260}) scale(0.98)`}><Beret c="#C8232C" /></g> : undefined} />
          {t > end && <Confetti t={t - end + 0.5} n={30} />}
        </Cam>
        <CommentBubble x={540} y={340} k={bub} s={0.95} />
        {clap > 0 && now < sw && <Clapper x={540} y={420} s={0.9 * bubble(t, 0)} open={clap} />}
        <BotChip y={1590} k={bubble(now, sw + 0.7)} s={0.9} />
      </Frame>
      <Grade warm={0.5} vignette={0.6} />
    </>
  );
};

export const R7: ReelDef = {
  accent: ['сервис', 'нетфликс'],
  cover: { at: 3.6, title: ['ТРЕБОВАНИЯ', 'КАК У NETFLIX'] },
  shots: (tl) => [
    { at: 0, render: s1(tl), cap: 'low' },
    { at: ph(tl, 1) - 0.12, tr: 'smash', render: s2, cap: 'low' },
    { at: ph(tl, 2) - 0.15, tr: 'whip', render: s3, cap: 'low' },
    { at: ph(tl, 3) - 0.12, tr: 'whipUp', render: s4, cap: 'low' },
    { at: ph(tl, 3, 'end') + 0.2, tr: 'flash', render: s5, cap: 'none' },
    { at: ph(tl, 4) - 0.2, tr: 'cut', render: s6, cap: 'low' },
    { at: ph(tl, 5) - 0.12, tr: 'whip', render: s7, cap: 'low' },
    { at: ph(tl, 6) - 0.3, tr: 'zoom', render: s8, cap: 'low' },
    { at: ph(tl, 7) - 0.12, tr: 'flash', render: s9, cap: 'low' },
    { at: ph(tl, 8) - 0.35, tr: 'whip', render: s10(tl), cap: 'low' },
  ],
};
export const _r7 = { FlatCap };
