import React from 'react';
import { Bokeh, Cam, clamp, Cup, ease, Frame, Gena, Grade, kf, ln, lt, noise, ph, Phone, Speedlines, Sunglasses, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { Bouquet, rnd, ServicePhone } from '../props2.js';
import { BotChip, bubble, Flashes, MicStack, Podium, Portrait, PressHall, Reporter, RingLight, uiFeatures } from '../props3.js';
import { BigPaw, CommentBubble, Label, LinGrad, Palm, Water, wordAt } from '../scenes.js';

const black = { jacket: '#15161a', jacketLapel: '#2a2c33', trousers: '#15161a', shoes: '#0b0b0d', tie: '#0b0b0d' };
const sad = { specFix: black };
const EdPortrait = ({ wink = 0, t = 0, happy = false }: { wink?: number; t?: number; happy?: boolean }) => (
  <Gena who="employee" t={t} x={0} y={690} s={0.8} pose="stand" emo={happy ? 'pleased' : 'neutral'} blink={0} face={undefined} uid="por" lookX={wink * 0.6} extra={happy ? { head: <Sunglasses /> } : undefined} />
);

const s1: Shot['render'] = (t, d, now) => {
  // хук: вспышки, траурная пресс-конференция, скорбное лицо
  return (
    <>
      <Frame bg="#15101a">
        <Cam t={t} z={kf(t, [[0, 1.95], [0.5, 1.68], [1.35, 1.16], [d, 1.22]])} x={kf(t, [[0, 420], [0.5, 420], [1.35, 540]])} y={kf(t, [[0, 1000], [0.5, 1000], [1.35, 1010]])} shake={kf(t, [[0, 0.4], [0.4, 0]])}>
          <PressHall t={now} />
          <Portrait x={870} y={900} s={0.86} rot={2} title="МОНТАЖЁР"><EdPortrait t={0} /></Portrait>
          <Gena t={t} x={400} y={1770} s={1.02} {...sad} pose={[[0, 'stand'], [1.3, 'fist']]} emo={[[0, 'despair'], [1.5, 'tired']]} talk now={now} headTurn={kf(t, [[1.2, 0], [1.6, 0.3]])} lookX={kf(t, [[1.2, 0], [1.6, 0.8]])}
            poseFix={t > 1.3 ? { rRaise: 22, rBend: 152 } : undefined} extra={{ uprightR: t > 1.35 ? <path d="M -34 -46 L 40 -40 L 30 40 L -40 28 Z" fill="#fff" {...lt} /> : undefined }} />
          <path d={`M 336 ${1085 + ((t * 130) % 120)} q 16 28 0 40 q -16 -12 0 -40`} fill="#9fd8ff" {...lt} strokeWidth={4} />
          <Podium x={400} y={1420} s={0.94} />
          <MicStack x={400} y={1380} s={0.9} />
          <g transform="translate(870 1560) rotate(-8) scale(1.1)"><Bouquet /></g>
        </Cam>
        <Flashes t={t} n={16} dur={d} y0={300} y1={1500} />
      </Frame>
      <Grade warm={-0.4} vignette={0.75} />
    </>
  );
};

const s2 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // из-за спин журналистов: «ужасные ролики» — ропот; живой монтажёр машет у собственного портрета
  const w = wordAt(tl, 1, 'ужасные') - (now - t);
  const hop = Math.max(0, Math.sin((t - w) * 9)) * (t > w && t < w + 0.75 ? 1 : 0);
  return (
    <>
      <Frame bg="#15101a">
        <Cam t={t} z={kf(t, [[0, 0.98], [d, 1.12]])} x={kf(t, [[0, 500], [d, 570]])} y={960}>
          <PressHall t={now} />
          <Portrait x={890} y={760} s={0.7} rot={3} title="МОНТАЖЁР"><EdPortrait /></Portrait>
          <Gena who="employee" t={t} x={690} y={1500} s={0.66} pose={[[0, 'stand'], [0.5, 'armsUp'], [1.6, 'shrug']]} poseFix={t > 0.5 && t < 1.6 ? { rRaise: 150 + Math.sin(t * 16) * 16, lRaise: 8 } : undefined} emo={[[0, 'surprised'], [1.6, 'annoyed']]} uid="alive" lookX={-0.6} />
          <Gena t={t} x={330} y={1430} s={0.78} {...sad} pose={[[0, 'explain'], [w - 0.1, 'welcome'], [d - 0.8, 'explain']]} emo={[[0, 'tired'], [w, 'confident'], [d - 0.6, 'sarcastic']]} talk now={now} />
          <Podium x={330} y={1170} s={0.72} />
          <MicStack x={330} y={1140} s={0.7} />
          <Reporter x={90} y={1480 - hop * 40} s={0.88} kind="cam" t={now} />
          <Reporter x={420} y={1600 - hop * 60} s={0.94} kind="mic" t={now} />
          <Reporter x={760} y={1560 - hop * 50} s={0.92} kind="note" t={now} />
          <Reporter x={1060} y={1500 - hop * 40} s={0.88} kind="cam" t={now} />
          {t > w && [[180, 1020], [520, 1120], [860, 1090]].map(([x, y], i) => {
            const k = bubble(t, w + i * 0.1);
            return <g key={i} transform={`translate(${x} ${y}) scale(${k})`}><circle r={62} fill="#fff" {...ln} /><Label x={0} y={36} text={i === 1 ? '?!' : '!'} size={92} c="#C8232C" /></g>;
          })}
        </Cam>
        <Flashes t={t} n={12} dur={d} y0={1000} y1={1500} from={0.1} />
      </Frame>
      <Grade warm={-0.3} vignette={0.7} />
    </>
  );
};

