import React from 'react';
import { appear, Bokeh, Cam, Cucumbers, Cup, ease, Frame, Gena, Grade, kf, Napkin, noise, P, Phone, ph, SleepMask, Sunglasses, TowelTurban, useTL, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { BigPaw, Candle, City, Clock, CommentBubble, Label, LinGrad, Palm, RadGrad, Rays, Splash, TimelineUI, Water, Window, wordAt } from '../scenes.js';

// ------------------------------------------------------------------ общие фоны

function PoolBg({ t, sun = 1 }: { t: number; sun?: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="sky1" stops={[[0, '#2f9ed8'], [0.55, '#8fd6f2'], [1, '#fff1c9']]} />
        <RadGrad id="sun1" stops={[[0, '#fffbe6'], [0.3, '#ffe9a6', 0.9], [1, '#ffe9a6', 0]]} />
      </defs>
      <rect x={-600} y={-400} width={2400} height={1700} fill="url(#sky1)" />
      <circle cx={860} cy={260} r={420 * sun} fill="url(#sun1)" />
      <path d="M -600 1010 Q 200 930 900 990 T 1900 980 L 1900 1300 L -600 1300 Z" fill="#7fb7c9" opacity={0.6} />
      <Palm x={-40} y={1180} s={1.25} t={t} />
      <Palm x={1120} y={1150} s={1.05} flip t={t + 2} />
      <rect x={-600} y={1120} width={2400} height={120} fill="#f2e6d0" />
      <rect x={-600} y={1236} width={2400} height={14} fill="#d7c7ab" />
      <Water t={t} y={1250} h={900} x={-600} w={2400} />
    </g>
  );
}

function Lounger({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -330 0 L 330 0 L 330 40 L -330 40 Z" fill="#fffaf0" stroke={P.ink} strokeWidth={7} />
      {[-300, -150, 0, 150, 300].map((xx) => (
        <rect key={xx} x={xx - 10} y={0} width={20} height={42} fill="#e9dcc3" />
      ))}
      <path d="M -290 40 L -300 160 M 290 40 L 300 160" stroke="#b8a283" strokeWidth={18} strokeLinecap="round" />
    </g>
  );
}

function Deck() {
  // каменная терраса на переднем плане: персонаж стоит у бассейна, ноги скрыты
  return (
    <g>
      <rect x={-600} y={1440} width={2400} height={900} fill="#efe2c8" stroke={P.ink} strokeWidth={8} />
      <rect x={-600} y={1440} width={2400} height={40} fill="#d9c7a6" />
      {Array.from({ length: 14 }, (_, i) => (
        <path key={i} d={`M ${-300 + i * 150} 1500 L ${-300 + i * 150} 2300`} stroke="#d9c7a6" strokeWidth={6} />
      ))}
    </g>
  );
}

// ------------------------------------------------------------------ планы

const s1: Shot['render'] = (t) => {
  // точка зрения «ты»: ночь, монитор, курсор двигает субтитр по пикселю
  const nudge = Math.floor(t * 6) % 2 ? 3 : 0;
  return (
    <>
      <Frame bg="#05070c">
        <Cam t={t} z={kf(t, [[0, 2.6], [1.2, 2.2]])} x={kf(t, [[0, 520], [1.2, 560]])} y={760}>
          <rect x={-200} y={-200} width={1500} height={2400} fill="#070910" />
          <TimelineUI x={100} y={520} w={880} h={520} t={t} cursorX={0.32 + t * 0.02} nudge={nudge} />
          <Clock x={760} y={500} text="03:47" s={0.6} />
          <g transform={`translate(${410 + nudge * 2} ${700})`}>
            <path d="M 0 0 L 0 34 L 9 26 L 16 42 L 22 39 L 15 23 L 27 23 Z" fill="#fff" stroke="#111" strokeWidth={3} />
          </g>
          <Label x={540} y={1110} text="v12_final_FINAL_2.mp4" size={30} c="#6d7486" weight={600} />
        </Cam>
      </Frame>
      <Grade vignette={0.85} glow={{ x: 540, y: 760, r: 700, c: '#3a6dff', o: 0.35 }} warm={-1} />
    </>
  );
};

const s2 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // хук: бассейн, Геннадий опускает очки
  const lower = kf(t, [[0.35, 0], [0.75, 1]], ease.back);
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.5], [1.4, 1.35]])} x={540} y={kf(t, [[0, 820], [1.4, 860]])}>
          <PoolBg t={now} />
          <Lounger x={540} y={1500} s={1.3} />
          <Gena t={t} x={560} y={1730} s={1.15} costume="robe" pose="lounge" emo={[[0, 'pleased'], [0.7, 'sarcastic']]} lookX={-0.1} headTurn={-0.15}
            extra={{ head: <Sunglasses lift={-lower * 40} shine={1 - lower} /> }} blink={lower < 0.9 ? 0 : undefined} brow={lower > 0.8 ? 0.6 : 0} />
          <rect x={720} y={1420} width={90} height={110} rx={12} fill="#ff8a65" opacity={0.92} stroke={P.ink} strokeWidth={6} />
          <circle cx={808} cy={1412} r={22} fill="#ffd54f" stroke={P.ink} strokeWidth={5} />
        </Cam>
      </Frame>
      <Grade warm={1} vignette={0.45} glow={{ x: 860, y: 260, r: 900, c: '#fff1b8', o: 0.5 }} />
    </>
  );
};

