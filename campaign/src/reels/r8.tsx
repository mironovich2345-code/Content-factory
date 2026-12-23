import React from 'react';
import { Cam, clamp, Cup, ease, Frame, Gena, Grade, kf, ln, lt, noise, ph, Phone, SleepMask, TowelTurban, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { rnd, ServicePhone, uiPath } from '../props2.js';
import { BotChip, bubble, Calendar, CatShadow, EvidenceWall, FoilHat } from '../props3.js';
import { BigPaw, CommentBubble, Label, LinGrad, Window, wordAt } from '../scenes.js';

const cos = { costume: 'shirt' as const };

/** Лампа на проводе раскачивается; конус света. */
function Lamp({ t, x = 540, len = 330, o = 0.2 }: { t: number; x?: number; len?: number; o?: number }) {
  return (
    <g transform={`rotate(${Math.sin(t * 1.9) * 9} ${x} -200)`}>
      <path d={`M ${x} -200 L ${x} ${len - 60}`} stroke="#0b0a10" strokeWidth={12} />
      <path d={`M ${x - 80} ${len} L ${x + 80} ${len} L ${x + 900} 2400 L ${x - 900} 2400 Z`} fill="#ffe3a0" opacity={o} />
      <path d={`M ${x - 110} ${len} Q ${x - 90} ${len - 90} ${x} ${len - 96} Q ${x + 90} ${len - 90} ${x + 110} ${len} Z`} fill="#2f5a46" {...ln} />
      <ellipse cx={x} cy={len + 6} rx={50} ry={30} fill="#fff3c4" />
    </g>
  );
}

const s1: Shot['render'] = (t, d, now) => {
  // хук: из темноты щёлкает лампа — глаза и шапочка из фольги вплотную; отъезд на стену расследования
  const on = t < 0.12 ? 0.25 : t < 0.2 ? 1 : t < 0.28 ? 0.3 : 1;
  return (
    <>
      <Frame bg="#08070d">
        <Cam t={t} z={kf(t, [[0, 2.0], [0.85, 1.82], [1.5, 1.16], [d, 1.24]])} x={540} y={kf(t, [[0, 1000], [0.85, 1000], [1.5, 1020]])} r={kf(t, [[0, 5], [1.5, 0]])}>
          <EvidenceWall t={now} k={0.75} />
          <Lamp t={now} o={0.14} />
          <Gena t={t} x={540} y={1800} s={1.08} {...cos} pose={[[0, 'stand'], [1.15, 'explain'], [d - 0.8, 'fist']]} emo={[[0, 'scared'], [0.45, 'suspicious'], [1.5, 'outraged'], [d - 0.6, 'suspicious']]} talk now={now}
            lookX={kf(t, [[0, -1], [0.3, 1], [0.5, 1], [0.62, 0]])} headTurn={kf(t, [[0, -0.3], [0.35, 0.3], [0.7, 0]])} extra={{ head: <FoilHat rot={noise(t * 6, 2) * 2} /> }} rim="#ffd27a" />
        </Cam>
        <rect width={1080} height={1920} fill="#05040a" opacity={1 - on} />
      </Frame>
      <Grade warm={0.6} vignette={0.85} glow={{ x: 540, y: 1100, r: 760, c: '#ffcf7a', o: 0.3 }} />
    </>
  );
};

const PATH: [number, number][] = [[150, 380], [500, 330], [610, 700], [930, 820]];
const s2: Shot['render'] = (t, d, now) => {
  // лапа тянет красную нить: охваты → они → алгоритм
  const f = clamp(t / (d - 0.25)) * 2.999;
  const i = Math.floor(f), q = ease.io(clamp((f - i) * 1.5));
  const a = PATH[i]!, b = PATH[i + 1]!;
  const x = a[0] + (b[0] - a[0]) * q, y = a[1] + (b[1] - a[1]) * q;
  const seg = [...PATH.slice(0, i + 1), [x, y]].map((p, k) => `${k ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ');
  return (
    <>
      <Frame bg="#08070d">
        <Cam t={t} z={kf(t, [[0, 1.7], [d, 1.35]])} x={kf(t, [[0, 300], [d, 620]])} y={kf(t, [[0, 640], [d, 860]])} r={kf(t, [[0, -5], [d, 4]])} shake={kf(t, [[0, 0.5], [0.25, 0]])}>
          <EvidenceWall t={now} k={0.45} />
          <path d={seg} stroke="#ff2f3f" strokeWidth={16} fill="none" strokeLinejoin="round" />
          <circle cx={x} cy={y} r={20} fill="#ff5b5b" {...lt} />
          <BigPaw x={x + 26} y={y + 50} rot={-20} s={0.95} sleeve="#f4f1ea" fur="#8f8f8f" />
        </Cam>
      </Frame>
      <Grade warm={0.6} vignette={0.8} />
    </>
  );
};

/** Обычная комната при включённом свете (night: 1 — ночь). */
function Room({ t, night = 0 }: { t: number; night?: number }) {
  return (
    <g>
      <defs><LinGrad id={`r8w${night}`} stops={night ? [[0, '#2a3358'], [1, '#1a1f3a']] : [[0, '#f0c489'], [1, '#d98c5f']]} /></defs>
      <rect x={-700} y={-700} width={2500} height={2400} fill={`url(#r8w${night})`} />
      {Array.from({ length: 16 }, (_, i) => <rect key={i} x={-700 + i * 160} y={-700} width={74} height={2400} fill="#fff" opacity={night ? 0.025 : 0.09} />)}
      <Window x={650} y={330} w={340} h={440} sky={night ? ['#141b3a', '#2e3f73'] : ['#8fd0f0', '#ffe0a3']} />
      {night ? <circle cx={760} cy={450} r={44} fill="#f6f0d0" /> : null}
      <rect x={-700} y={1540} width={2500} height={1200} fill={night ? '#2b2130' : '#8a5a3a'} />
      <rect x={-700} y={1524} width={2500} height={26} fill={night ? '#3b4568' : '#fff1d6'} />
      <g transform={`translate(110 1530) rotate(${noise(t, 4) * 1.5})`}>
        <path d="M -70 0 L -54 -110 L 54 -110 L 70 0 Z" fill="#c9683f" {...ln} transform="scale(1 -1) translate(0 0)" />
        {[-40, -12, 16, 42].map((a) => <path key={a} d="M 0 0 Q 54 -150 0 -330 Q -54 -150 0 0 Z" fill="#4c8a52" {...lt} transform={`rotate(${a})`} />)}
      </g>
    </g>
  );
}

const s3 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // календарь: три наклейки за два месяца. Гордится
  const flip = kf(now, [[ph(tl, 2) - 0.32, 0], [ph(tl, 2) - 0.02, 1]], ease.in);
  const st = [wordAt(tl, 1, 'один') - 0.05, wordAt(tl, 2, 'два') - 0.1, wordAt(tl, 2, 'два') + 0.18];
  const hit = Math.max(...st.map((x) => (now > x && now < x + 0.25 ? 1 - (now - x) / 0.25 : 0)));
  const sum = bubble(now, ph(tl, 2, 'end') + 0.2);
  return (
    <>
      <Frame bg="#d98c5f">
        <Cam t={t} z={kf(t, [[0, 1.12], [d, 1.0]])} x={540} y={960} shake={hit * 0.6}>
          <Room t={now} />
          <Calendar x={520} y={985} month="ДЕКАБРЬ" days={31} marks={[9, 24]} k={(m) => clamp((now - st[m + 1]!) / 0.2)} rot={1} />
          {flip < 1 && <g transform={`translate(0 ${-flip * 1500}) rotate(${flip * 26} 540 300)`}><Calendar x={520} y={985} month="НОЯБРЬ" days={30} marks={[14]} k={() => clamp((now - st[0]!) / 0.2)} rot={-1} /></g>}
          <Gena t={t} x={850} y={2060} s={0.92} {...cos} pose={[[0, 'thumb'], [1.0, 'explain'], [d - 1.0, 'hipsDown']]} emo={[[0, 'confident'], [d - 1.2, 'pleased']]} talk now={now} headTurn={-0.2} lookX={kf(now, [[ph(tl, 2, 'end'), -0.8], [ph(tl, 2, 'end') + 0.4, 0]])} lookY={-0.2} extra={{ head: <FoilHat /> }} />
        </Cam>
        {sum > 0 && <g transform={`translate(310 1590) rotate(-6) scale(${sum})`}><rect x={-250} y={-92} width={500} height={184} rx={26} fill="#1b1e26" {...ln} /><Label x={0} y={-22} text="ЗА 2 МЕСЯЦА" size={46} c="#9fb0c8" /><Label x={0} y={58} text="3 РОЛИКА" size={80} c="#FFD23F" /></g>}
      </Frame>
      <Grade warm={0.5} vignette={0.45} />
    </>
  );
};

const CHECK = ['07:00', '07:02', '07:04'];
const s4: Shot['render'] = (t, d, now) => {
  // «каждый день проверяю»: кровать → завтрак → душ, телефон не выпускает
  const D = d / 3;
  const i = Math.min(2, Math.floor(t / D));
  const u = t - i * D;
  const z = kf(u, [[0, 1.5], [0.12, 1.28], [D, 1.36]]);
  const ph0 = <Phone screen="#bfe6ff" glow={0.7}><path d="M -20 -20 L -4 0 L 6 -8 L 20 24" stroke="#C8232C" strokeWidth={6} fill="none" /></Phone>;
  const common = { t: u, now, talk: true, pose: 'phone' as const, hands: { r: 'fist' as const }, lookY: 0.7 };
  return (
    <>
      <Frame bg="#12162a">
        <Cam t={t} z={z} x={540} y={1080}>
          {i === 0 && (<g>
            <Room t={now} night={1} />
            <rect x={60} y={1010} width={960} height={420} rx={50} fill="#5b3a20" {...ln} />
            <rect x={230} y={1080} width={620} height={330} rx={90} fill="#f4f1ea" {...ln} />
            <Gena {...common} x={540} y={1790} s={1.05} costume="robe" emo="suspicious" extra={{ head: <><SleepMask up={1} /><FoilHat off={58} /></>, uprightR: ph0 }} />
            <path d="M -100 1500 Q 300 1400 540 1450 T 1250 1440 L 1250 2400 L -100 2400 Z" fill="#8E161D" {...ln} />
          </g>)}
          {i === 1 && (<g>
            <Room t={now} />
            <Gena {...common} x={540} y={1790} s={1.05} {...cos} emo="annoyed" poseFix={{ lRaise: 14, lBend: 104 }} extra={{ head: <FoilHat />, uprightR: ph0, uprightL: <Cup steam={1} t={now} /> }} />
            <rect x={-300} y={1500} width={1700} height={900} fill="#c98a4f" {...ln} />
            <ellipse cx={250} cy={1530} rx={130} ry={34} fill="#fff" {...ln} /><circle cx={235} cy={1514} r={34} fill="#FFD23F" {...lt} />
          </g>)}
          {i === 2 && (<g>
            <rect x={-300} y={-300} width={1700} height={2800} fill="#7cc4c9" />
            {Array.from({ length: 11 }, (_, r) => Array.from({ length: 10 }, (_, c) => <rect key={`${r}${c}`} x={-200 + c * 150} y={200 + r * 150} width={138} height={138} rx={8} fill={(r * 3 + c) % 5 ? '#a9dfe0' : '#c6ecec'} />))}
            <Gena {...common} x={540} y={1790} s={1.05} costume="wet" emo="scared" extra={{ head: <><TowelTurban /><FoilHat off={70} /></>, uprightR: ph0 }} />
            <path d="M 60 420 L 60 340 Q 60 300 110 300 L 250 300" stroke="#dfe6ee" strokeWidth={30} fill="none" /><path d="M 190 300 L 320 300 L 350 372 L 160 372 Z" fill="#dfe6ee" {...ln} />
            {Array.from({ length: 40 }, (_, k) => <path key={k} d={`M ${130 + rnd(k, 1) * 760} ${380 + ((rnd(k, 2) * 1500 + u * 1900) % 1500)} l 6 60`} stroke="#eaffff" strokeWidth={7} strokeLinecap="round" opacity={0.7} />)}
            <path d="M -200 1500 L 1300 1500 L 1240 2300 L -140 2300 Z" fill="#fff" {...ln} />
            {Array.from({ length: 12 }, (_, k) => <circle key={k} cx={40 + k * 92} cy={1500 + noise(t * 2, k) * 12} r={52 + rnd(k, 4) * 34} fill="#fff" stroke="#cfe6ee" strokeWidth={6} />)}
          </g>)}
        </Cam>
        <g transform={`translate(540 330) scale(${1 + 0.2 * Math.max(0, 1 - u * 8)})`}>
          <rect x={-330} y={-104} width={660} height={208} rx={34} fill="#10141c" stroke="#2c3444" strokeWidth={10} />
          <Label x={-290} y={30} text={CHECK[i]!} size={92} c="#fff" anchor="start" />
          <Label x={290} y={-10} text="охват" size={40} c="#9fb0c8" anchor="end" weight={700} />
          <Label x={290} y={60} text="37" size={80} c="#ff5b5b" anchor="end" />
        </g>
      </Frame>
      <Grade warm={i === 1 ? 0.5 : -0.4} vignette={0.6} glow={{ x: 600, y: 1150, r: 520, c: '#bfe6ff', o: 0.3 }} />
    </>
  );
};

const Stamp = ({ s = 1 }: { s?: number }) => (
  <g transform={`scale(${s})`}><rect x={-20} y={-60} width={40} height={90} rx={14} fill="#07060d" /><rect x={-90} y={24} width={180} height={52} rx={12} fill="#07060d" /></g>
);
const s5 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // «теневой бан»: собственная тень на стене поднимает штамп
  const e = ph(tl, 4, 'end') - (now - t);
  const grow = kf(t, [[0.1, 0.8], [e, 1.12]]);
  const raise = kf(t, [[e - 0.1, 0], [e + 0.35, 1], [e + 0.6, 1], [e + 0.72, 0]], ease.io);
  const hit = t > e + 0.72;
  const look = kf(t, [[e + 0.85, 0], [e + 1.15, 1]]);
  return (
    <>
      <Frame bg="#0c0b14">
        <Cam t={t} z={kf(t, [[0, 1.35], [e, 1.06], [d, 1.12]])} x={540} y={1000} shake={hit ? Math.max(0, 1 - (t - e - 0.72) / 0.35) : 0}>
          <defs><LinGrad id="r8moon" stops={[[0, '#4a5c96'], [1, '#26305a']]} /></defs>
          <rect x={-700} y={-700} width={2500} height={2400} fill="url(#r8moon)" />
          {/* свет из окна на стене */}
          <g transform="translate(600 760) skewX(-10)">{[-1, 1].map((a) => [-1, 1].map((b) => <rect key={`${a}${b}`} x={a * 215 - 200} y={b * 275 - 255} width={400} height={510} fill="#b7c8f5" opacity={0.5} />))}</g>
          <CatShadow x={690} y={1600} s={1.12 * grow} o={0.82} arm={12 + raise * 148} armL={hit ? 60 : 8} eyes={kf(t, [[e + 0.2, 0], [e + 0.4, 1]])} item={t > e - 0.1 ? <Stamp s={1.1} /> : undefined} rot={hit ? -3 : 0} />
          <rect x={-700} y={1560} width={2500} height={1200} fill="#1a1626" />
          {hit && <g transform="translate(345 430) rotate(-12)"><rect x={-250} y={-120} width={500} height={240} rx={24} fill="none" stroke="#ff2f3f" strokeWidth={24} /><Label x={0} y={64} text="БАН" size={190} c="#ff2f3f" /></g>}
          <Gena t={t} x={300} y={1760} s={0.98} {...cos} pose={[[0, 'phone'], [e + 0.9, 'shrug']]} hands={t < e + 0.9 ? { r: 'fist' } : undefined} emo={[[0, 'suspicious'], [e + 0.75, 'surprised'], [e + 1.1, 'scared']]} talk now={now} lookY={look > 0.5 ? -0.3 : 0.6} lookX={look * 0.9} headTurn={look * 0.45} extra={{ head: <FoilHat off={hit ? 40 * Math.max(0, 1 - (t - e - 0.72) / 0.4) : 0} />, uprightR: t < e + 0.9 ? <Phone screen="#bfe6ff" glow={0.7} /> : undefined }} />
        </Cam>
      </Frame>
      <Grade warm={-0.8} vignette={0.75} />
    </>
  );
};