/** Блогер в неоновой студии. */
function Blogger({ t, z = 1, emo = 'confident', pose = 'explain', mouth = 1, plain = 0 }: { t: number; z?: number; emo?: React.ComponentProps<typeof Gena>['emo']; pose?: React.ComponentProps<typeof Gena>['pose']; mouth?: number; plain?: number }) {
  return (
    <g>
      <defs><LinGrad id={`bl${plain}`} stops={plain ? [[0, '#a7a398'], [1, '#87827a']] : [[0, '#4b1fa8'], [1, '#e0367f']]} /></defs>
      <rect x={-700} y={-700} width={2500} height={3400} fill={`url(#bl${plain})`} />
      {!plain && <Bokeh t={t} n={12} seed={5} color="#7df0ff" o={0.3} size={90} />}
      <Cam t={t} z={z} x={540} y={960} hand={plain ? 0 : 1}>
        {!plain && <RingLight x={540} y={840} s={1.75} />}
        <Gena who="boss" t={t} x={540} y={1790} s={1.12} pose={pose} emo={emo} mouth={mouth * Math.abs(Math.sin(t * 13) * 0.6 + Math.sin(t * 7.3) * 0.4)} uid={`blg${plain}`} specFix={{ jacket: '#FFD23F', jacketLapel: '#ff9a2b', tie: null }} />
        <g transform="translate(540 1790) scale(1.12)">
          <path d="M -150 -930 Q -150 -1050 0 -1056 Q 150 -1050 150 -930 Z" fill="#111" {...ln} /><path d="M -150 -934 Q -40 -900 60 -930 L 60 -966 L -150 -966 Z" fill="#C8EE6E" {...lt} />
        </g>
      </Cam>
    </g>
  );
}