const s3: Shot['render'] = (t) => (
  // спальня, утро: потягивается, маска сползает на лоб
  <>
    <Frame>
      <Cam t={t} z={kf(t, [[0, 1.05], [1.2, 1.15]])} x={540} y={980}>
        <defs>
          <LinGrad id="wall3" stops={[[0, '#f6e2c4'], [1, '#e7c49a']]} />
        </defs>
        <rect x={-200} y={-200} width={1500} height={2400} fill="url(#wall3)" />
        <Window x={120} y={260} w={420} h={560} sky={['#ffeec2', '#ffc27a']} />
        <Rays x={330} y={300} angle={-28} c="#fff2c6" o={0.28} />
        <rect x={-100} y={1050} width={1300} height={340} rx={40} fill="#8E161D" stroke={P.ink} strokeWidth={8} />
        <rect x={150} y={980} width={300} height={140} rx={60} fill={P.creamLight} stroke={P.ink} strokeWidth={7} />
        <rect x={620} y={980} width={300} height={140} rx={60} fill={P.creamLight} stroke={P.ink} strokeWidth={7} />
        <Gena t={t} x={540} y={1660} s={1.05} costume="robe" pose={[[0, 'stand'], [0.15, 'stretch']]} emo={[[0, 'asleep'], [0.35, 'pleased']]} blink={t < 0.35 ? 1 : undefined}
          extra={{ head: <SleepMask up={kf(t, [[0.2, 0], [0.5, 1]], ease.back)} /> }} mouth={t > 0.2 && t < 0.7 ? 0.8 * Math.sin(((t - 0.2) / 0.5) * Math.PI) : 0} />
        <path d="M -150 1290 Q 200 1210 540 1250 T 1250 1240 L 1250 2100 L -150 2100 Z" fill={P.creamLight} stroke={P.ink} strokeWidth={8} />
        <path d="M 100 1360 Q 300 1320 520 1350 M 600 1330 Q 800 1300 1000 1340" stroke={P.creamDark} strokeWidth={8} fill="none" />
      </Cam>
    </Frame>
    <Grade warm={0.8} vignette={0.4} glow={{ x: 300, y: 500, r: 800, c: '#fff1c4', o: 0.5 }} />
  </>
);

