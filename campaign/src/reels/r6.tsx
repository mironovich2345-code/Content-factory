import React from 'react';
import { Bokeh, Cam, ease, Frame, Gena, Grade, kf, ln, lt, noise, ph, Speedlines, Sunglasses, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { Beret, Counter, Invoice, Moth, rnd, RoundGlasses, ServicePhone, uiPath, Wallet } from '../props2.js';
import { BigPaw, City, CommentBubble, Label, LinGrad, wordAt } from '../scenes.js';

function Office({ t, sign = 0, plain = false }: { t: number; sign?: number; plain?: boolean }) {
  return (
    <g>
      <defs>
        <LinGrad id="r6wall" stops={[[0, '#2f5a55'], [1, '#1b3835']]} />
        <LinGrad id="r6sky" stops={[[0, '#4c6fb8'], [1, '#ffc28a']]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={2300} fill="url(#r6wall)" />
      <g>
        <clipPath id="r6win"><rect x={-60} y={420} width={1200} height={640} /></clipPath>
        <g clipPath="url(#r6win)">
          <rect x={-60} y={420} width={1200} height={640} fill="url(#r6sky)" />
          <City y={1060} c="#394a70" seed={6} night={0.5} />
        </g>
        <rect x={-60} y={420} width={1200} height={640} fill="none" stroke="#c79a63" strokeWidth={26} />
        <path d="M 340 420 L 340 1060 M 740 420 L 740 1060" stroke="#c79a63" strokeWidth={16} />
      </g>
      {!plain && (
        <g transform={`translate(540 430) rotate(${sign * 13} -300 0)`}>
          <rect x={-360} y={-76} width={720} height={140} rx={14} fill="#E8B93C" {...ln} />
          <Label x={0} y={24} text="БЛОГ-ИМПЕРИЯ" size={80} c="#1b1e26" />
        </g>
      )}
      <rect x={-600} y={1560} width={2400} height={1100} fill="#4a2f22" />
      <rect x={-600} y={1540} width={2400} height={30} fill="#c79a63" />
      <Bokeh t={t} n={8} seed={61} area={[-200, 300, 1500, 700]} o={0.14} />
    </g>
  );
}

function BossDesk({ y = 1390 }: { y?: number }) {
  return (
    <g>
      <rect x={-500} y={y} width={2080} height={64} rx={12} fill="#8E4B26" {...ln} />
      <rect x={-500} y={y + 60} width={2080} height={1000} fill="#6b3218" />
      {[-160, 540, 1240].map((x) => <rect key={x} x={x - 300} y={y + 110} width={600} height={400} rx={10} fill="none" stroke="#c79a63" strokeOpacity={0.5} strokeWidth={8} />)}
    </g>
  );
}

function Chair({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M -250 0 L -270 -700 Q -260 -960 0 -970 Q 260 -960 270 -700 L 250 0 Z" fill="#5E1620" {...ln} />
      <path d="M -200 -40 L -216 -690 Q -206 -900 0 -908 Q 206 -900 216 -690 L 200 -40 Z" fill="#8E2430" />
      {[-110, 0, 110].map((a) => [-760, -600, -440].map((b) => <circle key={`${a}${b}`} cx={a} cy={b} r={13} fill="#E8B93C" {...lt} />))}
    </g>
  );
}

type Crew = 'ed' | 'wr' | 'ds';
const CREW: Record<Crew, { who: string; bill: string; bg: string; name: string }> = {
  ed: { who: 'employee', bill: 'монтаж', bg: '#4C7DF0', name: 'МОНТАЖЁР' },
  wr: { who: 'client', bill: 'сценарий', bg: '#2FB36B', name: 'СЦЕНАРИСТ' },
  ds: { who: 'sales', bill: 'дизайн', bg: '#ff7a1a', name: 'ДИЗАЙНЕР' },
};
function Headphones() {
  return (
    <g>
      <path d="M -112 -860 Q -120 -985 0 -985 Q 120 -985 112 -860" stroke="#222" strokeWidth={18} fill="none" />
      {[-1, 1].map((sd) => <rect key={sd} x={sd * 114 - 22} y={-900} width={44} height={78} rx={18} fill="#C8232C" {...ln} />)}
    </g>
  );
}
const HEAD: Record<Crew, React.ReactNode> = { ed: <Headphones />, wr: null, ds: <Beret c="#7b5bff" /> };

function Member({ m, t, x, y, s, emo, pose, bill = 0, flip, lookX, mouth, uid }: { m: Crew; t: number; x: number; y: number; s: number; emo: React.ComponentProps<typeof Gena>['emo']; pose: React.ComponentProps<typeof Gena>['pose']; bill?: number; flip?: boolean; lookX?: number; mouth?: number; uid: string }) {
  return (
    <Gena t={t} who={CREW[m].who} x={x} y={y} s={s} pose={pose} emo={emo} uid={uid} flip={flip} lookX={lookX} mouth={mouth}
      extra={{ head: HEAD[m], uprightR: bill > 0 ? <g transform={`translate(0 -40) scale(${(flip ? -1 : 1) * bill} ${bill})`}><Invoice who={CREW[m].bill} s={0.7} rot={noise(t * 3, x) * 4} /></g> : undefined }} />
  );
}

// ------------------------------------------------------------------ планы

const s1: Shot['render'] = (t, _d, now) => {
  // хук: кресло босса, дождь из купюр, вывеска срывается
  const sign = ease.elastic(kf(t, [[1.05, 0], [1.7, 1]], ease.lin));
  return (
    <>
      <Frame bg="#14201f">
        <Cam t={t} z={kf(t, [[0, 2.0], [0.4, 1.22], [2, 1.3]])} x={540} y={1040} shake={kf(t, [[1.05, 1], [1.35, 0]])}>
          <Office t={now} sign={sign} />
          <Chair x={540} y={1690} s={1.0} />
          <Gena t={t} x={540} y={1650} s={1.08} costume="suit" pose={[[0, 'lounge'], [0.55, 'welcome'], [1.15, 'shrug']]} emo={[[0, 'confident'], [0.7, 'pleased'], [1.1, 'surprised']]} talk now={now} lookY={kf(t, [[1.05, 0], [1.25, -0.9]])} extra={{ head: <Sunglasses lift={kf(t, [[1.05, 0], [1.2, 74]], ease.back)} /> }} />
          <BossDesk />
          <g transform="translate(300 1356) scale(0.6)">
            <rect x={-190} y={-44} width={380} height={100} rx={12} fill="#E8B93C" {...ln} />
            <Label x={0} y={26} text="ГЛАВНЫЙ" size={62} c="#1b1e26" />
          </g>
          {Array.from({ length: 22 }, (_, i) => {
            const x = i % 2 ? 40 + rnd(i, 1) * 230 : 800 + rnd(i, 1) * 240;
            const y = -100 - rnd(i, 2) * 500 + t * (560 + rnd(i, 3) * 420);
            return <g key={i} transform={`translate(${x} ${y}) rotate(${t * 160 + i * 50})`}><rect x={-62} y={-30} width={124} height={60} rx={6} fill="#7fc48b" {...lt} /><circle r={16} fill="#d7f0da" /></g>;
          })}
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.6} />
    </>
  );
};

const s2 = (tl: Timeline): Shot['render'] => (_t, _d, now) => {
  // три панели: монтажёр, сценарист, дизайнер
  const ks: [Crew, number][] = [['ed', wordAt(tl, 1, 'монтаж')], ['wr', wordAt(tl, 1, 'сценар')], ['ds', wordAt(tl, 1, 'дизайн')]];
  const H3 = 416;
  return (
    <>
      <Frame bg="#14201f">
        <rect width={1080} height={1920} fill="#14201f" />
        {ks.map(([m, at], i) => {
          const k = ease.out(kf(now, [[at - 0.1, 0], [at + 0.16, 1]], ease.lin));
          const lt0 = now - at;
          const off = (1 - k) * 1200 * (i % 2 ? -1 : 1);
          const y0 = 130 + i * (H3 + 14);
          return (
            <g key={m} transform={`translate(${off} ${y0})`}>
              <clipPath id={`pn${m}`}><rect x={0} y={0} width={1080} height={H3} /></clipPath>
              <g clipPath={`url(#pn${m})`}>
                <rect width={1080} height={H3} fill={CREW[m].bg} />
                <g opacity={0.35} transform={`translate(0 ${-y0 + (H3 / 2 - 960) + y0})`}><Speedlines t={now} o={0.7} /></g>
                <Member m={m} t={Math.max(0, lt0)} x={i % 2 ? 800 : 280} y={1010} s={0.92} pose={[[0, 'stand'], [0.12, m === 'ed' ? 'thumb' : m === 'wr' ? 'explain' : 'welcome']]} emo={m === 'ed' ? 'tired' : 'pleased'} uid={`p${m}`} />
              </g>
              <g transform={`translate(${i % 2 ? 310 : 760} ${H3 / 2 + 20}) rotate(-3)`}><Label x={0} y={16} text={CREW[m].name} size={86} stroke="#111" /></g>
              <rect width={1080} height={H3} fill="none" stroke="#111" strokeWidth={10} />
            </g>
          );
        })}
      </Frame>
      <Grade vignette={0.35} />
    </>
  );
};

const s3 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  // напротив сидит команда; «расходы» — счета; «ни одного клиента» — ноль
  const bill = ease.back(kf(now, [[wordAt(tl, 2, 'расход') - 0.08, 0], [wordAt(tl, 2, 'расход') + 0.2, 1]], ease.lin));
  const z0 = wordAt(tl, 2, 'одного') - 0.15;
  const zero = ease.back(kf(now, [[z0, 0], [z0 + 0.25, 1]], ease.lin));
  const hit = now - wordAt(tl, 2, 'расход');
  return (
    <>
      <Frame bg="#14201f">
        <Cam t={t} z={kf(t, [[0, 1.0], [3.4, 1.1]])} x={540} y={1040} shake={kf(hit, [[0, 0.9], [0.3, 0]])}>
          <Office t={now} plain />
          <Member m="ed" t={t} x={170} y={1730} s={0.86} pose={bill > 0 ? 'holdCup' : 'stand'} emo={[[0, 'pleased'], [1.0, 'neutral']]} bill={bill} lookX={0.4} uid="c1" />
          <Member m="wr" t={t} x={540} y={1700} s={0.86} pose={bill > 0 ? 'holdCup' : 'stand'} emo={[[0, 'pleased'], [1.0, 'confident']]} bill={bill} uid="c2" />
          <Member m="ds" t={t} x={910} y={1730} s={0.86} pose={bill > 0 ? 'holdCup' : 'stand'} emo={[[0, 'pleased'], [1.0, 'sarcastic']]} bill={bill} lookX={-0.4} uid="c3" />
          <BossDesk y={1440} />
        </Cam>
        {zero > 0 && <Counter x={540} y={400} label="КЛИЕНТЫ" value="0" s={1.25 * zero} c="#ff5b5b" bump={Math.max(0, Math.sin(t * 5)) * 0.2} />}
      </Frame>
      <Grade warm={0.3} vignette={0.6} />
    </>
  );
};