const s3 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // один и тот же блогер: серо → субтитры → вырезаны паузы → вставки
  const a = wordAt(tl, 2, 'субтитры') - 0.12, b = wordAt(tl, 3, 'вырезать') - 0.05, c = wordAt(tl, 4, 'добавить') - 0.02;
  const inS = now > a, inC = now > b, inV = now > c;
  const words = ['КОРОЧЕ,', 'НУ', 'КАК БЫ', 'УСПЕХ'];
  const cut = inC && !inV ? Math.floor((now - b) / 0.2) : 0;
  return (
    <>
      <Frame bg="#0e1018">
        <defs><LinGrad id="r9ed" stops={[[0, '#1d2335'], [1, '#0d101a']]} /></defs>
        <rect width={1080} height={1920} fill="url(#r9ed)" />
        <clipPath id="r9v"><rect x={200} y={210} width={680} height={960} rx={44} /></clipPath>
        <rect x={186} y={196} width={708} height={988} rx={56} fill="#05060a" {...ln} />
        <g clipPath="url(#r9v)">
          <g transform="translate(200 60) scale(0.63)">
            <Blogger t={now + cut * 0.6} z={inC && !inV ? [1.35, 1.7, 1.4, 1.85, 1.5][cut % 5] : 1.35} plain={inS ? 0 : 1} pose={inV ? 'welcome' : cut % 2 ? 'shrug' : 'explain'} emo={inS ? 'confident' : 'tired'} mouth={inS ? 1 : 0.4} />
          </g>
          {inV && [['ракета', 300, 420, 0], ['деньги', 780, 480, 0.18], ['корона', 540, 330, 0.36]].map(([k, x, y, dl], i) => {
            const q = bubble(now, c + Number(dl));
            return (
              <g key={i} transform={`translate(${x} ${Number(y) + noise(t * 4, i) * 10}) scale(${q}) rotate(${noise(t * 3, i) * 10})`}>
                {k === 'ракета' && <g transform="rotate(30)"><path d="M 0 -110 Q 54 -50 40 60 L -40 60 Q -54 -50 0 -110 Z" fill="#fff" {...ln} /><path d="M -40 20 L -78 80 L -36 60 Z M 40 20 L 78 80 L 36 60 Z" fill="#C8232C" {...lt} /><circle cy={-26} r={18} fill="#31507a" {...lt} /><path d={`M -22 66 L 0 ${130 + Math.sin(t * 40) * 16} L 22 66 Z`} fill="#FFD23F" {...lt} /></g>}
                {k === 'деньги' && [0, 1, 2].map((n) => <g key={n} transform={`translate(${n * 16 - 16} ${n * -26}) rotate(${n * 10 - 10})`}><rect x={-80} y={-40} width={160} height={80} rx={8} fill="#7fc48b" {...lt} /><circle r={22} fill="#d7f0da" /></g>)}
                {k === 'корона' && <path d="M -90 50 L -100 -50 L -46 0 L 0 -80 L 46 0 L 100 -50 L 90 50 Z" fill="#FFD23F" {...ln} />}
              </g>
            );
          })}
          {inS && <g transform={`translate(540 1060) scale(${0.9 + 0.12 * bubble((now * 3) % 1, 0, 0.3)}) rotate(-3)`}><rect x={-250} y={-66} width={500} height={120} rx={20} fill="#C8EE6E" /><Label x={0} y={28} text={words[Math.floor((now - a) * 2.6) % 4]!} size={86} c="#111" /></g>}
        </g>
        {/* дорожка: паузы вылетают */}
        <g transform="translate(120 1270)">
          <rect x={-20} y={-56} width={880} height={112} rx={22} fill="#161b2a" stroke="#2c3444" strokeWidth={6} />
          {Array.from({ length: 28 }, (_, i) => {
            const pause = i % 7 > 4;
            const gone = pause ? kf(now, [[b + 0.05 + (i / 28) * 0.4, 0], [b + 0.35 + (i / 28) * 0.4, 1]]) : 0;
            const h = pause ? 6 : 24 + 60 * Math.abs(Math.sin(i * 2.3));
            const shift = inC ? Math.floor(i / 7) * 58 * kf(now, [[b + 0.4, 0], [b + 0.8, 1]]) : 0;
            return <rect key={i} x={i * 30 - shift} y={-h / 2 + gone * 260} width={20} height={h} rx={6} fill={pause ? '#ff5b5b' : '#C8EE6E'} opacity={1 - gone} transform={`rotate(${gone * 40} ${i * 30} 0)`} />;
          })}
          {inC && !inV && <g transform={`translate(${kf(now, [[b, 100], [c, 800]], ease.lin)} -70)`}><circle cx={-26} cy={-34} r={20} fill="none" stroke="#fff" strokeWidth={10} /><circle cx={26} cy={-34} r={20} fill="none" stroke="#fff" strokeWidth={10} /><path d={`M -18 -16 L ${10 + Math.sin(t * 30) * 8} 60 M 18 -16 L ${-10 - Math.sin(t * 30) * 8} 60`} stroke="#fff" strokeWidth={12} strokeLinecap="round" /></g>}
        </g>
      </Frame>
      <Grade vignette={0.4} />
    </>
  );
};