const s4: Shot['render'] = (t, _d, now) => (
  // балкон: кофе в контровом свете
  <>
    <Frame>
      <Cam t={t} z={kf(t, [[0, 1.75], [0.9, 1.55]])} x={540} y={760}>
        <defs>
          <LinGrad id="sky4" stops={[[0, '#ffb26b'], [0.6, '#ffd9a0'], [1, '#fff0d6']]} />
        </defs>
        <rect x={-200} y={-200} width={1500} height={2400} fill="url(#sky4)" />
        <circle cx={300} cy={560} r={180} fill="#fff6dc" opacity={0.9} />
        <City y={1050} c="#c98a6a" win="#fff1c9" night={0.15} seed={4} />
        <Bokeh t={now} n={12} seed={4} color="#fff1c9" area={[0, 300, 1080, 700]} o={0.3} />
        <Gena t={t} x={560} y={1640} s={1.2} costume="robe" pose={[[0, 'holdCup'], [0.25, 'sip'], [0.75, 'holdCup']]} emo={[[0, 'pleased'], [0.3, 'asleep'], [0.8, 'pleased']]}
          extra={{ uprightR: <Cup steam={1} t={now} /> }} rim="#ffe2b0" />
        <rect x={-200} y={1300} width={1500} height={20} fill="#3b2a22" />
        {Array.from({ length: 16 }, (_, i) => (
          <rect key={i} x={-180 + i * 95} y={1300} width={14} height={500} fill="#3b2a22" />
        ))}
      </Cam>
    </Frame>
    <Grade warm={1} vignette={0.5} glow={{ x: 300, y: 560, r: 700, c: '#fff1c4', o: 0.6 }} />
  </>
);

const s5: Shot['render'] = (t) => {
  // спа: огурцы, полотенце, лапы массажиста
  const k1 = Math.sin(t * 9) * 14;
  const k2 = Math.sin(t * 9 + 1.6) * 14;
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.6], [1.2, 1.75]])} x={540} y={800}>
          <defs>
            <LinGrad id="spa" stops={[[0, '#2c4a44'], [1, '#13231f']]} />
          </defs>
          <rect x={-200} y={-200} width={1500} height={2400} fill="url(#spa)" />
          <Bokeh t={t} n={16} seed={5} color="#f6d79a" area={[0, 200, 1080, 1000]} o={0.25} size={40} />
          {[180, 900].map((x) => (
            <g key={x}>
              <circle cx={x} cy={1120} r={80} fill="#ffcf7a" opacity={0.15} />
              <rect x={x - 20} y={1110} width={40} height={60} rx={6} fill="#fbf3dc" />
              <ellipse cx={x} cy={1100} rx={9} ry={16} fill="#ffcc4d" />
            </g>
          ))}
          <Gena t={t} x={540} y={1700} s={1.2} costume="robe" pose="stand" poseFix={{ shoulderLift: 6 + k1 * 0.3 }} emo="pleased" blink={0}
            extra={{ head: <><TowelTurban /><Cucumbers /></> }} headTurn={noise(t, 2) * 0.2} />
          <BigPaw x={300 + k1} y={900} rot={150} s={1} />
          <BigPaw x={780 + k2} y={900} rot={-150} s={1} />
          <rect x={-200} y={1420} width={1500} height={600} fill="#e9dcc3" stroke={P.ink} strokeWidth={8} />
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.6} />
    </>
  );
};

const RestaurantBg = ({ t, blur = 0 }: { t: number; blur?: number }) => (
  <g style={{ filter: blur ? `blur(${blur}px)` : undefined }}>
    <defs>
      <LinGrad id="rest" stops={[[0, '#2a1410'], [1, '#120806']]} />
    </defs>
    <rect x={-300} y={-300} width={1700} height={2600} fill="url(#rest)" />
    <rect x={-300} y={500} width={1700} height={8} fill="#5a3322" />
    {[100, 380, 700, 980].map((x, i) => (
      <g key={x}>
        <path d={`M ${x} 0 L ${x} 330`} stroke="#3b2418" strokeWidth={4} />
        <path d={`M ${x - 60} 330 L ${x + 60} 330 L ${x + 30} 280 L ${x - 30} 280 Z`} fill="#c9933b" />
        <circle cx={x} cy={350} r={90} fill="#ffb24a" opacity={0.2 + 0.05 * Math.sin(t * 2 + i)} />
      </g>
    ))}
    <Bokeh t={t} n={14} seed={6} color="#ffb24a" area={[0, 600, 1080, 500]} o={0.35} size={50} />
  </g>
);

