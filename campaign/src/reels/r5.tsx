import React from 'react';
import { appear, Bokeh, BowTie, Cam, clamp, ease, Frame, Gena, Grade, kf, ln, lt, noise, ph, Phone, Speedlines, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { Bouquet, Cobweb, Laptop, Rain, ServicePhone, Tombstone, Trend, uiPath, Viewfinder } from '../props2.js';
import { CommentBubble, Label, LinGrad, Rays, TimelineUI, wordAt } from '../scenes.js';

function Street({ t }: { t: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="r5sky" stops={[[0, '#ff8f6b'], [0.6, '#ffcf87'], [1, '#ffe9bd']]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={2300} fill="url(#r5sky)" />
      <circle cx={820} cy={520} r={150} fill="#fff2c9" />
      {[[-300, 700, 300], [40, 860, 260], [330, 620, 280], [640, 800, 300], [970, 660, 330]].map(([x, y, w], i) => (
        <g key={i}>
          <rect x={x} y={y} width={w} height={1200} fill={['#c4614f', '#a94f55', '#8d4660', '#b85a4c', '#9b4a5a'][i]} />
          {Array.from({ length: 12 }, (_, k) => <rect key={k} x={x! + 34 + (k % 3) * (w! / 3.3)} y={y! + 50 + Math.floor(k / 3) * 150} width={44} height={74} rx={5} fill="#ffe3a0" opacity={(k * 7 + i) % 4 ? 0.75 : 0.2} />)}
        </g>
      ))}
      <rect x={-600} y={1560} width={2400} height={1100} fill="#6a4a5e" />
      <rect x={-600} y={1540} width={2400} height={40} fill="#e6c7a6" />
      <Bokeh t={t} n={10} seed={51} area={[-200, 100, 1500, 900]} o={0.2} />
    </g>
  );
}

function Cemetery({ t }: { t: number }) {
  return (
    <g>
      <defs>
        <LinGrad id="r5cem" stops={[[0, '#3f4a5c'], [0.7, '#7e8a98'], [1, '#a4adb5']]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={2300} fill="url(#r5cem)" />
      {[0, 1, 2].map((i) => <ellipse key={i} cx={(i * 620 + t * 26) % 1900 - 300} cy={200 + i * 120} rx={320} ry={80} fill="#5a6678" opacity={0.6} />)}
      {[-60, 1080].map((x, i) => (
        <g key={x} transform={`translate(${x} 1420) scale(${i ? -1 : 1} 1)`} stroke="#2a2f38" strokeWidth={26} fill="none" strokeLinecap="round">
          <path d="M 0 0 Q 10 -300 60 -520 M 24 -240 Q 120 -320 160 -440 M 40 -380 Q -40 -470 -50 -580" />
          <path d="M 60 -520 q 40 -80 110 -110 M 60 -520 q -20 -80 0 -150" strokeWidth={14} />
        </g>
      ))}
      <path d="M -600 1340 Q 200 1240 540 1300 T 1800 1310 L 1800 2700 L -600 2700 Z" fill="#54654c" />
      {[[180, 1330, 0.3], [900, 1310, 0.26], [1010, 1350, 0.34]].map(([x, y, s], i) => (
        <path key={i} transform={`translate(${x} ${y}) scale(${s})`} d="M -210 0 L -210 -400 Q -210 -560 0 -560 Q 210 -560 210 -400 L 210 0 Z" fill="#6d7580" {...ln} />
      ))}
      <path d="M -600 1520 Q 540 1440 1800 1540 L 1800 2700 L -600 2700 Z" fill="#46563f" />
    </g>
  );
}

const blackSuit = { jacket: '#15161a', jacketLapel: '#2a2c33', trousers: '#15161a', shoes: '#0b0b0d' };

// ------------------------------------------------------------------ планы

const s1: Shot['render'] = (t, _d, now) => {
  // хук: тренд выпрыгивает из телефона прямо в лицо
  const j = ease.back(kf(t, [[0.12, 0], [0.55, 1]], ease.lin));
  return (
    <>
      <Frame bg="#33131a">
        <Cam t={t} z={kf(t, [[0, 1.75], [0.5, 1.28], [2, 1.36]])} x={540} y={1040} shake={kf(t, [[0.12, 1], [0.5, 0]])}>
          <Street t={now} />
          <Gena t={t} x={330} y={1800} s={1.08} costume="turtleneck" pose={[[0, 'stand'], [0.12, 'shrug']]} emo={[[0, 'neutral'], [0.12, 'surprised'], [0.9, 'pleased']]} talk now={now} headTurn={0.45} lookX={0.9} lookY={kf(t, [[0, 0.6], [0.4, -0.1]])} squash={kf(t, [[0.12, 0], [0.22, -0.08], [0.5, 0]])} />
          <g transform="translate(775 1500) rotate(4)">
            <rect x={-130} y={-190} width={260} height={430} rx={34} fill="#111" {...ln} />
            <rect x={-112} y={-170} width={224} height={390} rx={20} fill="#ffb35c" />
            <Label x={0} y={70} text="♥" size={120} />
          </g>
          <circle cx={770} cy={1130 - j * 40} r={260 * j} fill="#ffd23f" opacity={0.25} />
          <Trend x={kf(t, [[0.12, 560], [0.5, 765]])} y={1345 - Math.sin(clamp(j) * Math.PI) * 90} s={0.35 + j * 0.65} t={now} stage={1} mouth={0.5 + 0.5 * Math.sin(now * 14)} />
        </Cam>
        <Speedlines t={t} o={kf(t, [[0.1, 0], [0.3, 0.8], [1.0, 0.2]])} c="#ffe27a" />
        <g transform={`translate(540 330) scale(${ease.back(kf(t, [[0.5, 0], [0.8, 1]], ease.lin))}) rotate(-4)`}>
          <rect x={-370} y={-80} width={740} height={140} rx={28} fill="#C8232C" {...ln} />
          <Label x={0} y={26} text="# ТРЕНД ДНЯ" size={90} />
        </g>
      </Frame>
      <Grade warm={0.7} vignette={0.6} />
    </>
  );
};

const s2: Shot['render'] = (t, _d, now) => (
  // быстро снимает: танцуют вместе в видоискателе
  <>
    <Frame bg="#33131a">
      <Cam t={t} z={1.22} x={540} y={1060} r={Math.sin(now * 7) * 1.6}>
        <Street t={now} />
        <Trend x={800} y={1500} s={0.95} t={now} stage={1} />
        <Gena t={t} x={360} y={1800 - Math.abs(Math.sin(now * 7)) * 40} s={1.05} costume="turtleneck" pose={[[0, 'welcome'], [0.3, 'explain'], [0.6, 'shrug'], [0.9, 'welcome']]} emo="pleased" talk now={now} rot={Math.sin(now * 7) * 5} />
      </Cam>
      <Viewfinder t={now} sec="00:15" />
    </Frame>
    <Grade warm={0.6} vignette={0.5} />
  </>
);

function EditorDen({ t, now, emo, pose }: { t: number; now: number; emo: 'tired' | 'asleep' | 'pleased'; pose: 'computer' | 'sit' }) {
  return (
    <g>
      <rect x={-600} y={-600} width={2400} height={3200} fill="#232a3f" />
      <rect x={120} y={360} width={360} height={300} fill="#0f1626" stroke="#3b4666" strokeWidth={14} />
      <circle cx={390} cy={440} r={34} fill="#f3ecd2" />
      {['v1', 'v2', 'v9', 'финал_3'].map((s, i) => (
        <g key={s} transform={`translate(${600 + (i % 2) * 200} ${330 + Math.floor(i / 2) * 190}) rotate(${(i % 3 - 1) * 5})`}>
          <rect width={170} height={150} fill={['#ffe36e', '#ffb3c7', '#b8f0c8', '#bde3ff'][i]} />
          <Label x={85} y={90} text={s} size={38} c="#333" weight={700} />
        </g>
      ))}
      <Gena t={t} who="employee" x={540} y={1760} s={1.05} pose={pose} emo={emo} uid="ed" lookY={0.5} blink={emo === 'asleep' ? 1 : undefined} />
      <rect x={-600} y={1400} width={2400} height={60} fill="#58627e" {...ln} />
      <rect x={-600} y={1456} width={2400} height={1100} fill="#39425a" />
      <g transform="translate(700 1170)"><TimelineUI x={0} y={0} w={380} h={230} t={now} cursorX={0.12} night={0} /></g>
    </g>
  );
}

const s3 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // «отправил монтажёру»: видео прилетает на стол, монтажёр зевает
  const fly = kf(t, [[0, 0], [0.45, 1]], ease.in);
  const said = now > ph(tl, 1, 'end') + 0.05;
  return (
    <>
      <Frame bg="#151a29">
        <Cam t={t} z={kf(t, [[0, 1.2], [2.2, 1.32]])} x={540} y={1060} shake={kf(t, [[0.42, 0.9], [0.65, 0]])}>
          <EditorDen t={t} now={now} emo={said ? 'tired' : 'pleased'} pose="computer" />
          <g transform={`translate(${-250 + fly * 560} ${500 + fly * 800}) rotate(${fly * 380 - 12}) scale(1.05)`}>
            <rect x={-90} y={-120} width={180} height={240} rx={18} fill="#ff7a1a" {...ln} />
            <path d="M -30 -46 L 46 0 L -30 46 Z" fill="#fff" />
          </g>
        </Cam>
        {said && (
          <g transform={`translate(560 430) scale(${ease.back(appear(now, ph(tl, 1, 'end') + 0.05, 0.25, ease.lin))})`}>
            <path d="M -330 -90 L 330 -90 Q 360 -90 360 -60 L 360 60 Q 360 90 330 90 L 90 90 L 40 150 L 10 90 L -330 90 Q -360 90 -360 60 L -360 -60 Q -360 -90 -330 -90 Z" fill="#fff" {...ln} />
            <Label x={0} y={26} text="Скоро сделаю" size={78} c="#1b1e26" />
          </g>
        )}
      </Frame>
      <Grade vignette={0.65} warm={-0.5} />
    </>
  );
};

const s4: Shot['render'] = (t, _d, now) => (
  // ждёт: притопывает, паутина, стрелки
  <>
    <Frame bg="#33131a">
      <Cam t={t} z={1.5} x={540} y={1070}>
        <Street t={now} />
        <g transform="translate(775 700) scale(0.75)">
          <circle r={130} fill="#fff" {...ln} />
          <path d="M 0 0 L 0 -90" {...ln} transform={`rotate(${t * 900})`} />
          <path d="M 0 0 L 56 0" {...ln} transform={`rotate(${t * 110})`} />
        </g>
        <Gena t={t} x={440} y={1800} s={1.1} costume="turtleneck" pose="crossArms" emo="annoyed" talk now={now} lookX={0.8} headTurn={0.35} poseFix={{ headTilt: Math.sin(t * 12) * 2 }} extra={{ head: <Cobweb x={-130} y={-950} s={0.7} o={appear(t, 0.2, 0.4)} /> }} />
      </Cam>
    </Frame>
    <Grade warm={0.4} vignette={0.65} />
  </>
);

const s5 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // жизнь тренда: родился → вырос → умер
  const grow = wordAt(tl, 4, 'вырасти') - 0.05;
  const die = wordAt(tl, 4, 'умереть') - 0.05;
  const st = now < grow ? 0 : now < die ? 1 : 2;
  const since = now - (st === 0 ? now - t : st === 1 ? grow : die);
  const pop = ease.back(kf(since, [[0, 0.55], [0.22, 1]], ease.lin));
  const fall = st === 2 ? kf(since, [[0.35, 0], [0.7, 1]], ease.in) : 0;
  const bg = ['#ffd9e6', '#5b2bd6', '#8c8f96'][st]!;
  return (
    <>
      <Frame bg={bg}>
        <Cam t={t} z={kf(since, [[0, 1.08], [1, 1.2]])} x={540} y={1130} shake={kf(since, [[0, 0.7], [0.2, 0]])}>
          <rect x={-600} y={-600} width={2400} height={3200} fill={bg} />
          {st === 1 && <><Rays x={300} y={-100} angle={14} n={6} c="#ff6fd0" o={0.5} /><Rays x={900} y={-100} angle={-18} n={6} c="#5be3ff" o={0.5} /></>}
          <ellipse cx={540} cy={1330} rx={430} ry={70} fill="#000" opacity={0.18} />
          <g transform={`translate(540 1320) rotate(${fall * 88}) scale(${pop})`}>
            <Trend x={0} y={0} s={st === 0 ? 1.15 : st === 1 ? 2.2 : 1.6} t={now} stage={st as 0 | 1 | 2} gray={fall} />
          </g>
          {st === 0 && (
            <g transform="translate(540 1330)">
              <path d="M -270 -130 L 270 -130 L 220 70 Q 0 130 -220 70 Z" fill="#fff" {...ln} />
              <path d="M -250 90 Q 0 190 250 90" fill="none" {...ln} />
              <Label x={0} y={18} text="ТРЕНД, 0 дней" size={56} c="#d24a7e" />
            </g>
          )}
        </Cam>
        {st === 1 && <Speedlines t={t} o={0.5} />}
      </Frame>
      <Grade vignette={0.5} />
    </>
  );
};

const s6: Shot['render'] = (t, d, now) => {
  // похороны; монтажёр прибегает с готовым видео
  const come = kf(t, [[1.35, 0], [2.0, 1]], ease.out);
  return (
    <>
      <Frame bg="#3f4a5c">
        <Cam t={t} z={kf(t, [[0, 1.28], [1.2, 1.06], [d, 1.1]])} x={kf(t, [[0, 640], [1.2, 540]])} y={kf(t, [[0, 1160], [1.2, 1060]])} shake={kf(t, [[1.95, 0.7], [2.2, 0]])}>
          <Cemetery t={now} />
          <Tombstone x={680} y={1440} s={0.98} t={now} />
          <Gena t={t} x={210} y={1800} s={0.88} costume="tux" specFix={blackSuit} pose="holdCup" emo={[[0, 'tired'], [1.6, 'annoyed']]} headTurn={kf(t, [[1.6, 0.3], [1.9, 0.75]])} lookX={0.8} lookY={kf(t, [[0, 0.5], [1.6, 0]])} extra={{ body: <BowTie />, uprightR: <Bouquet /> }} />
          <Gena t={t} who="employee" x={1500 - come * 640} y={1800 - Math.abs(Math.sin(t * 14)) * 30 * (1 - come)} s={0.95} flip pose={[[0, 'run'], [2.0, 'present']]} emo="pleased" uid="ed2" extra={{ uprightR: <g transform="translate(0 -40) scale(-1 1)"><Laptop s={0.62} label="ГОТОВО!" /></g> }} mouth={come >= 1 ? 0.5 : 0} />
        </Cam>
        <Rain t={now} o={0.45} />
      </Frame>
      <Grade vignette={0.7} warm={-0.6} />
    </>
  );
};

const s7: Shot['render'] = (t, d, now) => (
  // «Спасибо, блять, очень вовремя» — каменное лицо
  <>
    <Frame bg="#3f4a5c">
      <Cam t={t} z={kf(t, [[0, 1.8], [d, 2.1]])} x={500} y={1080} hand={0.4}>
        <Cemetery t={now} />
        <Tombstone x={860} y={1480} s={0.8} t={now} />
        <Gena t={t} x={470} y={1800} s={1.1} costume="tux" specFix={blackSuit} pose="holdCup" emo={[[0, 'annoyed'], [0.5, 'sarcastic'], [d - 1.1, 'annoyed']]} talk now={now} headTurn={kf(t, [[0, 0.5], [0.4, 0]])} lookX={kf(t, [[0, 0.8], [0.4, 0], [d - 1.0, 0], [d - 0.8, 0.9]])} extra={{ body: <BowTie />, uprightR: <Bouquet /> }} brow={0.2} />
      </Cam>
      <Rain t={now} o={0.4} />
    </Frame>
    <Grade vignette={0.75} warm={-0.6} />
  </>
);

const s7b: Shot['render'] = (t, _d, now) => (
  // реакция монтажёра: улыбка сползает, букет ему в лапы
  <>
    <Frame bg="#3f4a5c">
      <Cam t={t} z={1.6} x={560} y={1080}>
        <Cemetery t={now} />
        <Gena t={t} who="employee" x={560} y={1800} s={1.08} pose="holdCup" emo={[[0, 'pleased'], [0.35, 'scared']]} uid="ed3" lookX={-0.7} headTurn={-0.3} extra={{ uprightR: <g transform="translate(0 -30)"><Laptop s={0.6} label="ГОТОВО!" /></g>, body: t > 0.45 ? <g transform={`translate(-70 ${-560}) rotate(-20) scale(1.3)`}><Bouquet /></g> : undefined }} squash={kf(t, [[0.42, 0], [0.5, 0.08], [0.7, 0]])} />
      </Cam>
      <Rain t={now} o={0.4} />
    </Frame>
    <Grade vignette={0.7} warm={-0.6} />
  </>
);

const s8: Shot['render'] = (t, d) => {
  const ui = uiPath('done-r5', d);
  return (
    <>
      <Frame bg="#0B131D">
        <Street t={t} />
        <rect width={1080} height={1920} fill="#07101a" opacity={0.72} />
        <Cam t={t} z={kf(t, [[0, 1], [d * 0.7, 1.01], [d, 1.05]])} x={540} y={960} hand={0.6}>
          <ServicePhone t={t} {...ui} x={kf(t, [[0, 1400], [0.35, 540]], ease.out)} y={750} s={1.02} rot={kf(t, [[0, 18], [0.45, 0]], ease.back)} />
        </Cam>
      </Frame>
      <Grade vignette={0.25} />
    </>
  );
};

const s9: Shot['render'] = (t, _d, now) => (
  // новый тренд — успели
  <>
    <Frame bg="#33131a">
      <Cam t={t} z={1.18} x={540} y={1060} r={Math.sin(now * 7) * 1.4}>
        <Street t={now} />
        <Trend x={800} y={1640} s={1.05} t={now} stage={1} />
        <Gena t={t} x={350} y={1800 - Math.abs(Math.sin(now * 7)) * 36} s={1.05} costume="suit" pose={[[0, 'present'], [0.6, 'welcome']]} emo="pleased" rot={Math.sin(now * 7) * 4} extra={{ uprightL: <Phone screen="#0B131D"><path d="M -10 -14 L 14 0 L -10 14 Z" fill="#C8EE6E" /></Phone> }} />
      </Cam>
    </Frame>
    <Grade warm={0.7} vignette={0.5} />
  </>
);

const s10 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 7, 'сервис');
  const bub = ease.back(kf(now, [[sw - 0.1, 0], [sw + 0.25, 1]], ease.lin));
  const ghost = kf(t, [[d - 1.5, 0], [d - 0.4, 1]]);
  return (
    <>
      <Frame bg="#3f4a5c">
        <Cam t={t} z={kf(t, [[0, 1.36], [d, 1.46]])} x={520} y={1030}>
          <Cemetery t={now} />
          <Tombstone x={800} y={1450} s={0.72} t={now} />
          <g opacity={0.75 * (ghost > 0 ? 1 : 0)}><Trend x={800 + noise(now, 3) * 30} y={1080 - ghost * 160} s={0.5 + ghost * 0.12} t={now * 0.6} stage={0} gray={1} /></g>
          <Gena t={t} x={400} y={1800} s={1.02} costume="tux" specFix={blackSuit} pose={[[0, 'holdCup'], [ph(tl, 8) - ph(tl, 7), 'thumb']]} emo={[[0, 'confident'], [1.0, 'sarcastic']]} talk now={now} face={{ lidL: kf(t, [[d - 1.3, 0], [d - 1.15, 1], [d - 0.8, 1], [d - 0.65, 0]]) }} extra={{ body: <BowTie />, uprightR: t < ph(tl, 8) - ph(tl, 7) ? <Bouquet /> : undefined }} />
        </Cam>
        <CommentBubble x={540} y={380} k={bub} s={0.95} />
      </Frame>
      <Grade vignette={0.6} warm={0.3} glow={{ x: 300, y: 300, r: 900, c: '#ffe2a8', o: 0.16 }} />
    </>
  );
};

