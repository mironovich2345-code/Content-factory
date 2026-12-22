import React from 'react';
import { appear, Cam, clamp, ease, Frame, Gena, Grade, hash, kf, ln, lt, noise, ph, Speedlines, Sunglasses, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { Beard, Cobweb, Confetti, Mortarboard, MonitorBack, SeasonWindow, ServicePhone, Softbox, StudioCamera, uiPath, Viewfinder } from '../props2.js';
import { Clock, CommentBubble, Label, LinGrad, TimelineUI, wordAt } from '../scenes.js';

// ------------------------------------------------------------------ квартира блогера

function Room({ t, wall = ['#d98c5f', '#8b4a3c'], lit = 0 }: { t: number; wall?: [string, string]; lit?: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="r4wall" stops={[[0, wall[0]], [1, wall[1]]]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={2300} fill="url(#r4wall)" />
      {Array.from({ length: 16 }, (_, i) => <rect key={i} x={-600 + i * 150} y={-600} width={70} height={2300} fill="#fff" opacity={0.045} />)}
      {/* постер, полка, растение */}
      <g transform="translate(790 420)">
        <rect x={-150} y={-190} width={300} height={380} fill="#f4ede2" {...ln} />
        <rect x={-126} y={-166} width={252} height={332} fill="#31507a" />
        <path d="M -40 -90 L 60 -30 L -40 30 Z" fill="#fff" />
      </g>
      <g transform="translate(200 640)">
        <rect x={-190} y={0} width={380} height={26} fill="#6b4128" {...lt} />
        {['#C8232C', '#E8B93C', '#3f7d6b', '#e9dfcc', '#31507a'].map((c, i) => <rect key={c} x={-170 + i * 44} y={-130 + (i % 3) * 16} width={38} height={130 - (i % 3) * 16} fill={c} {...lt} />)}
        <g transform="translate(110 0)">
          <path d="M -34 0 L -26 -56 L 26 -56 L 34 0 Z" fill="#d8d2c4" {...lt} />
          {[-40, -14, 14, 40].map((a) => <path key={a} d="M 0 -56 Q 20 -110 0 -160 Q -20 -110 0 -56 Z" fill="#4c8a52" {...lt} transform={`rotate(${a + noise(t, a) * 2} 0 -56)`} />)}
        </g>
      </g>
      <rect x={-600} y={1560} width={2400} height={1100} fill="#7a5138" />
      <rect x={-600} y={1540} width={2400} height={30} fill="#f0e2cc" />
      <ellipse cx={540} cy={1800} rx={520} ry={110} fill="#c94f4a" opacity={0.85} />
      {lit > 0 && <rect x={-600} y={-600} width={2400} height={3200} fill="#fff3cf" opacity={0.18 * lit} />}
    </g>
  );
}

function EditDesk({ w = 1900 }: { w?: number }) {
  return (
    <g>
      <rect x={540 - w / 2} y={1400} width={w} height={60} rx={10} fill="#a06a42" {...ln} />
      <rect x={540 - w / 2} y={1456} width={w} height={900} fill="#7d4f30" />
      <path d={`M ${540 - w / 2} 1460 L ${540 + w / 2} 1460`} stroke="#000" strokeOpacity={0.25} strokeWidth={16} />
    </g>
  );
}

// ------------------------------------------------------------------ планы

const s1: Shot['render'] = (t, _d, now) => {
  // хук: Геннадий врывается в кадр собственной камеры
  const inn = ease.back(kf(t, [[0, 0.35], [0.32, 1]], ease.lin));
  return (
    <>
      <Frame bg="#241019">
        <Cam t={t} z={kf(t, [[0, 1.9], [0.35, 1.35], [1.8, 1.5]])} x={540} y={1060} r={kf(t, [[0, -8], [0.35, 0]])} shake={kf(t, [[0.28, 1], [0.6, 0]])}>
          <Room t={now} lit={0.5} />
          <Gena t={t} x={540} y={1800 + (1 - inn) * 900} s={1.15} costume="turtleneck" pose={[[0, 'welcome'], [0.55, 'explain'], [1.1, 'welcome']]} emo={[[0, 'surprised'], [0.4, 'confident'], [1.0, 'pleased']]} talk now={now} extra={{ head: <Sunglasses shine={kf(t, [[0.7, 0], [0.9, 1], [1.2, 0]])} lift={kf(t, [[0.85, 0], [1.05, 78]], ease.back)} /> }} squash={kf(t, [[0.28, 0], [0.36, 0.12], [0.5, 0]])} />
          <Confetti t={t} n={34} />
        </Cam>
        <Viewfinder t={now} sec={`00:0${Math.floor(t)}`} />
      </Frame>
      <Grade warm={0.7} vignette={0.6} />
    </>
  );
};

const s2: Shot['render'] = (t, _d, now) => (
  // «купил камеру» — камера падает в кадр
  <>
    <Frame bg="#241019">
      <Cam t={t} z={1.25} x={540} y={1060} shake={kf(t, [[0.16, 1.4], [0.42, 0]])}>
        <Room t={now} />
        <Gena t={t} x={400} y={1800} s={1.02} costume="turtleneck" pose={[[0, 'stretch'], [0.2, 'present']]} emo={[[0, 'surprised'], [0.3, 'pleased']]} talk now={now} headTurn={0.5} lookX={0.8} squash={kf(t, [[0.16, 0], [0.24, 0.1], [0.4, 0]])} />
        <StudioCamera x={850} y={kf(t, [[0, 300], [0.18, 1240]], ease.in)} s={1.3} rec={Math.sin(t * 12) > 0 ? 1 : 0} />
      </Cam>
    </Frame>
    <Grade warm={0.6} vignette={0.6} />
  </>
);

const s3 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // «поставил свет» — ослепительно; «снял видео за минуту» — съёмка
  const on = t > 0.28 ? 1 : 0;
  const b = now - ph(tl, 3) + 0.05;
  const shoot = b > 0;
  return (
    <>
      <Frame bg="#241019">
        <Cam t={t} z={shoot ? kf(b, [[0, 1.15], [1.6, 1.32]]) : 1.35} x={540} y={shoot ? 1080 : 1000}>
          <Room t={now} lit={on} />
          <Softbox x={170} y={860} s={0.95} on={on} />
          <Softbox x={950} y={860} s={0.95} on={on} flip />
          <Gena t={t} x={540} y={1800} s={1.08} costume="turtleneck" pose={shoot ? 'explain' : [[0, 'stand'], [0.3, 'vr']]} emo={shoot ? 'confident' : [[0, 'confident'], [0.28, 'scared']]} talk now={now} blink={!shoot && t > 0.3 ? 1 : undefined} brow={shoot ? 0.5 : 0} extra={{ head: shoot ? <Sunglasses /> : undefined }} />
          {shoot && <StudioCamera x={250} y={1560} s={0.9} rec={Math.sin(t * 12) > 0 ? 1 : 0} />}
        </Cam>
        {shoot && <Viewfinder t={now} sec={b < 0.45 ? '00:12' : b < 0.85 ? '00:38' : '01:00'} />}
        {!shoot && <Speedlines t={t} o={on * 0.5} c="#fff6d8" />}
        {!shoot && on > 0 && <rect width={1080} height={1920} fill="#fff" opacity={kf(t, [[0.28, 0.95], [0.6, 0]])} />}
      </Frame>
      <Grade warm={0.5} vignette={0.5} glow={{ x: 540, y: 700, r: 900, c: '#fff1c4', o: shoot ? 0.08 : 0.35 * on }} />
    </>
  );
};

const HOURS = ['21:00', '23:47', '02:15', '03:58', '05:30'];

const s4: Shot['render'] = (t, d, now) => {
  // три часа монтажа: пока ещё бодро, крупно лицо + таймлайн
  const h = Math.min(4, Math.floor((t / d) * 5));
  return (
    <>
      <Frame bg="#0c1020">
        <Cam t={t} z={kf(t, [[0, 1.3], [d, 1.55]])} x={540} y={kf(t, [[0, 1080], [d, 1060]])}>
          <Room t={now} wall={['#2b3558', '#141a30']} />
          <Gena t={t} x={540} y={1760} s={1.12} costume="shirt" pose="computer" emo={[[0, 'confident'], [0.6, 'annoyed'], [d * 0.72, 'tired']]} talk now={now} lookY={0.5} lookX={Math.sin(t * 3) * 0.5} face={{ bags: clamp(t / d) }} />
          <EditDesk />
          <MonitorBack x={905} y={1400} s={0.7} />
        </Cam>
        <g transform="translate(130 420)"><TimelineUI x={0} y={0} w={820} h={250} t={t} cursorX={(t * 0.6) % 1} night={0} /></g>
        <g transform={`translate(540 ${330}) scale(${1 + 0.12 * (1 - appear((t / d) * 5 - h, 0, 0.5))})`}>
          <rect x={-190} y={-92} width={380} height={130} rx={26} fill="#0a0d16" stroke="#ff5b5b" strokeWidth={6} />
          <Clock x={-150} y={0} text={HOURS[h]!} s={1.65} />
        </g>
      </Frame>
      <Grade vignette={0.75} warm={-0.7} glow={{ x: 800, y: 1200, r: 700, c: '#7db4ff', o: 0.28 }} />
    </>
  );
};

const s5: Shot['render'] = (t, d, now) => {
  // день — ночь — времена года за окном; борода растёт
  const k = clamp(t / (d - 0.45));
  return (
    <>
      <Frame bg="#1a1420">
        <Cam t={t} z={kf(t, [[0, 1.0], [d, 1.22]])} x={kf(t, [[0, 560], [d, 520]])} y={kf(t, [[0, 1010], [d, 1080]])}>
          <Room t={now} wall={['#7d6a78', '#43394c']} />
          <SeasonWindow x={580} y={440} w={440} h={520} k={k} t={t} />
          <Gena t={t} x={400} y={1640} s={1.08} costume="shirt" pose="computer" emo={[[0, 'tired'], [d * 0.55, 'annoyed'], [d * 0.8, 'tired']]} lookY={0.55} lookX={0.35} face={{ bags: 1 }} extra={{ head: <Beard g={ease.io(k)} t={t} /> }} blink={t > d - 0.5 && t < d - 0.25 ? 1 : undefined} />
          <EditDesk />
          {/* борода стекает по столу */}
          {k > 0.25 && (
            <g>
              <path d={`M ${400 - 60 - k * 90} 1396 Q ${400 - 90 - k * 110} ${1420 + k * 190} ${400 - 50 - k * 20} ${1420 + k * 330} Q ${400 - 10} ${1400 + k * 300} ${400 + noise(t, 3) * 12} ${1430 + k * 400} Q ${400 + 20} ${1400 + k * 300} ${400 + 60 + k * 20} ${1420 + k * 320} Q ${400 + 90 + k * 110} ${1420 + k * 180} ${400 + 60 + k * 90} 1396 Z`} fill="#dcdcd8" {...ln} />
              {[-60, -20, 24, 64].map((x) => <path key={x} d={`M ${400 + x * (0.5 + k * 0.7)} 1410 L ${400 + x * 0.7} ${1410 + k * 260}`} stroke="#b4b4b0" strokeWidth={6} strokeLinecap="round" />)}
            </g>
          )}
          <MonitorBack x={900} y={1400} s={0.75} />
          {Array.from({ length: Math.floor(k * 7) }, (_, i) => (
            <g key={i} transform={`translate(${40 + (i % 3) * 82} ${1392 - Math.floor(i / 3) * 78}) rotate(${(hash(`m${i}`) - 0.5) * 8})`}>
              <rect x={-32} y={-72} width={60} height={72} rx={8} fill={['#e9dfcc', '#C8232C', '#31507a'][i % 3]} {...lt} />
              <path d="M 28 -56 q 26 6 0 38" fill="none" {...lt} />
            </g>
          ))}
          <Cobweb x={20} y={400} s={1.5} o={clamp(k * 2 - 0.7)} />
        </Cam>
        <g transform={`translate(540 330) rotate(-2)`}>
          <rect x={-230} y={-90} width={460} height={150} rx={20} fill="#f4ede2" {...ln} />
          <rect x={-230} y={-90} width={460} height={34} rx={14} fill="#C8232C" />
          <Label x={0} y={36} text={['ЛЕТО', 'ОСЕНЬ', 'ЗИМА', 'ВЕСНА'][Math.min(3, Math.floor(k * 4))]!} size={82} c="#1b1e26" />
        </g>
      </Frame>
      <Grade vignette={0.65} warm={-0.2} />
    </>
  );
};

const s6: Shot['render'] = (t, d, now) => (
  // седой Геннадий поворачивается в камеру
  <>
    <Frame bg="#1a1420">
      <Cam t={t} z={kf(t, [[0, 1.75], [0.25, 1.95], [d, 2.1]])} x={540} y={1070}>
        <Room t={now} wall={['#5a4c62', '#2c2536']} />
        <Gena t={t} x={540} y={1800} s={1.12} costume="shirt" pose="stand" emo={[[0, 'tired'], [0.3, 'sarcastic']]} talk now={now} headTurn={kf(t, [[0, 0.7], [0.25, 0]])} lookX={kf(t, [[0, 0.8], [0.25, 0]])} face={{ bags: 1 }} extra={{ head: <Beard g={1} t={now} talk={0.5} /> }} />
      </Cam>
    </Frame>
    <Grade vignette={0.75} />
  </>
);

const s7: Shot['render'] = (t, d, now) => {
  // «второе высшее образование по видеомонтажу» — мантия, диплом, аудитория
  const cap = ease.back(kf(t, [[0.35, 0], [0.65, 1]], ease.lin));
  return (
    <>
      <Frame bg="#1c2a22">
        <Cam t={t} z={kf(t, [[0, 1.05], [d, 1.2]])} x={540} y={1040}>
          <rect x={-600} y={-600} width={2400} height={2300} fill="#5d4632" />
          <g transform="translate(540 560)">
            <rect x={-440} y={-280} width={880} height={500} fill="#23463a" stroke="#c79a63" strokeWidth={24} />
            <Label x={0} y={-160} text="ВИДЕОМОНТАЖ" size={76} c="#eaf5ee" />
            <Label x={0} y={-90} text="курс 6, семестр 12" size={42} c="#a9cbb8" weight={600} />
            <g transform="translate(-370 -40)"><TimelineUI x={0} y={0} w={330} h={210} t={t} cursorX={0.5} night={0} /></g>
            <path d="M 60 150 L 360 150 M 60 150 L 60 -40 M 60 140 Q 180 130 230 60 T 350 -30" stroke="#eaf5ee" strokeWidth={7} fill="none" />
          </g>
          <rect x={-600} y={1560} width={2400} height={1000} fill="#3f2e20" />
          <Gena t={t} x={540} y={1800} s={1.08} costume="robe" specFix={{ jacket: '#20242e', jacketLapel: '#39405a', trousers: '#20242e', shoes: '#111' }} pose={[[0, 'stand'], [0.4, 'fist'], [d - 1.25, 'shrug']]} emo={[[0, 'annoyed'], [0.9, 'outraged'], [d - 1.25, 'sarcastic']]} talk now={now}
            extra={{ head: <><Beard g={0.5} t={now} /><g transform={`translate(0 ${-(1 - cap) * 500})`}><Mortarboard t={t} /></g></>, uprightR: t > 0.4 && t < d - 1.25 ? <g transform="rotate(-20)"><rect x={-26} y={-110} width={52} height={190} rx={20} fill="#fffdf6" {...lt} /><rect x={-28} y={-30} width={56} height={22} fill="#C8232C" /></g> : undefined }} />
        </Cam>
      </Frame>
      <Grade vignette={0.6} warm={0.4} />
    </>
  );
};

const s8: Shot['render'] = (t, d) => {
  const ui = uiPath('done-r4', d);
  return (
    <>
      <Frame bg="#0B131D">
        <Room t={t} wall={['#3a3040', '#1a1522']} />
        <rect width={1080} height={1920} fill="#07101a" opacity={0.72} />
        <Cam t={t} z={kf(t, [[0, 0.92], [0.4, 1], [d * 0.7, 1.01], [d, 1.05]])} x={540} y={960} hand={0.6}>
          <ServicePhone t={t} {...ui} x={540} y={kf(t, [[0, 1500], [0.35, 750]], ease.out)} s={1.02} rot={kf(t, [[0, 10], [0.4, 0]])} />
        </Cam>
      </Frame>
      <Grade vignette={0.25} />
    </>
  );
};

const s9: Shot['render'] = (t, d, now) => {
  // борода отваливается, Геннадий снова блогер
  const drop = kf(t, [[0.3, 0], [0.75, 1]], ease.in);
  return (
    <>
      <Frame bg="#241019">
        <Cam t={t} z={kf(t, [[0, 1.5], [0.3, 1.5], [0.7, 1.25], [d, 1.3]])} x={540} y={1060} shake={kf(t, [[0.7, 0.8], [0.95, 0]])}>
          <Room t={now} lit={0.6} />
          <Gena t={t} x={540} y={1800} s={1.1} costume="turtleneck" pose={[[0, 'tap'], [0.75, 'welcome']]} emo={[[0, 'surprised'], [0.8, 'pleased']]} extra={{ head: drop < 1 ? <g transform={`translate(${drop * 60} ${drop * 700}) rotate(${drop * 24} 0 -700)`} opacity={1 - drop * 0.4}><Beard g={1} t={now} /></g> : undefined }} squash={t > 0.75 ? Math.abs(Math.sin((t - 0.75) * 9)) * 0.05 : 0} />
          {t > 0.7 && <Confetti t={t - 0.4} n={60} />}
        </Cam>
      </Frame>
      <Grade warm={0.7} vignette={0.5} />
    </>
  );
};

const s10 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 8, 'сервис');
  const bub = ease.back(kf(now, [[sw - 0.1, 0], [sw + 0.25, 1]], ease.lin));
  const wink = kf(t, [[d - 1.2, 0], [d - 1.05, 1], [d - 0.65, 1], [d - 0.5, 0]]);
  return (
    <>
      <Frame bg="#241019">
        <Cam t={t} z={kf(t, [[0, 1.4], [d, 1.52]])} x={540} y={1010}>
          <Room t={now} lit={0.4} />
          <Softbox x={60} y={900} s={0.8} on={1} />
          <Gena t={t} x={540} y={1800} s={1.08} costume="turtleneck" pose={[[0, 'explain'], [ph(tl, 9) - ph(tl, 8), 'thumb']]} emo={[[0, 'confident'], [1.0, 'sarcastic']]} talk now={now} face={{ lidL: wink }} brow={0.3} />
        </Cam>
        <CommentBubble x={540} y={380} k={bub} s={0.95} />
      </Frame>
      <Grade warm={0.6} vignette={0.6} />
    </>
  );
};

export const R4: ReelDef = {
  accent: ['сервис'],
  cover: { at: 8.6, title: ['ХОТЕЛ СТАТЬ', 'БЛОГЕРОМ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 1) - 0.12, tr: 'whip', render: s2, cap: 'low' },
    { at: ph(tl, 2) - 0.1, tr: 'smash', render: s3(tl), cap: 'low' },
    { at: ph(tl, 4) - 0.15, tr: 'glitch', render: s4, cap: 'low' },
    { at: ph(tl, 4, 'end') + 0.15, tr: 'flash', render: s5, cap: 'low' },
    { at: ph(tl, 5) - 0.35, tr: 'smash', render: s6, cap: 'low' },
    { at: ph(tl, 6) - 0.1, tr: 'whip', render: s7, cap: 'low' },
    { at: ph(tl, 7) - 0.15, tr: 'zoom', render: s8, cap: 'low' },
    { at: ph(tl, 8) - 1.75, tr: 'whip', render: s9, cap: 'low' },
    { at: ph(tl, 8) - 0.15, tr: 'whip', render: s10(tl), cap: 'low' },
  ],
};