const s6 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // ресторан: салфетка, официант поднимает колпак
  const lift = kf(now, [[ph(tl, 4, 'start') + 0.35, 0], [ph(tl, 4, 'start') + 0.75, 1]], ease.back);
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.25], [1.5, 1.38]])} x={540} y={980}>
          <RestaurantBg t={now} />
          <Gena t={t} x={540} y={1740} s={1.1} costume="suit" pose={[[0, 'napkin'], [0.5, 'fork']]} emo={[[0, 'pleased'], [0.55, 'surprised'], [0.9, 'pleased']]}
            extra={{ body: <Napkin /> }} lookY={0.4} lookX={0.3} />
          <rect x={-200} y={1330} width={1500} height={700} fill="#f6efe2" stroke={P.ink} strokeWidth={8} />
          <ellipse cx={540} cy={1400} rx={230} ry={48} fill="#fff" stroke={P.ink} strokeWidth={7} />
          <g transform="translate(540 1390)">
            <path d="M -150 0 C -100 -60 80 -60 150 0 C 100 30 -90 30 -150 0 Z" fill="#ff9e6b" stroke={P.ink} strokeWidth={6} />
            <path d="M 150 0 L 200 -40 L 200 40 Z" fill="#ff9e6b" stroke={P.ink} strokeWidth={6} />
            <circle cx={-100} cy={-6} r={8} fill={P.ink} />
          </g>
          <g transform={`translate(${540 + lift * 260} ${1390 - lift * 420}) rotate(${lift * 30})`}>
            <path d="M -190 0 C -190 -170 190 -170 190 0 Z" fill="#d8dde3" stroke={P.ink} strokeWidth={7} />
            <circle cx={0} cy={-150} r={18} fill="#d8dde3" stroke={P.ink} strokeWidth={6} />
            <path d="M -120 -60 Q -60 -120 0 -126" stroke="#fff" strokeWidth={10} fill="none" opacity={0.7} strokeLinecap="round" />
          </g>
          <BigPaw x={kf(t, [[0, 1200], [0.3, 960]])} y={kf(t, [[0, 1500], [0.3, 1320]]) - lift * 380} rot={-150} sleeve="#fff" />
          <Candle x={180} y={1360} t={now} />
          <Candle x={900} y={1360} t={now + 1} />
        </Cam>
      </Frame>
      <Grade warm={1} vignette={0.6} glow={{ x: 540, y: 900, r: 700, c: '#ffb24a', o: 0.35 }} />
    </>
  );
};

const s7: Shot['render'] = (t, _d, now) => (
  // крупно в камеру: «Ты вообще помнишь…»
  <>
    <Frame>
      <Cam t={t} z={kf(t, [[0, 2.05], [2.9, 2.3]])} x={540} y={kf(t, [[0, 1010], [2.9, 990]])}>
        <RestaurantBg t={now} blur={6} />
        <Gena t={t} x={540} y={1760} s={1.1} costume="suit" pose={[[0, 'fork'], [0.4, 'explain']]} emo={[[0, 'suspicious'], [1.4, 'sarcastic']]} talk now={now}
          extra={{ body: <Napkin /> }} headTurn={kf(t, [[0, 0.2], [1, -0.05]])} />
      </Cam>
    </Frame>
    <Grade warm={1} vignette={0.65} glow={{ x: 760, y: 700, r: 600, c: '#ffb24a', o: 0.35 }} />
  </>
);

const POSTCARDS: { sky: [string, string]; ground: string; title: string; kind: 'mount' | 'sea' | 'city' }[] = [
  { sky: ['#7fc8ff', '#e8f6ff'], ground: '#3f7d5a', title: 'Альпы', kind: 'mount' },
  { sky: ['#ff9a6b', '#ffe0a8'], ground: '#1d7fa6', title: 'Океан', kind: 'sea' },
  { sky: ['#1b1d4a', '#5b3b8c'], ground: '#151530', title: 'Токио', kind: 'city' },
];