export const R5: ReelDef = {
  accent: ['сервис'],
  cover: { at: 11.0, title: ['ТРЕНД СДОХ', 'НЕ ДОЖДАЛСЯ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 1) - 0.12, tr: 'whip', render: s2, cap: 'low' },
    { at: wordAt(tl, 1, 'отправил') - 0.2, tr: 'whip', render: s3(tl), cap: 'low' },
    { at: ph(tl, 2) - 0.12, tr: 'smash', render: s4, cap: 'low' },
    { at: ph(tl, 3) - 0.1, tr: 'flash', render: s5(tl), cap: 'low' },
    { at: ph(tl, 4, 'end') + 0.2, tr: 'fade', render: s6, cap: 'low' },
    { at: ph(tl, 5) - 0.25, tr: 'smash', render: s7, cap: 'low' },
    { at: ph(tl, 6) - 1.0, tr: 'cut', render: s7b, cap: 'low' },
    { at: ph(tl, 6) - 0.12, tr: 'whip', render: s8, cap: 'low' },
    { at: ph(tl, 7) - 1.45, tr: 'flash', render: s9, cap: 'low' },
    { at: ph(tl, 7) - 0.15, tr: 'whip', render: s10(tl), cap: 'low' },
  ],
};
export const _r5 = { lt };