const BLAH: [string, string][] = [['УСПЕХ — ЭТО', 'КОГДА УСПЕШНО'], ['БУДЬ СОБОЙ.', 'НО ДРУГИМ'], ['ДЫШИ.', 'МАСШТАБИРУЙ']];
const s4: Shot['render'] = (t, d, now) => {
  // бессмыслица с безупречным монтажом
  const D = d / 3;
  const i = Math.min(2, Math.floor(t / D));
  const u = t - i * D;
  const k1 = bubble(u, 0.03, 0.2), k2 = bubble(u, 0.3, 0.22);
  const cl = ['#C8EE6E', '#FFD23F', '#7df0ff'][i]!;
  return (
    <>
      <Frame bg="#4b1fa8">
        <g transform={`translate(540 960) rotate(${kf(u, [[0, [6, -6, 4][i]!], [0.3, 0]])}) translate(-540 -960)`}>
          <Blogger t={now} z={kf(u, [[0, [1.5, 0.95, 1.7][i]!], [0.25, [1.12, 1.25, 1.2][i]!], [D, [1.2, 1.35, 1.1][i]!]])} pose={(['point', 'crossArms', 'armsUp'] as const)[i]} emo={(['confident', 'thoughtful', 'outraged'] as const)[i]} />
        </g>
        <Speedlines t={t} o={kf(u, [[0, 0.9], [0.4, 0.15]])} c={cl} />
        <g transform={`translate(540 1440) scale(${k1}) rotate(-3)`}><Label x={0} y={0} text={BLAH[i]![0]} size={104} stroke="#111" /></g>
        <g transform={`translate(540 1570) scale(${k2}) rotate(-3)`}><rect x={-430} y={-92} width={860} height={138} rx={24} fill={cl} {...ln} /><Label x={0} y={16} text={BLAH[i]![1]} size={88} c="#111" /></g>
        {[0, 1, 2, 3, 4, 5].map((n) => {
          const q = clamp((u - 0.15 - n * 0.04) / 0.5);
          return q > 0 && q < 1 ? <circle key={n} cx={540 + Math.cos(n * 1.05) * (300 + q * 400)} cy={800 + Math.sin(n * 1.05) * (420 + q * 440)} r={34 * (1 - q)} fill={cl} /> : null;
        })}
        <rect x={0} y={1890} width={1080 * (t / d)} height={30} fill={cl} />
      </Frame>
      <Grade vignette={0.35} />
    </>
  );
};