const s6 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // щёлк — свет; снимает шапочку. Тень держит табличку «ДА»
  const light = wordAt(tl, 5, 'надо') - 0.05;
  const lit = now > light;
  const off = kf(now, [[wordAt(tl, 5, 'просто') - 0.1, 0], [wordAt(tl, 5, 'просто') + 0.5, 1]]);
  const yes = bubble(now, ph(tl, 5, 'end') + 0.15);
  return (
    <>
      <Frame bg={lit ? '#d98c5f' : '#0c0b14'}>
        <Cam t={t} z={kf(t, [[0, 1.62], [d * 0.5, 1.5], [d, 1.24]])} x={kf(t, [[0, 500], [d, 560]])} y={1060}>
          {lit ? <Room t={now} /> : <Room t={now} night={1} />}
          <CatShadow x={790} y={1560} s={0.86} o={lit ? 0.42 : 0.7} arm={yes > 0 ? 158 : 8} armL={yes > 0 ? 158 : 8} eyes={yes > 0 ? 1 : 0} />
          {yes > 0 && <g transform={`translate(790 600) scale(${yes})`}><rect x={-130} y={-84} width={260} height={150} rx={18} fill="#fffaf0" {...ln} /><Label x={0} y={36} text="ДА" size={120} c="#2f8a4e" /></g>}
          <Gena t={t} x={430} y={1820} s={1.08} {...cos} pose={[[0, 'hipsDown'], [light - (now - t), 'explain'], [d - 1.4, 'shrug']]} emo={[[0, 'annoyed'], [light - (now - t), 'surprised'], [light - (now - t) + 0.7, 'thoughtful'], [d - 1.3, 'embarrassed'], [d - 0.5, 'sarcastic']]} talk now={now} lookX={yes > 0 ? 0.6 : 0} headTurn={yes > 0 ? 0.25 : 0} extra={{ head: off < 1 ? <g transform={`translate(${-off * 420} ${-Math.sin(off * Math.PI * 0.6) * 330}) rotate(${-off * 70} 0 -960)`}><FoilHat /></g> : null }} />
        </Cam>
      </Frame>
      <Grade warm={lit ? 0.6 : -0.8} vignette={lit ? 0.4 : 0.8} />
    </>
  );
};