const s4 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // крупно Геннадий: «Ребят… хотя бы сто подписчиков»
  const w = wordAt(tl, 4, 'сто') - 0.15;
  const c = ease.back(kf(now, [[w, 0], [w + 0.25, 1]], ease.lin));
  return (
    <>
      <Frame bg="#14201f">
        <Cam t={t} z={kf(t, [[0, 1.5], [d, 1.72]])} x={540} y={1050}>
          <Office t={now} plain />
          <Chair x={540} y={1760} s={1.02} />
          <Gena t={t} x={540} y={1790} s={1.1} costume="suit" pose={[[0, 'stand'], [0.25, 'hipsDown'], [1.0, 'explain'], [d - 0.7, 'shrug']]} emo={[[0, 'surprised'], [0.4, 'nervousLaugh'], [1.4, 'thoughtful'], [d - 0.8, 'nervousLaugh']]} talk now={now} lookX={Math.sin(t * 2.4) * 0.7} headTurn={Math.sin(t * 2.4) * 0.2} />
          {[0, 1].map((i) => <ellipse key={i} cx={700 + i * 36} cy={820 + ((t * 130 + i * 60) % 150)} rx={11} ry={18} fill="#9fd8ff" {...lt} />)}
        </Cam>
        {/* лапы команды суют счета со всех сторон */}
        {([['монтаж', 70, 1230, 62], ['дизайн', 1010, 1230, -62]] as const).map(([b, x, y, r], i) => {
          const a = ease.back(kf(t, [[0.15 + i * 0.12, 0], [0.45 + i * 0.12, 1]], ease.lin));
          const sd = i ? 1 : -1;
          return (
            <g key={b} transform={`translate(${x + sd * (1 - a) * 420 + noise(t * 4, i) * 8} ${y})`}>
              <BigPaw x={sd * 30} y={40} rot={r > 0 ? 64 : -64} s={0.9} sleeve={i ? '#8f9096' : '#f4f1ea'} fur={i ? '#8E161D' : '#e8dcc8'} />
              <Invoice who={b} x={-sd * 20} y={-50} s={0.72} rot={-sd * 10} />
            </g>
          );
        })}
        {c > 0 && <Counter x={540} y={330} label="ПОДПИСЧИКИ" value="7 / 100" s={0.98 * c} c="#ffd23f" />}
      </Frame>
      <Grade warm={0.4} vignette={0.65} />
    </>
  );
};