const s8 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // мечты блогера: открытки перелистываются, последняя сгорает в таймлайн
  const per = (d - 0.2) / 3;
  const i = Math.min(2, Math.floor(t / per));
  const lt0 = t - i * per;
  const burn = i === 2 ? kf(t, [[d - 0.45, 0], [d, 1]]) : 0;
  return (
    <>
      <Frame bg="#1a1410">
        <Cam t={t} z={1} x={540} y={960}>
          <rect x={-200} y={-200} width={1500} height={2400} fill="#2a211a" />
          {POSTCARDS.slice(0, i + 1).map((c, k) => {
            const age = k === i ? lt0 : 9;
            const fly = k === i ? ease.back(age / 0.3) : 1;
            const rot = (k - 1) * 6 + (1 - fly) * 30;
            return (
              <g key={k} transform={`translate(${540 + (1 - fly) * 700} ${980}) rotate(${rot}) scale(${0.9 + fly * 0.1})`}>
                <rect x={-400} y={-560} width={800} height={1060} rx={16} fill="#fbf7ef" stroke="#111" strokeWidth={6} />
                <defs>
                  <LinGrad id={`pc${k}`} stops={[[0, c.sky[0]], [1, c.sky[1]]]} />
                  <clipPath id={`pcc${k}`}>
                    <rect x={-360} y={-520} width={720} height={860} rx={8} />
                  </clipPath>
                </defs>
                <g clipPath={`url(#pcc${k})`}>
                  <rect x={-360} y={-520} width={720} height={860} fill={`url(#pc${k})`} />
                  {c.kind === 'mount' && (
                    <>
                      <path d="M -360 200 L -150 -220 L 0 40 L 150 -300 L 360 160 L 360 340 L -360 340 Z" fill="#6b7f99" />
                      <path d="M -150 -220 L -100 -120 L -190 -140 Z M 150 -300 L 210 -170 L 100 -190 Z" fill="#fff" />
                      <rect x={-360} y={200} width={720} height={140} fill={c.ground} />
                    </>
                  )}
                  {c.kind === 'sea' && (
                    <>
                      <circle cx={0} cy={60} r={170} fill="#fff3c4" />
                      <rect x={-360} y={80} width={720} height={260} fill={c.ground} />
                      <Water t={now} y={80} h={260} x={-360} w={720} deep="#0f5f85" light="#3fb3d8" />
                    </>
                  )}
                  {c.kind === 'city' && (
                    <>
                      <g transform="translate(-700 0)">
                        <City y={340} c="#0d0d22" win="#ff6ad5" night={0.9} seed={8} x0={340} x1={1060} />
                      </g>
                      <circle cx={200} cy={-300} r={60} fill="#fff6d0" />
                    </>
                  )}
                </g>
                <text x={0} y={440} fontFamily="Montserrat" fontWeight={800} fontSize={64} textAnchor="middle" fill="#111">
                  {c.title}
                </text>
              </g>
            );
          })}
          {burn > 0 && (
            <g>
              <circle cx={540} cy={980} r={burn * 1300} fill="#ff7a1a" opacity={0.9} />
              <circle cx={540} cy={980} r={burn * 1250} fill="#0b0c10" />
            </g>
          )}
        </Cam>
      </Frame>
      <Grade warm={0.5} vignette={0.6} />
    </>
  );
};

const s9: Shot['render'] = (t, d) => {
  // таймлайн: за окном день → ночь, кофе остыл
  const k = t / d;
  const hh = Math.floor(10 + k * 12) % 24;
  return (
    <>
      <Frame bg="#05070c">
        <Cam t={t} z={kf(t, [[0, 1.0], [d, 1.12]])} x={540} y={900}>
          <defs>
            <LinGrad id="sky9" stops={[[0, k < 0.5 ? '#9ed2ff' : '#0c1230'], [1, k < 0.5 ? '#fff3d6' : '#2a2050']]} />
          </defs>
          <rect x={-200} y={-200} width={1500} height={2400} fill="#0c0e14" />
          <rect x={140} y={120} width={800} height={420} fill="url(#sky9)" stroke="#1c1f28" strokeWidth={20} />
          <circle cx={240 + k * 600} cy={420 - Math.sin(k * Math.PI) * 240} r={46} fill={k < 0.5 ? '#fff2b0' : '#e9eefc'} />
          <TimelineUI x={70} y={620} w={940} h={560} t={t} cursorX={0.3 + noise(t, 3) * 0.05} night={k} />
          <Clock x={760} y={600} text={`${String(hh).padStart(2, '0')}:${String(Math.floor((k * 720) % 60)).padStart(2, '0')}`} s={0.7} />
          <rect x={-200} y={1240} width={1500} height={900} fill="#1b1e26" />
          <g transform="translate(860 1420)">
            <path d="M -60 -70 L 60 -70 L 50 60 Q 0 76 -50 60 Z" fill="#e9eefc" stroke="#111" strokeWidth={6} />
            <ellipse cx={0} cy={-70} rx={60} ry={14} fill="#4a3426" />
            <Label x={0} y={10} text="холодный" size={22} c="#6d7486" weight={600} />
          </g>
          <g transform="translate(260 1420)">
            <rect x={-150} y={-40} width={300} height={90} rx={14} fill="#2b2f3a" />
            {Array.from({ length: 18 }, (_, i) => (
              <rect key={i} x={-136 + (i % 9) * 31} y={-28 + Math.floor(i / 9) * 38} width={24} height={28} rx={4} fill="#3e4452" />
            ))}
          </g>
        </Cam>
      </Frame>
      <Grade vignette={0.8} warm={-1} glow={{ x: 540, y: 900, r: 700, c: '#3a6dff', o: 0.3 }} />
    </>
  );
};