const s7: Shot['render'] = (t, d, now) => {
  // сервис вместо паранойи; шапочка слетает с телефона
  const u = uiPath('done-r8', d);
  const inn = ease.back(kf(t, [[0, 0], [0.4, 1]], ease.lin));
  const fly = kf(t, [[0.55, 0], [1.3, 1]], ease.in);
  return (
    <>
      <Frame bg="#0B131D">
        <Cam t={t} z={1.1} x={540} y={960} hand={0.5}><Room t={now} /><rect x={-700} y={-700} width={2500} height={3400} fill="#07101a" opacity={0.66} /></Cam>
        <Cam t={t} z={kf(t, [[0, 1], [d, 1.04]])} x={540} y={960} hand={0.5}>
          <ServicePhone t={t} {...u} x={540 - (1 - inn) * 900} y={750} s={0.96} rot={(1 - inn) * -20 + Math.sin(t * 2) * 0.6} />
          {fly < 1 && <g transform={`translate(${540 - (1 - inn) * 900 + fly * 700} ${990 - fly * 900}) rotate(${fly * 160})`}><FoilHat /></g>}
          <BotChip k={bubble(t, 0.7)} y={1356} />
        </Cam>
      </Frame>
      <Grade vignette={0.3} />
    </>
  );
};

const s8: Shot['render'] = (t, d, now) => {
  // календарь заполняется, тень даёт пять
  const five = kf(t, [[d - 0.85, 0], [d - 0.55, 1]], ease.in);
  return (
    <>
      <Frame bg="#d98c5f">
        <Cam t={t} z={kf(t, [[0, 1.0], [d, 1.08]])} x={540} y={960} shake={five >= 1 ? Math.max(0, 0.7 - (t - d + 0.55) * 2.4) : 0}>
          <Room t={now} />
          <Calendar x={540} y={650} s={0.92} month="ЯНВАРЬ" days={31} marks={[]} k={() => 0} fill={kf(t, [[0.05, 0], [d - 0.75, 1]], ease.lin)} />
          <CatShadow x={860} y={1860} s={0.84} o={0.55} arm={8} armL={20 + five * 100} eyes={1} />
          <Gena t={t} x={330} y={1860} s={0.88} {...cos} pose={[[0, 'stand'], [d - 0.95, 'present']]} poseFix={five > 0 ? { rRaise: 60 + five * 62, rBend: 30 } : undefined} emo="pleased" headTurn={0.3} lookX={0.7} />
          {five >= 1 && [0, 1, 2, 3, 4, 5].map((i) => <path key={i} d="M 0 -60 L 0 -130" transform={`translate(600 1200) rotate(${i * 60})`} stroke="#FFD23F" strokeWidth={18} strokeLinecap="round" />)}
        </Cam>
      </Frame>
      <Grade warm={0.5} vignette={0.4} />
    </>
  );
};