const s5: Shot['render'] = (t, d, now) => {
  // пустой кошелёк, моль с чемоданом
  const open = kf(t, [[0.3, 0], [0.7, 1]]);
  const f = kf(t, [[0.7, 0], [d, 1]], ease.lin);
  return (
    <>
      <Frame bg="#2a1810">
        <Cam t={t} z={kf(t, [[0, 1.2], [d, 1.06]])} x={540} y={960}>
          <Office t={now} plain />
          <rect x={-600} y={1380} width={2400} height={1200} fill="#8E4B26" />
          <rect x={-600} y={1376} width={2400} height={16} fill="#5b2c14" />
          {([['ed', 150, 1560, -14], ['wr', 540, 1600, 3], ['ds', 930, 1560, 15]] as const).map(([m, x, y, r]) => <Invoice key={m} who={CREW[m].bill} x={x} y={y} s={0.7} rot={r} />)}
          <Wallet x={540} y={1190} s={1.35} open={open} />
          {t > 0.55 && [0, 1, 2, 3].map((i) => <circle key={i} cx={440 + i * 70} cy={960 - (t - 0.55) * 120 - i * 12} r={26 + i * 6} fill="#d8c9ad" opacity={Math.max(0, 0.6 - (t - 0.55) * 0.7)} />)}
          {t > 0.65 && <Moth x={540 + Math.sin(f * 7) * 230} y={1010 - f * 500} s={0.7 + f * 0.75} t={now} rot={Math.sin(f * 9) * 16} />}
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.7} />
    </>
  );
};