const s5 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // Геннадий досмотрел: лапа медленно закрывает лицо; журналисты опускают камеры
  const p = ph(tl, 6) - (now - t);
  const palm = ease.io(kf(t, [[p + 0.2, 0], [p + 0.62, 1]], ease.lin));
  const peek = kf(t, [[d - 0.75, 0], [d - 0.45, 1]]);
  return (
    <>
      <Frame bg="#15101a">
        <Cam t={t} z={kf(t, [[0, 1.18], [p, 1.3], [d, 1.55]])} x={540} y={kf(t, [[0, 1030], [d, 1010]])}>
          <PressHall t={now} />
          <Portrait x={960} y={840} s={0.66} rot={4} title="МОНТАЖЁР"><EdPortrait wink={-1} /></Portrait>
          <Gena t={t} x={540} y={1770} s={1.08} {...sad} pose={[[0, 'explain'], [p + 0.1, 'stand']]} emo={[[0, 'sarcastic'], [p - 0.5, 'tired'], [p + 0.3, 'despair']]} talk now={now} rot={palm * 3} blink={palm > 0.6 && peek < 0.5 ? 1 : undefined} lookY={palm * 0.4} />
          {palm > 0 && (
            <g transform={`translate(${650 - palm * 86} ${1500 - palm * 520 + peek * 60}) rotate(${-16 + palm * 6})`}>
              <BigPaw x={0} y={0} s={1.95} sleeve="#2a2c36" fur="#8f8f8f" />
            </g>
          )}
          <Podium x={540} y={1470} s={0.98} />
          <MicStack x={540} y={1430} s={0.95} />
        </Cam>
        <Reporter x={90} y={1640} s={0.8} kind="cam" up={kf(t, [[p, 1], [p + 0.7, 0]])} t={now} />
        <Reporter x={990} y={1640} s={0.8} kind="mic" up={kf(t, [[p + 0.2, 1], [p + 0.9, 0]])} t={now} />
      </Frame>
      <Grade warm={-0.3} vignette={0.75} />
    </>
  );
};

const s6: Shot['render'] = (t, d, now) => {
  // телефон с сервисом поднимается на трибуне под вспышками
  const u = uiFeatures('done-r9', d);
  const inn = ease.back(kf(t, [[0, 0], [0.4, 1]], ease.lin));
  return (
    <>
      <Frame bg="#0B131D">
        <Cam t={t} z={1.05} x={540} y={960} hand={0.5}><PressHall t={now} /><rect x={-800} y={-800} width={2700} height={3600} fill="#07101a" opacity={0.6} /></Cam>
        <Flashes t={t} n={9} dur={1.2} y0={300} y1={1500} />
        <Cam t={t} z={kf(t, [[0, 1], [d, 1.04]])} x={540} y={960} hand={0.5}>
          <ServicePhone t={t} {...u} x={540} y={740 + (1 - inn) * 1300} s={0.97} />
          <BotChip k={bubble(t, 0.6)} />
        </Cam>
      </Frame>
      <Grade vignette={0.3} />
    </>
  );
};

const s7: Shot['render'] = (t, d, now) => (
  // монтажёр в отпуске, Геннадий сам снимает контент
  <>
    <Frame bg="#4ab2e8">
      <Cam t={t} z={kf(t, [[0, 1.25], [d, 1.06]])} x={kf(t, [[0, 560], [d, 530]])} y={1000}>
        <defs><LinGrad id="r9sky" stops={[[0, '#3aa7e6'], [1, '#ffe9b8']]} /></defs>
        <rect x={-700} y={-700} width={2500} height={1900} fill="url(#r9sky)" />
        <circle cx={250} cy={420} r={120} fill="#fff6dc" />
        <Water t={now} y={960} h={500} x={-700} w={2500} />
        <path d="M -700 1260 Q 300 1180 1000 1240 T 1800 1230 L 1800 2700 L -700 2700 Z" fill="#f2d79a" />
        <Palm x={1010} y={1380} s={1.15} t={now} flip />
        <g transform="translate(760 1420)">
          <path d="M -250 60 L 170 60 L 270 -220 M -200 60 L -200 160 M 130 60 L 130 160" stroke="#a5713f" strokeWidth={30} strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <path d="M -250 44 L 160 44 L 256 -220" stroke="#C8232C" strokeWidth={40} strokeLinejoin="round" fill="none" />
        </g>
        <Gena who="employee" t={t} x={840} y={1600} s={0.86} pose="holdCup" poseFix={{ sit: 1, lRaise: 120, lBend: 120 }} emo="pleased" rot={8} uid="vac" specFix={{ jacket: null, shirt: '#ff9a4c', tie: null }} extra={{ head: <Sunglasses />, uprightR: <Cup color="#ffb347" /> }} />
        <Gena t={t} x={340} y={1660} s={0.95} specFix={{ jacket: null, shirt: '#2fb36b', tie: null }} pose={[[0, 'explain'], [0.7, 'point'], [1.5, 'welcome']]} emo={[[0, 'confident'], [0.8, 'pleased']]} talk now={now} headTurn={-0.1} />
        {/* штатив с телефоном */}
        <g transform={`translate(70 1290) rotate(${noise(t, 3) * 1.5})`}><path d="M 0 0 L 0 220 M 0 200 L -90 440 M 0 200 L 90 440" stroke="#23262e" strokeWidth={16} strokeLinecap="round" /><g transform="translate(0 -20) scale(1.5)"><Phone screen="#2fb36b" /></g><circle cx={40} cy={-150} r={14} fill={Math.sin(t * 9) > 0 ? '#ff2d2d' : '#5a1515'} /></g>
      </Cam>
    </Frame>
    <Grade warm={0.6} vignette={0.3} />
  </>
);