const s10 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // шезлонг: отправляет видео одним касанием
  const sent = wordAt(tl, 8, 'сервис');
  const pulse = kf(now, [[sent - 0.1, 0], [sent + 0.1, 1], [sent + 0.5, 0]]);
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.3], [2, 1.42]])} x={540} y={980}>
          <PoolBg t={now} />
          <Gena t={t} x={540} y={1750} s={1.15} costume="robe" pose={[[0, 'tap'], [sent - (now - t) + 0.5, 'crossArms']]}
            emo={[[0, 'confident'], [1.2, 'pleased']]} hands={{ l: 'phone' }} extra={{ head: <Sunglasses lift={60} /> }} lookY={0.5} />
          <Deck />
          {pulse > 0 && (
            <g transform="translate(400 1180)">
              <circle r={60 + pulse * 140} fill="none" stroke="#fff" strokeWidth={10} opacity={1 - pulse * 0.6} />
              <Label x={0} y={-220 * pulse} text="➤" size={90} c="#fff" o={pulse} />
            </g>
          )}
        </Cam>
      </Frame>
      <Grade warm={1} vignette={0.45} glow={{ x: 860, y: 260, r: 900, c: '#fff1b8', o: 0.45 }} />
    </>
  );
};

export function ServiceApp({ tl, now, p, t, title = 'Новый ролик' }: { tl: Timeline; now: number; p: number; t: number; title?: string }) {
  // обобщённый интерфейс сервиса (заглушка до получения реальной записи экрана)
  const items: [string, string][] = [['монтаж', 'Монтаж'], ['субтитры', 'Субтитры'], ['вставки', 'Вставки']];
  const start = tl.phrases[p]!.start;
  const prog = kf(now, [[start - 0.3, 0.15], [wordAt(tl, p, items[0]![0]) - 0.05, 1]]);
  return (
    <g transform="translate(540 930)">
      <rect x={-330} y={-640} width={660} height={1290} rx={70} fill="#0e0f13" stroke="#2a2d36" strokeWidth={10} />
      <rect x={-300} y={-610} width={600} height={1230} rx={48} fill="#f6f4f0" />
      <rect x={-70} y={-596} width={140} height={30} rx={15} fill="#0e0f13" />
      <Label x={-250} y={-480} text={title} size={44} c="#111" anchor="start" />
      <g transform="translate(0 -250)">
        <rect x={-250} y={-170} width={500} height={330} rx={26} fill="#1d2330" />
        <defs>
          <LinGrad id="thumb" stops={[[0, '#2f9ed8'], [1, '#fff1c9']]} />
        </defs>
        <rect x={-250} y={-170} width={500} height={330} rx={26} fill="url(#thumb)" opacity={0.9} />
        <circle r={58} fill="rgba(0,0,0,0.45)" />
        <path d="M -18 -30 L 32 0 L -18 30 Z" fill="#fff" />
        <rect x={-250} y={190} width={500} height={18} rx={9} fill="#e3dfd8" />
        <rect x={-250} y={190} width={500 * prog} height={18} rx={9} fill="#C8232C" />
        <Label x={250} y={250} text={prog < 1 ? `${Math.round(prog * 100)} %` : 'Готово'} size={34} c="#555" anchor="end" weight={600} />
      </g>
      {items.map(([w, label], i) => {
        const tw = wordAt(tl, p, w);
        const k = ease.back(kf(now, [[tw - 0.05, 0], [tw + 0.2, 1]], ease.lin));
        return (
          <g key={w} transform={`translate(-250 ${60 + i * 150})`} opacity={0.35 + 0.65 * Math.min(1, k)}>
            <rect width={500} height={120} rx={28} fill="#fff" stroke="#e3dfd8" strokeWidth={4} />
            <Label x={40} y={78} text={label} size={46} c="#111" anchor="start" />
            <g transform={`translate(430 60) scale(${0.4 + 0.6 * k})`}>
              <circle r={40} fill={k > 0.5 ? '#2fb36b' : '#d9d5ce'} />
              <path d="M -18 2 L -4 16 L 20 -14" stroke="#fff" strokeWidth={10} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          </g>
        );
      })}
      <g transform={`translate(0 ${560}) scale(${0.95 + 0.05 * Math.sin(t * 6)})`}>
        <rect x={-200} y={-46} width={400} height={92} rx={46} fill="#111" />
        <Label x={0} y={16} text="Опубликовать" size={38} c="#fff" weight={800} />
      </g>
    </g>
  );
}