const s6 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // все провожают моль взглядом; «Ладно…»
  const f = t / d;
  return (
    <>
      <Frame bg="#14201f">
        <Cam t={t} z={kf(t, [[0, 1.05], [d, 1.14]])} x={540} y={1050}>
          <Office t={now} plain />
          <Member m="ed" t={t} x={130} y={1640} s={0.66} pose="stand" emo="surprised" lookX={-0.8 + f * 1.6} uid="d1" />
          <Member m="ds" t={t} x={950} y={1640} s={0.66} pose="stand" emo="surprised" lookX={-0.8 + f * 1.6} uid="d3" />
          <Gena t={t} x={540} y={1790} s={1.05} costume="suit" pose={[[0, 'stand'], [0.6, 'hipsDown']]} emo={[[0, 'surprised'], [now - t > 0 ? ph(tl, 5) - (now - t) - 0.1 : 0.6, 'tired']]} talk now={now} lookX={kf(t, [[0, -0.9], [d * 0.6, 0.9], [d * 0.8, 0]])} lookY={-0.4} />
          <Moth x={80 + f * 1000} y={720 + Math.sin(t * 8) * 60} s={0.8} t={now} rot={14} />
        </Cam>
      </Frame>
      <Grade warm={0.3} vignette={0.6} />
    </>
  );
};