const s8 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 9, 'сервис');
  const end = d - 1.3;
  const pop = bubble(t, end);
  return (
    <>
      <Frame bg="#15101a">
        <Cam t={t} z={kf(t, [[0, 1.15], [d, 1.24]])} x={540} y={1020}>
          <PressHall t={now} />
          {/* финал: портрет уже в отпуске — чокается из рамы */}
          <Portrait x={860} y={860} s={0.86} rot={2} ribbon={t < end} title={t < end ? 'МОНТАЖЁР' : 'В ОТПУСКЕ'}><EdPortrait happy={t > end} t={t} /></Portrait>
          {t > end && <g transform={`translate(${770 - 20 * pop} ${1070 - pop * 40}) scale(${1.5 * pop})`}><Cup color="#ffb347" /><path d="M 10 -50 L 40 -110" stroke="#C8232C" strokeWidth={9} /></g>}
          <Gena t={t} x={390} y={1770} s={1.04} {...sad} pose={[[0, 'explain'], [ph(tl, 10) - ph(tl, 9) + 0.1, 'thumb']]} emo={[[0, 'confident'], [end + 0.2, 'surprised'], [end + 0.7, 'sarcastic']]} talk now={now} lookX={kf(t, [[end + 0.1, 0], [end + 0.3, 0.95]])} headTurn={kf(t, [[end + 0.1, 0], [end + 0.35, 0.4]])} />
          <Podium x={390} y={1440} s={0.92} text="СЕРВИС" />
          <MicStack x={390} y={1400} s={0.88} />
        </Cam>
        <CommentBubble x={540} y={320} k={bubble(now, sw - 0.05)} s={0.95} />
        <BotChip y={478} k={bubble(now, sw + 0.7)} s={0.9} />
        <Flashes t={t} n={9} dur={d} y0={300} y1={1400} />
      </Frame>
      <Grade warm={0.2} vignette={0.6} />
    </>
  );
};

export const R9: ReelDef = {
  accent: ['сервис'],
  cover: { at: 2.1, title: ['СОБОЛЕЗНУЮ', 'МОНТАЖЁРАМ'] },
  shots: (tl) => [
    { at: 0, render: s1, cap: 'low' },
    { at: ph(tl, 1) - 0.15, tr: 'whip', render: s2(tl), cap: 'low' },
    { at: ph(tl, 2) - 0.15, tr: 'zoom', render: s3(tl), cap: 'low' },
    { at: ph(tl, 4, 'end') + 0.12, tr: 'flash', render: s4, cap: 'none' },
    { at: ph(tl, 5) - 0.25, tr: 'smash', render: s5(tl), cap: 'low' },
    { at: ph(tl, 7) - 0.3, tr: 'whipUp', render: s6, cap: 'low' },
    { at: ph(tl, 8) - 0.15, tr: 'flash', render: s7, cap: 'low' },
    { at: ph(tl, 9) - 0.35, tr: 'whip', render: s8(tl), cap: 'low' },
  ],
};
export const _r9 = { rnd };