const s9 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const bub = bubble(now, wordAt(tl, 7, 'сервис') - 0.05);
  const end = d - 1.3;
  return (
    <>
      <Frame bg="#d98c5f">
        <Cam t={t} z={kf(t, [[0, 1.3], [d, 1.38]])} x={560} y={1040}>
          <Room t={now} />
          {/* финал: шапочку теперь носит тень */}
          <CatShadow x={850} y={1620} s={0.92} o={0.5} hat={t > end} eyes={t > end ? 1 : 0} armL={8} arm={8} rot={t > end ? Math.sin(t * 8) * 1.5 : 0} />
          <Gena t={t} x={430} y={1810} s={1.06} {...cos} pose={[[0, 'explain'], [ph(tl, 8) - ph(tl, 7) + 0.1, 'thumb']]} emo={[[0, 'confident'], [end + 0.25, 'suspicious']]} talk now={now} lookX={kf(t, [[end + 0.15, 0], [end + 0.35, 0.95]])} headTurn={kf(t, [[end + 0.15, 0], [end + 0.45, 0.35]])} />
        </Cam>
        <CommentBubble x={540} y={330} k={bub} s={0.95} />
        <BotChip y={1590} k={bubble(now, wordAt(tl, 7, 'сервис') + 0.7)} s={0.9} />
      </Frame>
      <Grade warm={0.5} vignette={0.5} />
    </>
  );
};

export const R8: ReelDef = {
  accent: ['сервис'],
  cover: { at: 0.62, title: ['АЛГОРИТМЫ', 'МЕНЯ НЕ ЛЮБЯТ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 0, 'end') + 0.02 - 0.75, tr: 'whip', render: s2, cap: 'low' },
    { at: ph(tl, 1) - 0.15, tr: 'flash', render: s3(tl), cap: 'high' },
    { at: ph(tl, 3) - 0.12, tr: 'smash', render: s4, cap: 'low' },
    { at: ph(tl, 4) - 0.35, tr: 'fade', render: s5(tl), cap: 'low' },
    { at: ph(tl, 5) - 0.25, tr: 'smash', render: s6(tl), cap: 'low' },
    { at: ph(tl, 6) - 0.2, tr: 'whip', render: s7, cap: 'low' },
    { at: ph(tl, 7) - 1.75, tr: 'zoom', render: s8, cap: 'low' },
    { at: ph(tl, 7) - 0.15, tr: 'whip', render: s9(tl), cap: 'low' },
  ],
};