const s11 = (tl: Timeline): Shot['render'] => (t, _d, now) => (
  <>
    <Frame bg="#f2b55f">
      <defs>
        <RadGrad id="ui11" stops={[[0, '#ffe7b8'], [1, '#e7934a']]} />
      </defs>
      <rect x={0} y={0} width={1080} height={1920} fill="url(#ui11)" />
      <Bokeh t={now} n={10} seed={11} color="#fff" o={0.2} />
      <Cam t={t} z={kf(t, [[0, 0.78], [2.8, 0.84]])} x={540} y={880} hand={0.5}>
        <ServiceApp tl={tl} now={now} p={9} t={t} />
      </Cam>
    </Frame>
    <Grade vignette={0.35} />
  </>
);

const s12 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // пинцет и субтитр: двигает на 3 пикселя, бросает и прыгает в бассейн
  const px = wordAt(tl, 11, 'пиксел');
  const tp = now - px;
  const jump = kf(t, [[d - 0.55, 0], [d - 0.35, -0.08], [d, 1]], ease.in);
  const nudge = Math.min(3, Math.max(0, Math.floor((now - wordAt(tl, 11, 'двига')) * 4))) * 4;
  const throwK = kf(tp, [[0.1, 0], [0.5, 1]]);
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.5], [d - 0.6, 1.3]])} x={560} y={kf(t, [[0, 760], [d, 860]])}>
          <PoolBg t={now} />
          <g transform={`translate(${430 + nudge} 430)`}>
            <rect x={-170} y={-70} width={460} height={130} rx={18} fill="rgba(0,0,0,0.75)" />
            <text x={60} y={22} fontFamily="Montserrat" fontWeight={800} fontSize={62} fill="#fff" textAnchor="middle">
              СУБТИТРЫ
            </text>
            <path d="M -190 -90 L -190 90 M 310 -90 L 310 90" stroke="#ff4d4d" strokeWidth={4} strokeDasharray="10 8" />
          </g>
          <Label x={490} y={330} text={`+${nudge / 4} px`} size={40} c="#ff4d4d" o={nudge ? 1 : 0} />
          <Gena t={t} x={kf(t, [[0, 620]])} y={1720 - jump * 1100} s={1.2} costume="robe" pose={[[0, 'tweezers'], [tp > -9 ? d - 0.9 : 99, 'armsUp']]} squash={kf(t, [[d - 0.7, 0], [d - 0.5, 0.18], [d - 0.4, -0.1], [d - 0.3, 0]])}
            emo={[[0, 'thoughtful'], [Math.max(0.1, px - (now - t) - 0.3), 'annoyed'], [d - 0.9, 'confident']]}
            extra={{ uprightR: throwK < 0.05 ? <g transform="translate(0 -40) rotate(-20)"><path d="M 0 0 L -8 -140 M 0 0 L 8 -140" stroke="#bfc6cf" strokeWidth={10} strokeLinecap="round" /></g> : null, head: <Sunglasses lift={60} /> }} lookX={-0.6} lookY={-0.6} headTurn={-0.3} />
          <g opacity={1 - jump}><Deck /></g>
          {throwK > 0.05 && throwK < 1 && (
            <g transform={`translate(${800 + throwK * 500} ${1100 - Math.sin(throwK * Math.PI) * 500}) rotate(${throwK * 720})`}>
              <path d="M 0 0 L -8 -140 M 0 0 L 8 -140" stroke="#bfc6cf" strokeWidth={10} strokeLinecap="round" />
            </g>
          )}
        </Cam>
      </Frame>
      <Grade warm={1} vignette={0.45} glow={{ x: 860, y: 260, r: 900, c: '#fff1b8', o: 0.45 }} />
    </>
  );
};