const s7: Shot['render'] = (t, d) => {
  const ui = uiPath('done-r6', d);
  return (
    <>
      <Frame bg="#0B131D">
        <Office t={t} plain />
        <rect width={1080} height={1920} fill="#07101a" opacity={0.72} />
        <Cam t={t} z={kf(t, [[0, 1], [d * 0.7, 1.01], [d, 1.05]])} x={540} y={960} hand={0.6}>
          <ServicePhone t={t} {...ui} x={kf(t, [[0, -300], [0.35, 540]], ease.out)} y={750} s={1.02} rot={kf(t, [[0, -18], [0.45, 0]], ease.back)} />
        </Cam>
      </Frame>
      <Grade vignette={0.25} />
    </>
  );
};

const s8: Shot['render'] = (t, _d, now) => (
  // в кабинете все довольны: счёт за монтаж рвётся
  <>
    <Frame bg="#14201f">
      <Cam t={t} z={1.28} x={540} y={1060} shake={kf(t, [[0.3, 0.7], [0.5, 0]])}>
        <Office t={now} plain />
        <Chair x={540} y={1720} s={1.02} />
        <Gena t={t} x={540} y={1690} s={1.02} costume="suit" pose={[[0, 'fist'], [0.3, 'welcome']]} emo={[[0, 'confident'], [0.3, 'pleased']]} />
        <BossDesk y={1440} />
        {[-1, 1].map((sd) => {
          const a = kf(t, [[0.28, 0], [1.4, 1]], ease.out);
          return (
            <g key={sd} transform={`translate(${540 + sd * a * 330} ${1330 + a * 200}) rotate(${sd * a * 60}) scale(0.72)`}>
              <clipPath id={`tear${sd}`}><rect x={sd < 0 ? -140 : 0} y={-190} width={140} height={380} /></clipPath>
              <g clipPath={`url(#tear${sd})`}><Invoice who="монтаж" /></g>
            </g>
          );
        })}
      </Cam>
    </Frame>
    <Grade warm={0.6} vignette={0.55} />
  </>
);

const s9 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 7, 'сервис');
  const bub = ease.back(kf(now, [[sw - 0.1, 0], [sw + 0.25, 1]], ease.lin));
  const land = kf(t, [[d - 1.7, 0], [d - 1.0, 1]]);
  return (
    <>
      <Frame bg="#14201f">
        <Cam t={t} z={kf(t, [[0, 1.4], [d, 1.5]])} x={540} y={1020}>
          <Office t={now} plain />
          <Gena t={t} x={540} y={1800} s={1.08} costume="suit" pose={[[0, 'explain'], [ph(tl, 8) - ph(tl, 7), 'thumb']]} emo={[[0, 'confident'], [d - 1.0, 'sarcastic']]} talk now={now} lookX={land > 0.6 ? 0.7 : 0} lookY={land > 0.6 ? -0.5 : 0} />
          {land > 0 && <Moth x={1080 - land * 330} y={700 + Math.sin(land * 6) * 40 + land * 60} s={0.62} t={now} rot={-10} />}
        </Cam>
        <CommentBubble x={540} y={380} k={bub} s={0.95} />
      </Frame>
      <Grade warm={0.5} vignette={0.6} />
    </>
  );
};

export const R6: ReelDef = {
  accent: ['сервис'],
  cover: { at: 6.3, title: ['БЛОГ НИЧЕГО', 'НЕ ЗАРАБОТАЛ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 1) - 0.12, tr: 'whip', render: s2(tl), cap: 'low' },
    { at: ph(tl, 2) - 0.15, tr: 'smash', render: s3(tl), cap: 'low' },
    { at: ph(tl, 3) - 0.35, tr: 'whip', render: s4(tl), cap: 'low' },
    { at: ph(tl, 4, 'end') + 0.2, tr: 'smash', render: s5, cap: 'low' },
    { at: ph(tl, 5) - 0.75, tr: 'whip', render: s6(tl), cap: 'low' },
    { at: ph(tl, 6) - 0.12, tr: 'whip', render: s7, cap: 'low' },
    { at: ph(tl, 7) - 1.45, tr: 'smash', render: s8, cap: 'low' },
    { at: ph(tl, 7) - 0.15, tr: 'whip', render: s9(tl), cap: 'low' },
  ],
};
export const _r6 = { RoundGlasses };