const s13 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // всплеск → выныривает, подмигивает, плашка «Сервис»
  const up = kf(t, [[0.3, 0], [0.75, 1]], ease.back);
  const cta = ph(tl, 12);
  const bub = ease.back(kf(now, [[wordAt(tl, 12, 'сервис') - 0.1, 0], [wordAt(tl, 12, 'сервис') + 0.25, 1]], ease.lin));
  const wink = kf(t, [[d - 0.9, 0], [d - 0.78, 1], [d - 0.45, 1], [d - 0.3, 0]]);
  void cta;
  return (
    <>
      <Frame>
        <Cam t={t} z={kf(t, [[0, 1.2], [0.6, 1.5], [d, 1.62]])} x={540} y={kf(t, [[0, 1250], [0.8, 1080]])} shake={kf(t, [[0, 1], [0.4, 0]])}>
          <PoolBg t={now} />
          <g>
            <defs>
              <clipPath id="above">
                <rect x={-600} y={-400} width={2400} height={1250 + 400 + 20} />
              </clipPath>
            </defs>
            <g clipPath="url(#above)">
              <Gena t={t} x={540} y={1760 + 800 * (1 - up)} s={1.15} costume="wet" pose={[[0, 'armsUp'], [0.8, 'thumb']]} emo={[[0, 'surprised'], [0.8, 'confident'], [1.5, 'sarcastic']]} talk now={now}
                face={{ lidL: wink }} extra={{ head: <g>{Array.from({ length: 6 }, (_, i) => <ellipse key={i} cx={-120 + i * 48} cy={-760 + (i % 2) * 30 + ((t * 120 + i * 40) % 160)} rx={8} ry={13} fill="#bfefff" />)}</g> }} />
            </g>
          </g>
          <Splash x={540} y={1260} a={t} s={1.4} />
          <rect x={-600} y={1250} width={2400} height={12} fill="#e8fbff" opacity={0.6} />
        </Cam>
        <CommentBubble x={540} y={380} k={bub} s={0.95} />
      </Frame>
      <Grade warm={1} vignette={0.45} glow={{ x: 860, y: 260, r: 900, c: '#fff1b8', o: 0.45 }} />
    </>
  );
};

export const R1: ReelDef = {
  accent: ['сервис'],
  cover: { at: 1.9, title: ['ПОКА ТЫ', 'МОНТИРУЕШЬ…'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: 1.1, tr: 'whip', render: s2(tl), cap: 'low' },
    { at: ph(tl, 1) - 0.08, tr: 'whip', render: s3, cap: 'low' },
    { at: ph(tl, 2) - 0.05, tr: 'smash', render: s4, cap: 'low' },
    { at: ph(tl, 3) - 0.05, tr: 'whip', render: s5, cap: 'low' },
    { at: ph(tl, 4) - 0.05, tr: 'smash', render: s6(tl), cap: 'low' },
    { at: ph(tl, 5) - 0.15, tr: 'zoom', render: s7, cap: 'low' },
    { at: ph(tl, 6) - 0.1, tr: 'flash', render: s8(tl), cap: 'high' },
    { at: ph(tl, 7) + 0.25, tr: 'cut', render: s9, cap: 'high' },
    { at: ph(tl, 8) - 0.2, tr: 'whip', render: s10(tl), cap: 'low' },
    { at: ph(tl, 9) - 0.1, tr: 'zoom', render: s11(tl), cap: 'high' },
    { at: ph(tl, 10) - 0.1, tr: 'whip', render: s12(tl), cap: 'low' },
    { at: ph(tl, 11, 'end') + 0.45, tr: 'smash', render: s13(tl), cap: 'low' },
  ],
};

export const useR1 = useTL;
